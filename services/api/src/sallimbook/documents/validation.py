"""Lightweight, safe in-app document validation for household attachments.

Images (JPEG/PNG/WebP/HEIC) are decoded under pixel bounds, EXIF-transposed, and cleanly
re-encoded to strip metadata (supporting Samsung Motion Photos, UltraHDR, and screenshots
without false rejections). Decoding decides what a picture is, not its name: messengers save
PNGs as .jpg, and the result is written in the declared type either way.

PDFs up to 50 MiB with no page count limit (e.g., full insurance policy booklets)
are parsed with pypdf and checked only for active execution risks (/JavaScript,
/JS, /Launch, /EmbeddedFile, or script-triggering /OpenAction). One that restricts only
editing or printing opens without a password, so it is checked and kept like any other.
"""

import hashlib
import io
import threading
from dataclasses import dataclass

from pypdf import PasswordType, PdfReader
from pypdf.errors import PdfReadError
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject

from sallimbook.core.errors import DomainError
from sallimbook.documents import pictures
from sallimbook.documents.models import MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES

ALLOWED_MIME_TYPES = frozenset({"application/pdf", "image/jpeg", "image/png", "image/webp"})
_INSPECTION_SLOT = threading.BoundedSemaphore(4)

_DANGEROUS_PDF_KEYS = frozenset(
    {"/JavaScript", "/JS", "/Launch", "/EmbeddedFile", "/AA", "/RichMedia", "/XFA"}
)
_DANGEROUS_PDF_ACTIONS = frozenset(
    {"/JavaScript", "/Launch", "/GoToE", "/GoToR", "/SubmitForm", "/ImportData"}
)

_ERRORS = {
    "DOCUMENT_TOO_LARGE": (413, "첨부파일 크기를 확인해 주세요. (PDF 50MB · 이미지 15MB 이하)"),
    "DOCUMENT_UNSAFE": (422, "PDF나 사진(JPEG·PNG·WebP·HEIC) 파일인지 확인해 주세요."),
    "DOCUMENT_PASSWORD_REQUIRED": (
        422,
        "열 때 비밀번호가 필요한 PDF예요. 비밀번호를 푼 파일로 다시 첨부해 주세요.",
    ),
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
    rewrite = pictures.rewrite_heic if pictures.is_heic(data) else pictures.rewrite
    try:
        return rewrite(data, declared_mime, MAX_IMAGE_BYTES)
    except pictures.PictureTooLarge:
        _fail("DOCUMENT_TOO_LARGE")
    except pictures.PictureUnreadable:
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
        if reader.is_encrypted and reader.decrypt("") is PasswordType.NOT_DECRYPTED:
            _fail("DOCUMENT_PASSWORD_REQUIRED")
        page_count = len(reader.pages)
        if page_count < 1:
            _fail("DOCUMENT_UNSAFE")
        if _pdf_has_active_script(reader):
            _fail("DOCUMENT_MALWARE")
        return page_count
    except DomainError:
        raise
    except NotImplementedError:
        # A viewer-specific lock (DRM) cannot be opened here, so its contents cannot be checked.
        _fail("DOCUMENT_PASSWORD_REQUIRED")
    except PdfReadError, ValueError, TypeError, KeyError, IndexError, RecursionError:
        _fail("DOCUMENT_UNSAFE")


def validate_document(data: bytes, declared_mime: str) -> ValidatedDocument:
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
