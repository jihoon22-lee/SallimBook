"""Safe in-app validation of household attachments, each read in a process of its own.

Images (JPEG/PNG/WebP/HEIC) are decoded under pixel bounds, EXIF-transposed, and cleanly
re-encoded to strip metadata (supporting Samsung Motion Photos, UltraHDR, and screenshots
without false rejections). Decoding decides what a picture is, not its name: messengers save
PNGs as .jpg, and the result is written in the declared type either way.

PDFs up to 50 MiB with no page count limit (e.g., full insurance policy booklets) are kept as
they are and checked only for active execution risks: scripts, programs, forms that send
themselves, and embedded media. One that restricts only editing or printing opens without a
password, so it is checked and kept like any other.
"""

import hashlib
import os
import subprocess
import sys
import threading
from dataclasses import dataclass

from sallimbook.core.errors import DomainError
from sallimbook.documents import inspection
from sallimbook.documents.models import MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES

PDF = "application/pdf"
# What a kept picture has to start with, whatever the process that wrote it says.
_PICTURE_STARTS = {
    "image/jpeg": b"\xff\xd8\xff",
    "image/png": b"\x89PNG\r\n\x1a\n",
    "image/webp": b"RIFF",
}
ALLOWED_MIME_TYPES = frozenset({PDF, *_PICTURE_STARTS})
# One at a time: two large photos would not fit in the API's memory together.
_INSPECTION_SLOT = threading.BoundedSemaphore(1)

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
    "DOCUMENT_MALWARE": (422, "실행 스크립트가 들어 있는 PDF는 첨부할 수 없습니다."),
    "DOCUMENT_SCAN_UNAVAILABLE": (503, "첨부파일 처리를 준비하고 있습니다."),
}
_REFUSALS = {
    inspection.TOO_LARGE: "DOCUMENT_TOO_LARGE",
    inspection.LOCKED: "DOCUMENT_PASSWORD_REQUIRED",
    inspection.ACTIVE: "DOCUMENT_MALWARE",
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


def _inspect(data: bytes, mime_type: str, limit: int) -> bytes:
    """Run `inspection` on `data` and return its answer of at most `limit` bytes."""
    unreadable = "DOCUMENT_UNSAFE" if mime_type == PDF else "DOCUMENT_IMAGE_UNSUPPORTED"
    # The answer goes into a file in memory, so the system itself stops one that is too large.
    with open(os.memfd_create("inspected"), "w+b") as answer:
        try:
            ended = subprocess.run(
                [sys.executable, "-I", "-B", inspection.__file__, mime_type, str(limit)],
                input=data,
                stdout=answer,
                stderr=subprocess.DEVNULL,
                cwd="/",
                env={"MALLOC_ARENA_MAX": "1"},  # Threads would reserve memory they never use.
                timeout=inspection.SECONDS,
            )
        except subprocess.TimeoutExpired:
            _fail(unreadable)
        except OSError:
            _fail("DOCUMENT_SCAN_UNAVAILABLE")
        if ended.returncode != 0:
            _fail(_REFUSALS.get(ended.returncode, unreadable))
        answer.seek(0)
        return answer.read()


def _clean_image(data: bytes, mime_type: str) -> bytes:
    picture = _inspect(data, mime_type, MAX_IMAGE_BYTES)
    if not picture.startswith(_PICTURE_STARTS[mime_type]):
        _fail("DOCUMENT_IMAGE_UNSUPPORTED")
    return picture


def validate_document(data: bytes, declared_mime: str) -> ValidatedDocument:
    """Validate household attachment bytes and return what is kept of them."""
    if type(data) is not bytes or not data or declared_mime not in ALLOWED_MIME_TYPES:
        _fail("DOCUMENT_UNSAFE")
    max_bytes = MAX_DOCUMENT_BYTES if declared_mime == PDF else MAX_IMAGE_BYTES
    if len(data) > max_bytes:
        _fail("DOCUMENT_TOO_LARGE")
    if not _INSPECTION_SLOT.acquire(blocking=False):
        _fail("DOCUMENT_SCAN_UNAVAILABLE")
    try:
        if declared_mime == PDF:
            page_count = int(_inspect(data, PDF, limit=20))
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
