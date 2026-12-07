"""ResearchForge AI Engine - Report Export & Citation Validation Service.

Generates professional exports in Markdown, DOCX, and PDF formats, and
performs citation verification, coverage analysis, and provenance validation.
"""

import base64
import binascii
import os
import re
import io
import html
from xml.sax.saxutils import escape as xml_escape
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple

import docx
from docx.shared import Inches, Pt, RGBColor
from PIL import Image as PILImage
from reportlab.lib.pagesizes import letter
from reportlab.lib import colors
from reportlab.platypus import (
    Image as RLImage,
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
    HRFlowable,
)
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from utils.logger import logger


_DATA_IMAGE_RE = re.compile(
    r"^!\[([^\]]*)\]\((data:image/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+))\)$",
    re.IGNORECASE,
)


def _decode_markdown_data_image(line: str, max_bytes: int = 2 * 1024 * 1024) -> Optional[Tuple[str, str, bytes]]:
    """Parses ![alt](data:image/png;base64,...) safely and returns (alt, normalized_data_uri, raw_bytes)."""
    match = _DATA_IMAGE_RE.match((line or "").strip())
    if not match:
        return None
    alt_text = match.group(1).strip() or "Architecture diagram"
    b64_clean = re.sub(r"\s+", "", match.group(3))
    try:
        raw_bytes = base64.b64decode(b64_clean, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw_bytes or len(raw_bytes) > max_bytes:
        return None
    prefix = match.group(2).split(",", 1)[0].lower()
    return alt_text, f"{prefix},{b64_clean}", raw_bytes


class ReportExportService:
    """Handles report compilation into Markdown, DOCX, and PDF formats, plus citation auditing."""

    def __init__(self, export_dir: str = "storage/exports"):
        self.export_dir = Path(export_dir)
        self.export_dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def sanitize_filename(raw_name: Optional[str], fallback: str = "report_export.bin") -> str:
        """Restricts an export filename to safe single-component ASCII characters."""
        if not raw_name or not isinstance(raw_name, str):
            return fallback
        base = Path(raw_name.replace("\\", "/")).name
        cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).strip("._")
        if not cleaned or ".." in cleaned:
            return fallback
        return cleaned

    def build_contained_path(self, report_id: str, ext: str, filename: Optional[str] = None) -> Path:
        """Builds a canonical path guaranteed to reside inside self.export_dir."""
        export_root = self.export_dir.resolve()
        safe_id_slug = self.sanitize_filename(str(report_id or "report"), "report")
        default_name = f"{safe_id_slug}_{int(datetime.now().timestamp())}.{ext.lstrip('.')}"
        safe_fname = self.sanitize_filename(filename or default_name, default_name)
        candidate = (export_root / safe_fname).resolve()
        if not candidate.is_relative_to(export_root):
            raise ValueError("Resolved export path escapes export root directory.")
        return candidate

    def verify_contained_storage_path(self, storage_key: str) -> Path:
        """Resolves a stored storageKey and verifies strict containment inside self.export_dir."""
        if not storage_key or not isinstance(storage_key, str) or "\x00" in storage_key:
            raise PermissionError("Missing or malformed export storage key.")

        export_root = self.export_dir.resolve()
        raw_path = Path(storage_key)
        candidate = raw_path.resolve() if raw_path.is_absolute() else (export_root.parent.parent / raw_path).resolve()
        # Also allow paths stored relative to export_root itself (filename only)
        if not candidate.is_relative_to(export_root) and not raw_path.is_absolute() and len(raw_path.parts) == 1:
            candidate = (export_root / raw_path.name).resolve()

        if not candidate.is_relative_to(export_root):
            raise PermissionError("Export storage path resolves outside allowed export directory.")
        return candidate

    def export_markdown(
        self,
        report: Dict[str, Any],
        citations: Optional[List[Dict[str, Any]]] = None,
    ) -> str:
        """Formats the full research report as a standalone Markdown document with structured citations."""
        citations = citations or []
        title = report.get("title", "Research Report")
        summary = report.get("executiveSummary", "")
        content = report.get("contentMarkdown", "")
        created_at = report.get("createdAt") or datetime.now(timezone.utc).isoformat()

        lines = [
            f"# {title}",
            "",
            f"> **Generated:** {created_at} | **Report ID:** `{report.get('id', 'N/A')}` | **Version:** {report.get('version', 1)}",
            "",
        ]

        if summary:
            lines.extend([
                "## Executive Summary",
                "",
                summary,
                "",
            ])

        lines.extend([
            content,
            "",
            "---",
            "",
            "## References & Citations",
            "",
        ])

        if citations:
            lines.extend([
                "| # | Citation / Claim | Supporting Evidence | Source / Locator |",
                "|---|---|---|---|",
            ])
            for c in sorted(citations, key=lambda x: x.get("citationNumber", 0)):
                num = c.get("citationNumber", 0)
                claim = (
                    c.get("citationText")
                    or c.get("claimText")
                    or (c.get("claim") or {}).get("claim")
                    or "General Reference"
                ).replace("|", "\\|")
                quote = (
                    c.get("evidenceQuote")
                    or (c.get("evidence") or {}).get("supportingQuote")
                    or "Direct source citation"
                ).replace("|", "\\|")
                locator = c.get("locator") or c.get("anchor") or "N/A"
                lines.append(f"| [{num}] | {claim} | {quote} | `{locator}` |")
        else:
            lines.append("*No citations registered for this report.*")

        lines.append("")
        return "\n".join(lines)

    def export_html(
        self,
        report: Dict[str, Any],
        citations: Optional[List[Dict[str, Any]]] = None,
        filename: Optional[str] = None,
    ) -> Tuple[str, int]:
        """Compiles the report into a styled standalone HTML document with strict XSS escaping."""
        citations = citations or []
        raw_report_id = str(report.get("id", "report"))
        out_path = self.build_contained_path(raw_report_id, "html", filename=filename)

        title = html.escape(str(report.get("title", "Research Report")), quote=True)
        summary_raw = str(report.get("executiveSummary") or "")
        summary = html.escape(summary_raw, quote=True)
        content = str(report.get("contentMarkdown") or "")
        created_at = html.escape(
            str(report.get("createdAt") or datetime.now(timezone.utc).isoformat()), quote=True
        )
        version = html.escape(str(report.get("version", 1)), quote=True)
        report_id_escaped = html.escape(raw_report_id, quote=True)

        # Escape all untrusted Markdown text FIRST, then apply controlled formatting tags
        body_html = []
        for block in content.split("\n\n"):
            block = block.strip()
            if not block:
                continue
            if block.startswith("### "):
                body_html.append(f"<h3>{html.escape(block[4:], quote=True)}</h3>")
            elif block.startswith("## "):
                body_html.append(f"<h2>{html.escape(block[3:], quote=True)}</h2>")
            elif block.startswith("# "):
                body_html.append(f"<h1>{html.escape(block[2:], quote=True)}</h1>")
            else:
                decoded_img = _decode_markdown_data_image(block)
                if decoded_img:
                    alt_text, clean_uri, _ = decoded_img
                    safe_alt = html.escape(alt_text, quote=True)
                    safe_src = html.escape(clean_uri, quote=True)
                    body_html.append(
                        f'<figure style="margin:18px 0;text-align:center;">'
                        f'<img src="{safe_src}" alt="{safe_alt}" style="max-width:100%;height:auto;border:1px solid #cbd5e1;border-radius:6px;padding:8px;background:#fff;" />'
                        f'<figcaption style="font-size:0.85rem;color:#64748b;margin-top:6px;">{safe_alt}</figcaption>'
                        f"</figure>"
                    )
                    continue
                escaped_block = html.escape(block, quote=True)
                formatted_para = re.sub(r"\*\*(.*?)\*\*", r"<strong>\1</strong>", escaped_block)
                formatted_para = re.sub(r"\*(.*?)\*", r"<em>\1</em>", formatted_para)
                formatted_para = re.sub(r"\[\^?(\d+)\]", r"<sup>[\1]</sup>", formatted_para)
                body_html.append(f"<p>{formatted_para}</p>")

        citation_rows = []
        for c in sorted(citations, key=lambda x: x.get("citationNumber", 0)):
            num = html.escape(str(c.get("citationNumber", 0)), quote=True)
            claim = html.escape(
                str(c.get("citationText") or (c.get("claim") or {}).get("claim") or "General Citation"),
                quote=True,
            )
            quote = html.escape(
                str((c.get("evidence") or {}).get("supportingQuote") or "Direct source citation"),
                quote=True,
            )
            loc = html.escape(str(c.get("locator") or c.get("anchor") or "N/A"), quote=True)
            citation_rows.append(
                f"<tr><td>[{num}]</td><td>{claim}</td><td>{quote}</td><td><code>{loc}</code></td></tr>"
            )

        citations_table = (
            f"""
            <table>
                <thead>
                    <tr><th>#</th><th>Claim / Statement</th><th>Supporting Evidence</th><th>Source Locator</th></tr>
                </thead>
                <tbody>
                    {''.join(citation_rows)}
                </tbody>
            </table>
            """
            if citation_rows
            else "<p><em>No citations recorded for this report.</em></p>"
        )

        html_template = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{title}</title>
    <style>
        body {{
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            line-height: 1.6;
            color: #1e293b;
            max-width: 860px;
            margin: 40px auto;
            padding: 0 20px;
        }}
        h1 {{ font-size: 2rem; color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; }}
        h2 {{ font-size: 1.4rem; color: #1e293b; margin-top: 24px; }}
        h3 {{ font-size: 1.15rem; color: #334155; }}
        .metadata {{ color: #64748b; font-size: 0.9rem; margin-bottom: 24px; }}
        .executive-summary {{ background-color: #f1f5f9; border-left: 4px solid #3b82f6; padding: 16px 20px; margin: 20px 0; border-radius: 4px; }}
        table {{ width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 0.9rem; }}
        th, td {{ border: 1px solid #cbd5e1; padding: 10px 12px; text-align: left; }}
        th {{ background-color: #f8fafc; font-weight: 600; }}
        code {{ background-color: #f1f5f9; padding: 2px 6px; border-radius: 3px; font-size: 0.85em; }}
        sup {{ color: #2563eb; font-weight: 600; }}
    </style>
</head>
<body>
    <h1>{title}</h1>
    <div class="metadata">
        Generated: {created_at} &bull; Version: {version} &bull; Report ID: <code>{report_id_escaped}</code>
    </div>
    {f'<div class="executive-summary"><h3>Executive Summary</h3><p>{summary}</p></div>' if summary else ''}
    {''.join(body_html)}
    <h2>References & Citations</h2>
    {citations_table}
</body>
</html>
"""
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(html_template)

        file_size = os.path.getsize(str(out_path))
        logger.info(f"[ReportExport] HTML generated at {out_path} ({file_size} bytes)")
        return str(out_path), file_size

    def export_docx(
        self,
        report: Dict[str, Any],
        citations: Optional[List[Dict[str, Any]]] = None,
        filename: Optional[str] = None,
    ) -> Tuple[str, int]:
        """Compiles the report into a styled Word (.docx) document and saves to disk."""
        citations = citations or []
        report_id = report.get("id", "report")
        out_path = self.build_contained_path(str(report_id), "docx", filename=filename)

        doc = docx.Document()

        # Page setup: 1-inch margins
        for section in doc.sections:
            section.top_margin = Inches(1.0)
            section.bottom_margin = Inches(1.0)
            section.left_margin = Inches(1.0)
            section.right_margin = Inches(1.0)

        # Title
        title_p = doc.add_heading(report.get("title", "Research Report"), level=0)
        title_p.runs[0].font.size = Pt(22)
        title_p.runs[0].font.color.rgb = RGBColor(15, 23, 42)

        # Subtitle metadata
        created_at = str(report.get("createdAt") or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"))
        meta_p = doc.add_paragraph()
        meta_p.paragraph_format.space_after = Pt(14)
        run_meta = meta_p.add_run(f"Generated: {created_at}  |  Version: {report.get('version', 1)}  |  Report ID: {report_id}")
        run_meta.font.size = Pt(9.5)
        run_meta.font.italic = True
        run_meta.font.color.rgb = RGBColor(100, 116, 139)

        # Executive Summary Callout Box
        summary = report.get("executiveSummary")
        if summary:
            doc.add_heading("Executive Summary", level=1)
            sum_p = doc.add_paragraph(summary)
            sum_p.paragraph_format.space_after = Pt(12)

        # Main Body - parse Markdown sections into headings and paragraphs
        content = report.get("contentMarkdown", "")
        for block in content.split("\n\n"):
            block = block.strip()
            if not block:
                continue

            if block.startswith("### "):
                doc.add_heading(block[4:].strip(), level=3)
            elif block.startswith("## "):
                doc.add_heading(block[3:].strip(), level=2)
            elif block.startswith("# "):
                doc.add_heading(block[2:].strip(), level=1)
            elif block.startswith("- ") or block.startswith("* "):
                for line in block.split("\n"):
                    if line.startswith("- ") or line.startswith("* "):
                        doc.add_paragraph(line[2:].strip(), style="List Bullet")
            else:
                decoded_img = _decode_markdown_data_image(block)
                if decoded_img:
                    alt_text, _, raw_bytes = decoded_img
                    try:
                        doc.add_picture(io.BytesIO(raw_bytes), width=Inches(6.0))
                        cap = doc.add_paragraph(alt_text)
                        cap.runs[0].font.italic = True
                        cap.runs[0].font.size = Pt(9.0)
                        continue
                    except Exception as img_err:
                        logger.debug(f"[ReportExport] DOCX image embed skipped: {img_err}")
                doc.add_paragraph(block)

        # Citations Section & Table
        doc.add_heading("References & Citations", level=1)
        if citations:
            table = doc.add_table(rows=1, cols=4)
            table.style = "Table Grid"
            hdr_cells = table.rows[0].cells
            hdr_cells[0].text = "#"
            hdr_cells[1].text = "Claim / Statement"
            hdr_cells[2].text = "Supporting Evidence"
            hdr_cells[3].text = "Source Locator"

            for c in sorted(citations, key=lambda x: x.get("citationNumber", 0)):
                row_cells = table.add_row().cells
                row_cells[0].text = str(c.get("citationNumber", ""))
                row_cells[1].text = str(c.get("citationText") or c.get("claim", {}).get("claim") or "General Statement")
                row_cells[2].text = str(c.get("evidence", {}).get("supportingQuote") or "Direct source citation")
                row_cells[3].text = str(c.get("locator") or c.get("anchor") or "N/A")
        else:
            doc.add_paragraph("No citations recorded for this report.")

        doc.save(str(out_path))
        file_size = os.path.getsize(str(out_path))
        logger.info(f"[ReportExport] DOCX generated at {out_path} ({file_size} bytes)")
        return str(out_path), file_size

    def export_pdf(
        self,
        report: Dict[str, Any],
        citations: Optional[List[Dict[str, Any]]] = None,
        filename: Optional[str] = None,
    ) -> Tuple[str, int]:
        """Compiles the report into a styled PDF document and saves to disk."""
        citations = citations or []
        report_id = report.get("id", "report")
        out_path = self.build_contained_path(str(report_id), "pdf", filename=filename)

        doc = SimpleDocTemplate(
            str(out_path),
            pagesize=letter,
            leftMargin=54,
            rightMargin=54,
            topMargin=54,
            bottomMargin=54,
        )

        styles = getSampleStyleSheet()

        # Custom typography styles
        title_style = ParagraphStyle(
            "DocTitle",
            parent=styles["Title"],
            fontSize=22,
            leading=26,
            textColor=colors.HexColor("#0f172a"),
            alignment=0,
            spaceAfter=8,
        )
        meta_style = ParagraphStyle(
            "DocMeta",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            textColor=colors.HexColor("#64748b"),
            spaceAfter=14,
        )
        h1_style = ParagraphStyle(
            "DocH1",
            parent=styles["Heading1"],
            fontSize=15,
            leading=18,
            textColor=colors.HexColor("#1e293b"),
            spaceBefore=14,
            spaceAfter=6,
        )
        h2_style = ParagraphStyle(
            "DocH2",
            parent=styles["Heading2"],
            fontSize=12,
            leading=15,
            textColor=colors.HexColor("#334155"),
            spaceBefore=10,
            spaceAfter=4,
        )
        body_style = ParagraphStyle(
            "DocBody",
            parent=styles["Normal"],
            fontSize=10,
            leading=14,
            textColor=colors.HexColor("#1e293b"),
            spaceAfter=8,
        )
        bullet_style = ParagraphStyle(
            "DocBullet",
            parent=body_style,
            leftIndent=14,
            firstLineIndent=-8,
            spaceAfter=4,
        )
        quote_style = ParagraphStyle(
            "DocQuote",
            parent=body_style,
            fontSize=9.5,
            leading=13.5,
            leftIndent=10,
            rightIndent=8,
            textColor=colors.HexColor("#334155"),
            backColor=colors.HexColor("#f8fafc"),
            borderPadding=8,
            spaceBefore=6,
            spaceAfter=10,
        )
        summary_style = ParagraphStyle(
            "DocSummary",
            parent=styles["Normal"],
            fontSize=10,
            leading=14,
            textColor=colors.HexColor("#0f172a"),
            backColor=colors.HexColor("#f1f5f9"),
            borderPadding=10,
            spaceBefore=6,
            spaceAfter=14,
        )
        cell_style = ParagraphStyle(
            "TableCell",
            parent=body_style,
            fontSize=8.5,
            leading=11.5,
            spaceAfter=0,
        )
        cell_header_style = ParagraphStyle(
            "TableHeaderCell",
            parent=cell_style,
            fontName="Helvetica-Bold",
            fontSize=8.5,
            textColor=colors.HexColor("#0f172a"),
        )

        # Normalize Unicode glyphs unsupported by ReportLab's WinAnsi Helvetica (prevents black square tofu)
        unicode_map = str.maketrans({
            "\u2010": "-",
            "\u2011": "-",
            "\u2012": "-",
            "\u2212": "-",
            "\ufe63": "-",
            "\uff0d": "-",
            "\u00ad": "",
            "\u200b": "",
            "\u200c": "",
            "\u200d": "",
            "\ufeff": "",
            "\u202f": " ",
            "\u00a0": " ",
            "\u2192": "->",
            "\u2190": "<-",
            "\u2248": "~",
            "\u2264": "<=",
            "\u2265": ">=",
            "\u2260": "!=",
            "\u00d7": "x",
        })

        def _sanitize_pdf_text(raw: Any) -> str:
            text = str(raw or "").translate(unicode_map)
            return text.encode("cp1252", errors="replace").decode("cp1252")

        def _md_to_rml(raw: str) -> str:
            text = _sanitize_pdf_text(raw)
            # Extract markdown links before xml_escape
            links: List[Tuple[str, str]] = []

            def _save_link(match: re.Match) -> str:
                label = _sanitize_pdf_text(match.group(1))
                href = _sanitize_pdf_text(match.group(2)).strip()
                token = f"__LINK_{len(links)}__"
                links.append((label, href))
                return token

            text = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", _save_link, text)
            safe = xml_escape(text)
            safe = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", safe)
            safe = re.sub(r"(?<!\*)\*([^*]+?)\*(?!\*)", r"<i>\1</i>", safe)
            safe = re.sub(r"`([^`]+)`", r"<font name='Courier'>\1</font>", safe)
            for idx, (label, href) in enumerate(links):
                escaped_href = xml_escape(href, {'"': "&quot;"})
                escaped_label = xml_escape(label)
                safe = safe.replace(
                    f"__LINK_{idx}__",
                    f"<a href=\"{escaped_href}\" color=\"#006972\"><u>{escaped_label}</u></a>",
                )
            return safe.replace("\n", "<br/>")

        story = []

        # Document Header
        title = _sanitize_pdf_text(report.get("title") or "Research Report")
        story.append(Paragraph(xml_escape(title), title_style))
        created_at = _sanitize_pdf_text(
            report.get("createdAt") or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        )
        story.append(
            Paragraph(
                xml_escape(f"Generated: {created_at}  |  Version: {report.get('version', 1)}  |  Report ID: {report_id}"),
                meta_style,
            )
        )
        story.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor("#cbd5e1"), spaceAfter=14))

        content = str(report.get("contentMarkdown") or "")
        # Strip duplicate leading title / generated timestamp if body already includes them
        body_lines = content.splitlines()
        while body_lines and not body_lines[0].strip():
            body_lines.pop(0)
        if body_lines and body_lines[0].strip().startswith("# "):
            body_lines.pop(0)
            while body_lines and (
                not body_lines[0].strip()
                or body_lines[0].strip().lower().startswith("*generated by")
            ):
                body_lines.pop(0)

        body_has_exec_summary = bool(re.search(r"(?im)^##\s+executive\s+summary\b", "\n".join(body_lines)))

        # Executive Summary (only emit standalone box if markdown body doesn't already include it)
        summary = report.get("executiveSummary")
        if summary and not body_has_exec_summary:
            story.append(Paragraph("Executive Summary", h1_style))
            story.append(Spacer(1, 6))
            story.append(Paragraph(xml_escape(_sanitize_pdf_text(summary)), summary_style))

        # Line-by-line Markdown parser supporting headings, HR, tables, blockquotes, and lists
        def _flush_table(rows: List[List[str]]) -> None:
            if not rows:
                return
            num_cols = max(len(r) for r in rows)
            normalized = []
            for r_idx, r in enumerate(rows):
                padded = r + [""] * (num_cols - len(r))
                st = cell_header_style if r_idx == 0 else cell_style
                normalized.append([Paragraph(_md_to_rml(cell), st) for cell in padded])

            avail_width = letter[0] - 108  # 504 pt
            if num_cols == 3:
                col_widths = [155, 95, avail_width - 250]
            else:
                col_widths = [avail_width / num_cols] * num_cols

            tbl = Table(normalized, colWidths=col_widths, repeatRows=1)
            tbl.setStyle(
                TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f5f9")),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ])
            )
            story.append(Spacer(1, 4))
            story.append(tbl)
            story.append(Spacer(1, 10))

        para_buf: List[str] = []
        quote_buf: List[str] = []
        table_buf: List[List[str]] = []

        def _flush_para() -> None:
            if para_buf:
                story.append(Paragraph(_md_to_rml(" ".join(para_buf)), body_style))
                para_buf.clear()

        def _flush_quote() -> None:
            if quote_buf:
                story.append(Spacer(1, 4))
                story.append(Paragraph(_md_to_rml("\n".join(quote_buf)), quote_style))
                quote_buf.clear()

        def _flush_all_tables() -> None:
            if table_buf:
                _flush_table(table_buf)
                table_buf.clear()

        for raw_line in body_lines:
            stripped = raw_line.strip()

            if not stripped:
                _flush_para()
                _flush_quote()
                _flush_all_tables()
                continue

            # Horizontal rule
            if stripped in ("---", "***", "___"):
                _flush_para()
                _flush_quote()
                _flush_all_tables()
                story.append(HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#cbd5e1"), spaceBefore=6, spaceAfter=10))
                continue

            # Markdown table row
            if stripped.startswith("|") and stripped.endswith("|"):
                _flush_para()
                _flush_quote()
                cells = [c.strip() for c in stripped.strip("|").split("|")]
                # Skip alignment row like | :--- | :---: |
                if all(re.match(r"^:?-{2,}:?$", c.replace(" ", "")) for c in cells if c):
                    continue
                table_buf.append(cells)
                continue
            else:
                _flush_all_tables()

            # Blockquote
            if stripped.startswith(">"):
                _flush_para()
                quote_buf.append(stripped.lstrip(">").strip())
                continue
            else:
                _flush_quote()

            # Headings
            if stripped.startswith("### "):
                _flush_para()
                story.append(Paragraph(_md_to_rml(stripped[4:].strip()), h2_style))
                continue
            if stripped.startswith("## "):
                _flush_para()
                story.append(Paragraph(_md_to_rml(stripped[3:].strip()), h1_style))
                continue
            if stripped.startswith("# "):
                _flush_para()
                story.append(Paragraph(_md_to_rml(stripped[2:].strip()), h1_style))
                continue

            # Embedded diagram PNG/JPEG data URI image
            decoded_img = _decode_markdown_data_image(stripped)
            if decoded_img:
                _flush_para()
                alt_text, _, raw_bytes = decoded_img
                try:
                    with PILImage.open(io.BytesIO(raw_bytes)) as pil_img:
                        px_w, px_h = pil_img.size
                    max_w = letter[0] - 108  # 504 pt
                    max_h = 340.0
                    scale = min(max_w / max(px_w, 1), max_h / max(px_h, 1))
                    draw_w = max(40.0, px_w * scale)
                    draw_h = max(30.0, px_h * scale)
                    story.append(Spacer(1, 6))
                    story.append(RLImage(io.BytesIO(raw_bytes), width=draw_w, height=draw_h))
                    story.append(Paragraph(xml_escape(_sanitize_pdf_text(alt_text)), meta_style))
                    continue
                except Exception as img_err:
                    logger.debug(f"[ReportExport] PDF image embed skipped: {img_err}")

            # Bullet / numbered list item
            if re.match(r"^[-*]\s+", stripped):
                _flush_para()
                item_text = re.sub(r"^[-*]\s+", "", stripped)
                story.append(Paragraph(f"&bull; {_md_to_rml(item_text)}", bullet_style))
                continue
            if re.match(r"^\d+\.\s+", stripped):
                _flush_para()
                story.append(Paragraph(_md_to_rml(stripped), bullet_style))
                continue

            para_buf.append(stripped)

        _flush_para()
        _flush_quote()
        _flush_all_tables()

        # References & Citations
        story.append(Spacer(1, 14))
        story.append(Paragraph("References & Citations", h1_style))

        if citations:
            table_data = [["#", "Claim / Statement", "Supporting Evidence", "Source Locator"]]
            for c in sorted(citations, key=lambda x: x.get("citationNumber", 0)):
                num = str(c.get("citationNumber", ""))
                claim_txt = _sanitize_pdf_text(
                    c.get("citationText")
                    or c.get("claimText")
                    or (c.get("claim") or {}).get("claim")
                    or "General Citation"
                )[:140]
                ev_txt = _sanitize_pdf_text(
                    c.get("evidenceQuote")
                    or (c.get("evidence") or {}).get("supportingQuote")
                    or "Direct source citation"
                )[:160]
                loc_txt = _sanitize_pdf_text(c.get("locator") or c.get("anchor") or "N/A")[:80]
                table_data.append([
                    num,
                    Paragraph(xml_escape(claim_txt), cell_style),
                    Paragraph(xml_escape(ev_txt), cell_style),
                    Paragraph(xml_escape(loc_txt), cell_style),
                ])

            col_widths = [24, 175, 195, 110]
            t = Table(table_data, colWidths=col_widths, repeatRows=1)
            t.setStyle(
                TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f8fafc")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, 0), 9),
                    ("BOTTOMPADDING", (0, 0), (-1, 0), 6),
                    ("TOPPADDING", (0, 0), (-1, 0), 6),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
                    ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
                    ("FONTSIZE", (0, 1), (-1, -1), 8),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ])
            )
            story.append(t)
        else:
            story.append(Paragraph("No citations recorded for this report.", body_style))

        doc.build(story)
        file_size = os.path.getsize(str(out_path))
        logger.info(f"[ReportExport] PDF generated at {out_path} ({file_size} bytes)")
        return str(out_path), file_size

    def validate_citations(
        self,
        content_markdown: str,
        citations: List[Dict[str, Any]],
        registered_claims: Optional[List[Dict[str, Any]]] = None,
        registered_sources: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Validates citations against content tags, detected claims, and registered source provenance."""
        registered_claims = registered_claims or []
        registered_sources = registered_sources or []

        # Find all citation tags in content: e.g. [1], [^1], [1, 2]
        citation_tags = re.findall(r"\[\^?(\d+)\]", content_markdown)
        cited_numbers = set(int(n) for n in citation_tags)

        # Catalog registered citations
        citation_map = {c.get("citationNumber"): c for c in citations if c.get("citationNumber")}
        registered_source_ids = {s.get("id") for s in registered_sources if s.get("id")}
        registered_claim_ids = {cl.get("id") for cl in registered_claims if cl.get("id")}

        issues = []
        dangling_citations = []
        unsupported_tags = []

        # Check: Every tag in content has a corresponding citation record
        for tag_num in sorted(cited_numbers):
            if tag_num not in citation_map:
                unsupported_tags.append(tag_num)
                issues.append({
                    "severity": "WARNING",
                    "type": "MISSING_CITATION_RECORD",
                    "message": f"Citation [{tag_num}] is referenced in markdown body but has no matching citation entry.",
                })

        # Check: Every citation record is actually cited in content
        for num, citation in citation_map.items():
            if num not in cited_numbers:
                dangling_citations.append(num)
                issues.append({
                    "severity": "INFO",
                    "type": "UNUSED_CITATION",
                    "message": f"Citation [{num}] is registered in database but not referenced in markdown body.",
                })

            # Check provenance: evidence/claim linkage
            claim_id = citation.get("claimId")
            if claim_id and registered_claim_ids and claim_id not in registered_claim_ids:
                issues.append({
                    "severity": "ERROR",
                    "type": "INVALID_CLAIM_LINK",
                    "message": f"Citation [{num}] points to unknown claim ID '{claim_id}'.",
                })

        # Calculate coverage score
        total_expected = len(cited_numbers) or 1
        valid_count = sum(1 for n in cited_numbers if n in citation_map)
        coverage_score = round((valid_count / total_expected) * 100.0, 1)

        is_valid = len([i for i in issues if i["severity"] == "ERROR"]) == 0

        return {
            "valid": is_valid,
            "coverage_score": coverage_score,
            "total_cited_in_text": len(cited_numbers),
            "total_registered_citations": len(citations),
            "dangling_citations": dangling_citations,
            "unsupported_tags": unsupported_tags,
            "issues": issues,
        }


# Global report export service instance
report_export_service = ReportExportService()

