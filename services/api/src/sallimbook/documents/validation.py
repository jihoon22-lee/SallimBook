"""Lightweight, safe in-app document validation for household attachments.

Images (JPEG/PNG/WebP) are decoded with Pillow under pixel bounds, EXIF-transposed,
and cleanly re-encoded to strip metadata (supporting Samsung Motion Photos, UltraHDR,
and screenshots without false rejections).

PDFs up to 50 MiB with no page count limit (e.g., full insurance policy booklets)
are parsed with pypdf and checked only for active execution risks (/JavaScript,
/JS, /Launch, /EmbeddedFile, or script-triggering /OpenAction).
"""

import hashlib
import io
import threading
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject

from sallimbook.core.errors import DomainError
from sallimbook.documents.models import MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES

ALLOWED_MIME_TYPES = frozenset({"application/pdf", "image/jpeg", "image/png", "image/webp"})
MAX_IMAGE_PIXELS = 40_000_000
# Configure Pillow's decompression-bomb limit once at import time to avoid thread races.
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
_INSPECTION_SLOT = threading.BoundedSemaphore(4)

_PIL_FORMAT = {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WEBP",
}

_DANGEROUS_PDF_KEYS = frozenset(
    {"/JavaScript", "/JS", "/Launch", "/EmbeddedFile", "/AA", "/RichMedia", "/XFA"}
)
_DANGEROUS_PDF_ACTIONS = frozenset(
    {"/JavaScript", "/Launch", "/GoToE", "/GoToR", "/SubmitForm", "/ImportData"}
)

_ERRORS = {
    "DOCUMENT_TOO_LARGE": (413, "첨부파일 크기를 확인해 주세요. (PDF 50MB · 이미지 15MB 이하)"),
    "DOCUMENT_UNSAFE": (422, "지원하는 PDF·JPEG·PNG·WebP 파일인지 확인해 주세요."),
    "DOCUMENT_IMAGE_UNSUPPORTED": (
        422,
        "이미지 파일을 읽지 못했어요. 다시 저장한 뒤 첨부해 주세요.",
    ),
    "DOCUMENT_MALWARE": (422, "실행 스크립트나 내장 파일이 포함된 PDF는 첨부할 수 없습니다."),
    "DOCUMENT_SCAN_UNAVAILABLE": (503, "첨부파일 처리를 준비하고 있습니다."),
}


@dataclass(frozen=True)
class ValidatedDocument:
    content_type: str
    size_bytes: int
    sha256: str
    page_count: int
    cleaned_bytes: bytes


def _fail(code: str) -> None:
    status, message = _ERRORS[code]
    raise DomainError(code, message, status) from None


def _clean_image(data: bytes, declared_mime: str) -> bytes:
    expected_format = _PIL_FORMAT[declared_mime]
    try:
        with Image.open(io.BytesIO(data)) as img:
            if (img.format or "").upper() != expected_format:
                _fail("DOCUMENT_UNSAFE")
            img.load()
            normalized = ImageOps.exif_transpose(img)
            out = io.BytesIO()
            if expected_format == "JPEG":
                if normalized.mode not in ("RGB", "L"):
                    normalized = normalized.convert("RGB")
                normalized.save(out, format="JPEG", quality=92, optimize=True)
            elif expected_format == "PNG":
                if normalized.mode not in ("RGB", "RGBA", "L", "LA"):
                    normalized = normalized.convert("RGBA")
                normalized.save(out, format="PNG", optimize=True)
            else:
                if normalized.mode not in ("RGB", "RGBA"):
                    normalized = normalized.convert("RGBA")
                normalized.save(out, format="WEBP", quality=90)
            cleaned = out.getvalue()
            if not cleaned or len(cleaned) > MAX_IMAGE_BYTES:
                _fail("DOCUMENT_TOO_LARGE")
            return cleaned
    except DomainError:
        raise
    except UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError:
        _fail("DOCUMENT_IMAGE_UNSUPPORTED")


def _pdf_has_active_script(reader: PdfReader, *, max_steps: int = 250_000) -> bool:
    visited: set[tuple[int, int]] = set()
    stack: list[object] = []

    trailer = getattr(reader, "trailer", None)
    if trailer is None:
        _fail("DOCUMENT_UNSAFE")
    stack.append(trailer)

    # Guard graph traversal depth/count; fail closed if a pathological PDF exceeds the bound.
    steps = 0
    while stack:
        if steps >= max_steps:
            _fail("DOCUMENT_UNSAFE")
        steps += 1
        obj = stack.pop()
        if isinstance(obj, IndirectObject):
            ref = (obj.idnum, obj.generation)
            if ref in visited:
                continue
            visited.add(ref)
            try:
                obj = obj.get_object()
            except Exception:
                _fail("DOCUMENT_UNSAFE")
        if isinstance(obj, DictionaryObject):
            for key, value in obj.items():
                key_str = str(key)
                if key_str in _DANGEROUS_PDF_KEYS:
                    return True
                if key_str == "/S" and str(value) in _DANGEROUS_PDF_ACTIONS:
                    return True
                if key_str == "/OpenAction":
                    # Allow harmless page navigation (/GoTo); block active/external actions.
                    target = value
                    if isinstance(target, IndirectObject):
                        try:
                            target = target.get_object()
                        except Exception:
                            _fail("DOCUMENT_UNSAFE")
                    if isinstance(target, DictionaryObject):
                        action_type = str(target.get("/S", ""))
                        if action_type in _DANGEROUS_PDF_ACTIONS or "/JS" in target:
                            return True
                        stack.append(target)
                    continue
                if isinstance(value, (DictionaryObject, ArrayObject, IndirectObject)):
                    stack.append(value)
        elif isinstance(obj, ArrayObject):
            stack.extend(
                item
                for item in obj
                if isinstance(item, (DictionaryObject, ArrayObject, IndirectObject))
            )
    return False


def _validate_pdf(data: bytes) -> int:
    if b"%PDF-" not in data[:1024]:
        _fail("DOCUMENT_UNSAFE")
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
        if reader.is_encrypted:
            _fail("DOCUMENT_UNSAFE")
        page_count = len(reader.pages)
        if page_count < 1:
            _fail("DOCUMENT_UNSAFE")
        if _pdf_has_active_script(reader):
            _fail("DOCUMENT_MALWARE")
        return page_count
    except DomainError:
        raise
    except PdfReadError, ValueError, TypeError, KeyError, IndexError, RecursionError:
        _fail("DOCUMENT_UNSAFE")


def validate_document(
    data: bytes,
    declared_mime: str,
    *,
    scanner_socket: str | None = None,
    tesseract_path: str | None = None,
    pdftoppm_path: str | None = None,
    inspector_socket: str | None = None,
) -> ValidatedDocument:
    """Validate and normalize household attachment bytes in-process."""
    if type(data) is not bytes or not data or declared_mime not in ALLOWED_MIME_TYPES:
        _fail("DOCUMENT_UNSAFE")
    max_bytes = MAX_DOCUMENT_BYTES if declared_mime == "application/pdf" else MAX_IMAGE_BYTES
    if len(data) > max_bytes:
        _fail("DOCUMENT_TOO_LARGE")
    if not _INSPECTION_SLOT.acquire(blocking=False):
        _fail("DOCUMENT_SCAN_UNAVAILABLE")
    try:
        if declared_mime == "application/pdf":
            page_count = _validate_pdf(data)
            cleaned = data
        else:
            cleaned = _clean_image(data, declared_mime)
            page_count = 1
        return ValidatedDocument(
            content_type=declared_mime,
            size_bytes=len(cleaned),
            sha256=hashlib.sha256(cleaned).hexdigest(),
            page_count=page_count,
            cleaned_bytes=cleaned,
        )
    finally:
        _INSPECTION_SLOT.release()
