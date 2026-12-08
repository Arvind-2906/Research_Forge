"""ResearchForge AI Engine - Source Extraction Agent.

Extracts and cleans full content from discovered sources using Firecrawl MCP,
direct HTTP deep page scraping with structured table parsing, or cached search snippets,
creating persistent SourceSnapshots.
"""

import asyncio
import html
import re
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
from typing import List, Dict, Any, Optional
import httpx
from pydantic import BaseModel, Field

from mcp.manager import mcp_manager
from database.repositories import source_repository, event_repository
from utils.logger import logger
from utils.security import is_safe_url, resolve_and_validate_url


class WebPageToMarkdownParser(HTMLParser):
    """Clean HTML to structured Markdown parser preserving headers, paragraphs, lists, and tables."""

    def __init__(self):
        super().__init__()
        self.output = []
        self.ignore_tags = {
            "script", "style", "nav", "footer", "header", "aside",
            "noscript", "svg", "iframe", "form", "button", "select",
        }
        self.ignore_stack = 0
        self.title = ""
        self.in_title = False

        # Table tracking
        self.in_table = False
        self.table_rows = []
        self.current_row = []
        self.current_cell = []
        self.in_cell = False

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in self.ignore_tags:
            self.ignore_stack += 1
            return
        if self.ignore_stack > 0:
            return

        if tag == "title":
            self.in_title = True
        elif tag == "table":
            self.in_table = True
            self.table_rows = []
        elif tag == "tr":
            self.current_row = []
        elif tag in ("th", "td"):
            self.in_cell = True
            self.current_cell = []
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            level = int(tag[1])
            self.output.append("\n\n" + "#" * level + " ")
        elif tag == "p":
            self.output.append("\n\n")
        elif tag == "li":
            self.output.append("\n- ")
        elif tag == "br":
            self.output.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.ignore_tags:
            if self.ignore_stack > 0:
                self.ignore_stack -= 1
            return
        if self.ignore_stack > 0:
            return

        if tag == "title":
            self.in_title = False
        elif tag in ("th", "td"):
            self.in_cell = False
            cell_text = " ".join("".join(self.current_cell).split())
            self.current_row.append(cell_text)
        elif tag == "tr":
            if self.current_row:
                self.table_rows.append(self.current_row)
        elif tag == "table":
            self.in_table = False
            if self.table_rows:
                self.output.append("\n\n")
                header = self.table_rows[0]
                self.output.append("| " + " | ".join(header) + " |\n")
                self.output.append("| " + " | ".join(["---"] * len(header)) + " |\n")
                for row in self.table_rows[1:]:
                    padded = (row + [""] * len(header))[:len(header)]
                    self.output.append("| " + " | ".join(padded) + " |\n")
                self.output.append("\n")
        elif tag in ("p", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.output.append("\n")

    def handle_data(self, data):
        if self.ignore_stack > 0:
            return
        if self.in_title:
            self.title += data
            return
        if self.in_cell:
            self.current_cell.append(data)
        elif not self.in_table:
            text = html.unescape(data)
            if text:
                self.output.append(text)

    def get_markdown(self) -> str:
        raw = "".join(self.output)
        clean = re.sub(r"\n{3,}", "\n\n", raw).strip()
        return clean


MAX_SCRAPE_REDIRECTS = 3
MAX_SCRAPE_BYTES = 2 * 1024 * 1024  # 2 MB response cap


def _create_pinned_dns_transport(pinned_hosts: Dict[str, str]) -> httpx.AsyncHTTPTransport:
    """Creates an HTTPX transport whose TCP sockets connect strictly to pre-validated IPs (prevents DNS rebinding)."""
    import httpcore
    from httpcore._backends.auto import AutoBackend

    class _PinnedDNSNetworkBackend(httpcore.AsyncNetworkBackend):
        def __init__(self):
            self._delegate = AutoBackend()

        async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
            normalized = (host or "").lower().rstrip(".")
            target_ip = pinned_hosts.get(normalized)
            if not target_ip:
                raise httpcore.ConnectError(f"Blocked unpinned DNS connection attempt for host '{host}'")
            return await self._delegate.connect_tcp(
                host=target_ip,
                port=port,
                timeout=timeout,
                local_address=local_address,
                socket_options=socket_options,
            )

        async def connect_unix_socket(self, path, timeout=None, socket_options=None):
            raise httpcore.ConnectError("Unix socket connections are prohibited.")

        async def sleep(self, seconds):
            return await self._delegate.sleep(seconds)

    transport = httpx.AsyncHTTPTransport(verify=True)
    transport._pool._network_backend = _PinnedDNSNetworkBackend()
    return transport


async def direct_scrape_url(url: str, max_chars: int = 25000) -> Dict[str, Any]:
    """Directly scrapes webpage HTML via HTTPX with DNS-pinned SSRF hop validation, TLS verification, and size limits."""
    initial_resolved = resolve_and_validate_url(url)
    if not initial_resolved:
        logger.warning(f"[SourceExtractionAgent] Blocked unsafe/internal URL: {url}")
        return {"content": "", "title": ""}

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    current_url = url
    pinned_hosts: Dict[str, str] = {initial_resolved[0]: initial_resolved[1]}
    try:
        timeout = httpx.Timeout(12.0, connect=5.0, read=10.0)
        client_kwargs: Dict[str, Any] = {
            "timeout": timeout,
            "follow_redirects": False,
            "verify": True,
        }
        if getattr(httpx.AsyncClient, "__module__", "").startswith("httpx"):
            client_kwargs["transport"] = _create_pinned_dns_transport(pinned_hosts)

        async with httpx.AsyncClient(**client_kwargs) as client:
            for hop in range(MAX_SCRAPE_REDIRECTS + 1):
                if hop > 0:
                    hop_resolved = resolve_and_validate_url(current_url)
                    if not hop_resolved:
                        logger.warning(f"[SourceExtractionAgent] Blocked unsafe redirect target: {current_url}")
                        return {"content": "", "title": ""}
                    pinned_hosts[hop_resolved[0]] = hop_resolved[1]

                async with client.stream("GET", current_url, headers=headers) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        location = resp.headers.get("location")
                        if not location or hop >= MAX_SCRAPE_REDIRECTS:
                            logger.warning(f"[SourceExtractionAgent] Redirect limit or missing location for {current_url}")
                            return {"content": "", "title": ""}
                        current_url = urljoin(current_url, location.strip())
                        continue

                    if resp.status_code != 200:
                        logger.debug(f"[SourceExtractionAgent] Direct scrape HTTP {resp.status_code} for {current_url}")
                        return {"content": "", "title": ""}

                    content_type = resp.headers.get("content-type", "").lower()
                    if (
                        "text/html" not in content_type
                        and "application/xhtml" not in content_type
                        and "text/plain" not in content_type
                    ):
                        return {"content": "", "title": ""}

                    content_length = resp.headers.get("content-length")
                    if content_length:
                        try:
                            if int(content_length) > MAX_SCRAPE_BYTES:
                                logger.warning(f"[SourceExtractionAgent] Rejected oversized response ({content_length} bytes) for {current_url}")
                                return {"content": "", "title": ""}
                        except ValueError:
                            pass

                    chunks = []
                    total_bytes = 0
                    async for chunk in resp.aiter_bytes():
                        total_bytes += len(chunk)
                        if total_bytes > MAX_SCRAPE_BYTES:
                            logger.warning(f"[SourceExtractionAgent] Truncated/aborted response exceeding {MAX_SCRAPE_BYTES} bytes for {current_url}")
                            return {"content": "", "title": ""}
                        chunks.append(chunk)

                    encoding = resp.encoding or "utf-8"
                    html_text = b"".join(chunks).decode(encoding, errors="replace")
                    parser = WebPageToMarkdownParser()
                    parser.feed(html_text)
                    markdown_content = parser.get_markdown()[:max_chars]

                    return {
                        "content": markdown_content,
                        "title": parser.title.strip() if parser.title else "",
                    }

        return {"content": "", "title": ""}
    except Exception as e:
        logger.debug(f"[SourceExtractionAgent] Direct scrape error for {current_url}: {e}")
        return {"content": "", "title": ""}


class ExtractedSourceItem(BaseModel):
    url: str
    title: str
    content: str
    author: Optional[str] = None
    publish_date: Optional[str] = None
    snapshot_id: Optional[str] = None
    word_count: int = 0


class SourceExtractionOutput(BaseModel):
    total_extracted: int
    extracted_sources: List[ExtractedSourceItem]


AUTHORITATIVE_DOC_DOMAINS = (
    "docs.docker.com",
    "kubernetes.io",
    "docs.python.org",
    "liquipedia.net",
    "arxiv.org",
    "huggingface.co",
    "eur-lex.europa.eu",
    "europa.eu",
    "openai.com",
    "deepseek.com",
    "wikipedia.org",
    "rfc-editor.org",
    "developer.mozilla.org",
)

FORUM_QA_DOMAINS = (
    "reddit.com",
    "stackoverflow.com",
    "stackexchange.com",
    "quora.com",
)


def _is_bare_github_repo(url: str) -> bool:
    try:
        parsed = urlparse(url)
        host = (parsed.netloc or "").lower()
        if "github.com" not in host:
            return False
        parts = [p for p in parsed.path.split("/") if p]
        # Repo landing page (/owner/repo or /owner/repo/tree/...) often scrapes nav chrome rather than prose
        return len(parts) <= 2 or (len(parts) >= 3 and parts[2] in ("tree", "issues", "pulls"))
    except Exception:
        return False


def _source_rank_key(source: Dict[str, Any]) -> tuple:
    """Ranks candidate sources: official docs (2) > technical articles (1) > forums/bare repo chrome (0)."""
    url = (source.get("url") or "").lower()
    try:
        host = (urlparse(url).netloc or "").lower()
    except Exception:
        host = ""

    if any(dom in url for dom in AUTHORITATIVE_DOC_DOMAINS) or host.startswith("docs.") or host.startswith("developer."):
        authority_tier = 2
    elif any(dom in host for dom in FORUM_QA_DOMAINS) or _is_bare_github_repo(url):
        authority_tier = 0
    else:
        authority_tier = 1

    raw_score = source.get("score")
    try:
        score_val = float(raw_score) if raw_score is not None else 0.0
    except (TypeError, ValueError):
        score_val = 0.0
    return (authority_tier, score_val)


def _select_diverse_sources(sources: List[Dict[str, Any]], max_extract: int) -> List[Dict[str, Any]]:
    """Selects top-ranked URLs round-robin across distinct search queries so one query cannot monopolize slots."""
    if max_extract <= 0 or not sources:
        return []

    buckets: Dict[int, List[Dict[str, Any]]] = {}
    for s in sources:
        q_idx = int(s.get("query_index") or 0)
        buckets.setdefault(q_idx, []).append(s)

    for q_idx in buckets:
        buckets[q_idx].sort(key=_source_rank_key, reverse=True)

    selected: List[Dict[str, Any]] = []
    seen_urls = set()

    # Pass 1: take the best URL from each query bucket first
    for q_idx in sorted(buckets.keys()):
        for cand in buckets[q_idx]:
            u = cand.get("url")
            if u and u not in seen_urls:
                selected.append(cand)
                seen_urls.add(u)
                break
        if len(selected) >= max_extract:
            return selected[:max_extract]

    # Pass 2: fill remaining slots by global rank across unpicked candidates
    remaining = sorted(
        [s for s in sources if s.get("url") and s.get("url") not in seen_urls],
        key=_source_rank_key,
        reverse=True,
    )
    for cand in remaining:
        u = cand.get("url")
        if u not in seen_urls:
            selected.append(cand)
            seen_urls.add(u)
            if len(selected) >= max_extract:
                break

    return selected


class SourceExtractionAgent:
    """Agent that ingests, cleans, and snapshots discovered web sources."""

    async def run(
        self,
        run_id: str,
        sources: List[Dict[str, Any]],
        workspace_id: Optional[str] = None,
        user_id: Optional[str] = None,
        max_extract: int = 8,
    ) -> SourceExtractionOutput:
        """Extracts deep content for top diverse sources and creates database snapshots."""
        if not sources:
            logger.info(f"[SourceExtractionAgent] No new sources to extract for run {run_id}")
            return SourceExtractionOutput(total_extracted=0, extracted_sources=[])

        ranked_sources = _select_diverse_sources(sources, max_extract)
        logger.info(f"[SourceExtractionAgent] Extracting content concurrently for up to {max_extract} of {len(ranked_sources)} sources (run {run_id})")

        await mcp_manager.initialize()
        sem = asyncio.Semaphore(4)

        async def _extract_one(s: Dict[str, Any]) -> Optional[ExtractedSourceItem]:
            url = s.get("url")
            if not url:
                return None

            async with sem:
                content = ""
                title = s.get("title") or url
                author = s.get("author")
                publish_date = s.get("published_date")

                # 1. Try deep scraping with Firecrawl MCP if configured
                if url.startswith("http://") or url.startswith("https://"):
                    try:
                        scrape_resp = await mcp_manager.invoke_tool(
                            tool_name="firecrawl_scrape",
                            arguments={"url": url, "formats": ["markdown"]},
                            run_id=run_id,
                            user_id=user_id,
                            workspace_id=workspace_id,
                        )
                        if scrape_resp.status in ("SUCCESS", "COMPLETED") and isinstance(scrape_resp.result, dict):
                            res_data = scrape_resp.result.get("data") if "data" in scrape_resp.result else scrape_resp.result
                            content = res_data.get("markdown") or res_data.get("text") or ""
                            meta = res_data.get("metadata", {})
                            if not author and meta.get("author"):
                                author = meta.get("author")
                            if not publish_date and meta.get("publishedDate"):
                                publish_date = meta.get("publishedDate")
                    except Exception as e:
                        logger.debug(f"[SourceExtractionAgent] Firecrawl scrape failed for {url}: {e}")

                # 2. Direct HTTP Deep Scraping fallback if Firecrawl didn't return content
                if not content.strip() and (url.startswith("http://") or url.startswith("https://")):
                    direct_res = await direct_scrape_url(url)
                    if direct_res.get("content"):
                        content = direct_res["content"]
                        logger.info(f"[SourceExtractionAgent] Direct deep scraped {len(content)} chars from {url}")
                        if (not title or title == url) and direct_res.get("title"):
                            title = direct_res["title"]

                # 3. Final Fallback to search snippet if deep scrape returned empty
                if not content.strip():
                    content = s.get("snippet") or s.get("text") or ""

                if not content.strip():
                    return None

                # Clean and truncate content if overly verbose (up to 25,000 chars for deep tables & sections)
                cleaned_content = content.strip()[:25000]
                words = len(cleaned_content.split())

                snapshot_id = None
                if workspace_id:
                    try:
                        canonical_url, _, _ = source_repository.canonicalize_url(url)
                        db_src = await source_repository.get_or_create_source(
                            workspace_id=workspace_id,
                            url=canonical_url,
                            title=title,
                            author=author,
                        )
                        snapshot = await source_repository.create_snapshot(
                            source_id=db_src["id"],
                            content=cleaned_content,
                            title=title,
                            author=author,
                            metadata={"word_count": words, "publish_date": publish_date},
                        )
                        snapshot_id = snapshot["id"]
                    except Exception as e:
                        logger.warning(f"[SourceExtractionAgent] Error creating snapshot for {url}: {e}")

                return ExtractedSourceItem(
                    url=url,
                    title=title,
                    content=cleaned_content,
                    author=author,
                    publish_date=publish_date,
                    snapshot_id=snapshot_id,
                    word_count=words,
                )

        raw_extracted = await asyncio.gather(*[_extract_one(s) for s in ranked_sources[:max_extract]])
        extracted_items: List[ExtractedSourceItem] = [item for item in raw_extracted if item is not None]

        await event_repository.create_event(
            run_id=run_id,
            event_type="SOURCES_EXTRACTED",
            message=f"Extracted detailed content for {len(extracted_items)} sources",
            agent_name="SourceExtractionAgent",
            payload={"extracted_count": len(extracted_items)},
        )

        return SourceExtractionOutput(
            total_extracted=len(extracted_items),
            extracted_sources=extracted_items,
        )


source_extraction_agent = SourceExtractionAgent()

