"""In-app v2 document validation tests: Pillow image sanitization and 50MiB PDF checks."""

import io

import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, TextStringObject

from sallimbook.core.errors import DomainError
from sallimbook.documents.models import MAX_DOCUMENT_BYTES
from sallimbook.documents.validation import validate_document


def _make_image(fmt: str, *, exif_bytes: bytes | None = None) -> bytes:
    img = Image.new("RGB", (64, 48), color=(34, 103, 95))
    buf = io.BytesIO()
    if fmt == "JPEG" and exif_bytes:
        img.save(buf, format="JPEG", exif=exif_bytes)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def _make_pdf(pages: int = 1, *, js: bool = False, launch: bool = False) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=200, height=200)
    if js:
        writer.add_js("app.alert('xss');")
    if launch:
        writer._root_object[NameObject("/OpenAction")] = DictionaryObject(
            {NameObject("/S"): NameObject("/Launch"), NameObject("/F"): TextStringObject("cmd.exe")}
        )
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_images_are_validated_and_metadata_stripped():
    exif = Image.Exif()
    exif[271] = "SyntheticPhone"
    jpeg = _make_image("JPEG", exif_bytes=exif.tobytes())
    assert b"SyntheticPhone" in jpeg
    validated = validate_document(jpeg, "image/jpeg")
    assert validated.content_type == "image/jpeg"
    assert validated.page_count == 1
    assert b"SyntheticPhone" not in validated.cleaned_bytes

    png = _make_image("PNG")
    assert validate_document(png, "image/png").page_count == 1

    webp = _make_image("WEBP")
    assert validate_document(webp, "image/webp").page_count == 1


def test_mime_mismatch_and_oversized_files_fail_closed():
    png = _make_image("PNG")
    with pytest.raises(DomainError) as exc:
        validate_document(png, "image/jpeg")
    assert exc.value.code == "DOCUMENT_UNSAFE"

    with pytest.raises(DomainError) as exc_big:
        validate_document(b"x" * (MAX_DOCUMENT_BYTES + 1), "application/pdf")
    assert exc_big.value.status == 413


def test_pdf_allows_large_page_counts_and_blocks_active_scripts():
    booklet = _make_pdf(pages=65)
    validated = validate_document(booklet, "application/pdf")
    assert validated.page_count == 65
    assert validated.cleaned_bytes == booklet

    with pytest.raises(DomainError) as exc_js:
        validate_document(_make_pdf(js=True), "application/pdf")
    assert exc_js.value.code == "DOCUMENT_MALWARE"

    with pytest.raises(DomainError) as exc_launch:
        validate_document(_make_pdf(launch=True), "application/pdf")
    assert exc_launch.value.code == "DOCUMENT_MALWARE"
