"""ResearchForge AI Engine - Document Parser.

Multi-format parser supporting PDF, DOCX, Markdown, and Plain Text files
with strict signature verification, resource limits, zip-bomb defense, and page provenance.
"""

import asyncio
import io
import os
import re
import zipfile
from typing import Dict, Any, List, Optional
from pydantic import BaseModel, Field

from rag.ingestion.text_cleaner import text_cleaner
from utils.logger import logger


class DocumentValidationError(ValueError):
    """Raised when an uploaded document fails signature, size, or resource-limit checks."""


class ParsedPage(BaseModel):
    page_number: int
    text: str


class ParsedDocument(BaseModel):
    title: str
    full_text: str
    mime_type: str
    total_pages: int
    word_count: int
    pages: List[ParsedPage]
    metadata: Dict[str, Any] = Field(default_factory=dict)


class DocumentParser:
    """Parses various binary and text document formats with strict safety bounds."""

    MAX_DOCUMENT_BYTES = int(os.getenv("MAX_DOCUMENT_BYTES", str(10 * 1024 * 1024)))
    MAX_PDF_PAGES = int(os.getenv("MAX_PDF_PAGES", "100"))
    MAX_DOCX_ZIP_ENTRIES = int(os.getenv("MAX_DOCX_ZIP_ENTRIES", "250"))
    MAX_DOCX_UNCOMPRESSED_BYTES = int(os.getenv("MAX_DOCX_UNCOMPRESSED_BYTES", str(25 * 1024 * 1024)))
    MAX_DOCX_COMPRESSION_RATIO = int(os.getenv("MAX_DOCX_COMPRESSION_RATIO", "50"))
    PARSE_TIMEOUT_SECONDS = float(os.getenv("DOCUMENT_PARSE_TIMEOUT_SECONDS", "30.0"))

    def __init__(
        self,
        max_document_bytes: Optional[int] = None,
        max_pdf_pages: Optional[int] = None,
        max_docx_entries: Optional[int] = None,
        max_docx_uncompressed_bytes: Optional[int] = None,
        max_docx_compression_ratio: Optional[int] = None,
        parse_timeout_seconds: Optional[float] = None,
    ):
        self.max_document_bytes = max_document_bytes or self.MAX_DOCUMENT_BYTES
        self.max_pdf_pages = max_pdf_pages or self.MAX_PDF_PAGES
        self.max_docx_entries = max_docx_entries or self.MAX_DOCX_ZIP_ENTRIES
        self.max_docx_uncompressed_bytes = (
            max_docx_uncompressed_bytes or self.MAX_DOCX_UNCOMPRESSED_BYTES
        )
        self.max_docx_compression_ratio = (
            max_docx_compression_ratio or self.MAX_DOCX_COMPRESSION_RATIO
        )
        self.parse_timeout_seconds = parse_timeout_seconds or self.PARSE_TIMEOUT_SECONDS

    @staticmethod
    def sanitize_filename(filename: str) -> str:
        if not filename or not isinstance(filename, str):
            return "document.txt"
        base = os.path.basename(filename.replace("\\", "/")).strip()
        cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).lstrip(".")
        return cleaned[:255] or "document.txt"

    async def parse_bytes(
        self,
        content: bytes,
        filename: str,
        mime_type: Optional[str] = None,
    ) -> ParsedDocument:
        """Parses document from raw bytes after validating payload limits and signatures."""
        if not isinstance(content, (bytes, bytearray)) or len(content) == 0:
            raise DocumentValidationError("Document payload is empty.")
        if len(content) > self.max_document_bytes:
            raise DocumentValidationError(
                f"Document size ({len(content)} bytes) exceeds maximum allowed limit ({self.max_document_bytes} bytes)."
            )

        safe_name = self.sanitize_filename(filename)
        ext = safe_name.lower().split(".")[-1] if "." in safe_name else ""

        if mime_type == "application/pdf" or ext == "pdf":
            parser_fn = self._parse_pdf
        elif (
            mime_type
            in (
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "application/msword",
            )
            or ext == "docx"
        ):
            parser_fn = self._parse_docx
        elif ext in ("md", "markdown") or mime_type in ("text/markdown", "text/x-markdown"):
            parser_fn = self._parse_markdown
        else:
            parser_fn = self._parse_plain_text

        try:
            return await asyncio.wait_for(
                asyncio.to_thread(parser_fn, bytes(content), safe_name),
                timeout=self.parse_timeout_seconds,
            )
        except asyncio.TimeoutError as exc:
            raise DocumentValidationError("Document parsing timed out due to excessive complexity.") from exc

    def _parse_pdf(self, content: bytes, filename: str) -> ParsedDocument:
        """Validates %PDF- signature & page limits, then extracts text via pypdf."""
        if not content.startswith(b"%PDF-"):
            raise DocumentValidationError("Invalid PDF signature: file header must begin with %PDF-.")

        from pypdf import PdfReader

        try:
            reader = PdfReader(io.BytesIO(content))
            total_pages = len(reader.pages)
        except DocumentValidationError:
            raise
        except Exception as exc:
            raise DocumentValidationError("Malformed or unreadable PDF document.") from exc

        if total_pages > self.max_pdf_pages:
            raise DocumentValidationError(
                f"PDF exceeds maximum allowed page count ({total_pages} > {self.max_pdf_pages})."
            )

        pages_out: List[ParsedPage] = []
        full_text_parts: List[str] = []

        for idx, page in enumerate(reader.pages, start=1):
            raw = page.extract_text() or ""
            cleaned = text_cleaner.clean(raw)
            if cleaned:
                pages_out.append(ParsedPage(page_number=idx, text=cleaned))
                full_text_parts.append(cleaned)

        full_text = "\n\n".join(full_text_parts)
        meta_info = {}
        if reader.metadata:
            meta_info = {
                "author": reader.metadata.author,
                "creator": reader.metadata.creator,
                "producer": reader.metadata.producer,
                "title": reader.metadata.title,
            }

        title = meta_info.get("title") or text_cleaner.extract_title_candidate(full_text) or filename

        return ParsedDocument(
            title=title,
            full_text=full_text,
            mime_type="application/pdf",
            total_pages=total_pages,
            word_count=len(full_text.split()),
            pages=pages_out,
            metadata=meta_info,
        )

    def _validate_docx_archive(self, content: bytes) -> None:
        """Verifies ZIP signature, OOXML structure, entry bounds, and zip-bomb thresholds."""
        if not content.startswith(b"PK\x03\x04"):
            raise DocumentValidationError("Invalid DOCX signature: file is not a valid ZIP OOXML archive.")

        buf = io.BytesIO(content)
        if not zipfile.is_zipfile(buf):
            raise DocumentValidationError("Invalid DOCX container: corrupted ZIP archive.")

        buf.seek(0)
        try:
            with zipfile.ZipFile(buf, "r") as zf:
                infos = zf.infolist()
                if len(infos) > self.max_docx_entries:
                    raise DocumentValidationError(
                        f"DOCX archive exceeds maximum entry limit ({len(infos)} > {self.max_docx_entries})."
                    )

                names = set()
                declared_uncompressed = 0
                declared_compressed = 0
                for info in infos:
                    name = info.filename
                    if name.startswith("/") or name.startswith("\\") or ".." in name.split("/"):
                        raise DocumentValidationError("DOCX archive contains unsafe entry paths.")
                    names.add(name)
                    declared_uncompressed += max(0, int(info.file_size))
                    declared_compressed += max(0, int(info.compress_size))

                if "[Content_Types].xml" not in names or "word/document.xml" not in names:
                    raise DocumentValidationError(
                        "Invalid DOCX structure: missing required Office Open XML parts."
                    )

                if declared_uncompressed > self.max_docx_uncompressed_bytes:
                    raise DocumentValidationError(
                        "DOCX uncompressed content exceeds maximum allowed expansion size."
                    )

                if (
                    declared_uncompressed > 1024 * 1024
                    and (declared_uncompressed / max(1, declared_compressed)) > self.max_docx_compression_ratio
                ):
                    raise DocumentValidationError(
                        "DOCX archive rejected due to suspicious compression ratio (potential zip bomb)."
                    )

                # Stream-verify actual decompressed bytes to guard against forged ZIP headers
                actual_total = 0
                for info in infos:
                    with zf.open(info, "r") as member_stream:
                        while True:
                            chunk = member_stream.read(65536)
                            if not chunk:
                                break
                            actual_total += len(chunk)
                            if actual_total > self.max_docx_uncompressed_bytes:
                                raise DocumentValidationError(
                                    "DOCX actual decompressed size exceeds maximum allowed limit."
                                )
                            if (
                                actual_total > 1024 * 1024
                                and (actual_total / max(1, len(content))) > self.max_docx_compression_ratio
                            ):
                                raise DocumentValidationError(
                                    "DOCX archive rejected due to excessive runtime expansion ratio."
                                )
        except DocumentValidationError:
            raise
        except Exception as exc:
            raise DocumentValidationError("Malformed or corrupted DOCX archive.") from exc

    def _parse_docx(self, content: bytes, filename: str) -> ParsedDocument:
        """Validates DOCX archive safety and extracts text/tables using python-docx."""
        self._validate_docx_archive(content)
        import docx

        try:
            doc = docx.Document(io.BytesIO(content))
        except Exception as exc:
            raise DocumentValidationError("Unable to parse DOCX document structure.") from exc

        full_text_parts: List[str] = []

        for p in doc.paragraphs:
            text = text_cleaner.clean(p.text)
            if text:
                full_text_parts.append(text)

        for table in doc.tables:
            for row in table.rows:
                row_text = " | ".join(text_cleaner.clean(cell.text) for cell in row.cells if cell.text.strip())
                if row_text:
                    full_text_parts.append(row_text)

        full_text = "\n\n".join(full_text_parts)
        title = text_cleaner.extract_title_candidate(full_text) or filename

        return ParsedDocument(
            title=title,
            full_text=full_text,
            mime_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            total_pages=1,
            word_count=len(full_text.split()),
            pages=[ParsedPage(page_number=1, text=full_text)],
            metadata={"paragraphs_count": len(doc.paragraphs), "tables_count": len(doc.tables)},
        )

    def _parse_markdown(self, content: bytes, filename: str) -> ParsedDocument:
        """Extracts and normalizes Markdown text."""
        raw = self._decode_bytes(content)
        cleaned = text_cleaner.clean(raw)
        title = text_cleaner.extract_title_candidate(cleaned) or filename

        return ParsedDocument(
            title=title,
            full_text=cleaned,
            mime_type="text/markdown",
            total_pages=1,
            word_count=len(cleaned.split()),
            pages=[ParsedPage(page_number=1, text=cleaned)],
            metadata={"format": "markdown"},
        )

    def _parse_plain_text(self, content: bytes, filename: str) -> ParsedDocument:
        """Extracts and normalizes plain text."""
        raw = self._decode_bytes(content)
        cleaned = text_cleaner.clean(raw)
        title = text_cleaner.extract_title_candidate(cleaned) or filename

        return ParsedDocument(
            title=title,
            full_text=cleaned,
            mime_type="text/plain",
            total_pages=1,
            word_count=len(cleaned.split()),
            pages=[ParsedPage(page_number=1, text=cleaned)],
            metadata={"format": "plain_text"},
        )

    @staticmethod
    def _decode_bytes(content: bytes) -> str:
        """Validates text payload (rejects binary NUL bytes) and decodes UTF-8/Latin-1/CP1252."""
        if b"\x00" in content:
            raise DocumentValidationError("Binary content rejected for text/markdown upload.")
        for enc in ("utf-8", "latin-1", "cp1252", "iso-8859-1"):
            try:
                return content.decode(enc)
            except UnicodeDecodeError:
                continue
        raise DocumentValidationError("Unable to decode text document with supported encodings.")


document_parser = DocumentParser()
