"""ResearchForge AI Engine - Source Extraction Agent.

Extracts and cleans full content from discovered sources using Firecrawl MCP,
direct HTTP deep page scraping with structured table parsing, or cached search snippets,
creating persistent SourceSnapshots.
"""

import html
import re
from html.parser import HTMLParser
from typing import List, Dict, Any, Optional
import httpx
from pydantic import BaseModel, Field

from mcp.manager import mcp_manager
from database.repositories import source_repository, event_repository
from utils.logger import logger
from utils.security import is_safe_url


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


async def direct_scrape_url(url: str, max_chars: int = 25000) -> Dict[str, Any]:
    """Directly scrapes webpage HTML via HTTPX with SSRF validation and converts to Markdown."""
    if not is_safe_url(url):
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

    try:
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=True, verify=False) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code != 200:
                logger.debug(f"[SourceExtractionAgent] Direct scrape HTTP {resp.status_code} for {url}")
                return {"content": "", "title": ""}

            content_type = resp.headers.get("content-type", "").lower()
            if (
                "text/html" not in content_type
                and "application/xhtml" not in content_type
                and "text/plain" not in content_type
            ):
                return {"content": "", "title": ""}

            html_text = resp.text
            parser = WebPageToMarkdownParser()
            parser.feed(html_text)
            markdown_content = parser.get_markdown()[:max_chars]

            return {
                "content": markdown_content,
                "title": parser.title.strip() if parser.title else "",
            }
    except Exception as e:
        logger.debug(f"[SourceExtractionAgent] Direct scrape error for {url}: {e}")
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


PRIORITY_DOMAINS = (
    "liquipedia.net",
    "arxiv.org",
    "github.com",
    "huggingface.co",
    "eur-lex.europa.eu",
    "europa.eu",
    "openai.com",
    "deepseek.com",
    "wikipedia.org",
)


def _source_rank_key(source: Dict[str, Any]) -> tuple:
    """Ranks candidate sources by primary domain authority first, then relevance score."""
    url = (source.get("url") or "").lower()
    is_priority = 1 if any(dom in url for dom in PRIORITY_DOMAINS) else 0
    raw_score = source.get("score")
    try:
        score_val = float(raw_score) if raw_score is not None else 0.0
    except (TypeError, ValueError):
        score_val = 0.0
    return (is_priority, score_val)


class SourceExtractionAgent:
    """Agent that ingests, cleans, and snapshots discovered web sources."""

    async def run(
        self,
        run_id: str,
        sources: List[Dict[str, Any]],
        workspace_id: Optional[str] = None,
        max_extract: int = 8,
    ) -> SourceExtractionOutput:
        """Extracts deep content for top sources and creates database snapshots."""
        if not sources:
            logger.info(f"[SourceExtractionAgent] No new sources to extract for run {run_id}")
            return SourceExtractionOutput(total_extracted=0, extracted_sources=[])

        ranked_sources = sorted(sources, key=_source_rank_key, reverse=True)
        logger.info(f"[SourceExtractionAgent] Extracting content for up to {max_extract} of {len(ranked_sources)} sources (run {run_id})")
        extracted_items: List[ExtractedSourceItem] = []

        await mcp_manager.initialize()

        for s in ranked_sources[:max_extract]:
            url = s.get("url")
            if not url:
                continue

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
                continue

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

            extracted_items.append(
                ExtractedSourceItem(
                    url=url,
                    title=title,
                    content=cleaned_content,
                    author=author,
                    publish_date=publish_date,
                    snapshot_id=snapshot_id,
                    word_count=words,
                )
            )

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

