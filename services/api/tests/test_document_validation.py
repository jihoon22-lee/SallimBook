"""In-app v2 document validation tests: Pillow image sanitization and 50MiB PDF checks."""

import io

import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, TextStringObject

from sallimbook.core.errors import DomainError
from sallimbook.documents import validation
from sallimbook.documents.models import MAX_DOCUMENT_BYTES
from sallimbook.documents.validation import (
    MAX_IMAGE_PIXELS,
    _pdf_has_active_script,
    validate_document,
)


def _make_image(fmt: str, *, exif_bytes: bytes | None = None) -> bytes:
    img = Image.new("RGB", (64, 48), color=(34, 103, 95))
    buf = io.BytesIO()
    if fmt == "JPEG" and exif_bytes:
        img.save(buf, format="JPEG", exif=exif_bytes)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def _make_pdf(
    pages: int = 1,
    *,
    js: bool = False,
    launch: bool = False,
    additional_action: bool = False,
) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=200, height=200)
    if js:
        writer._root_object[NameObject("/OpenAction")] = DictionaryObject(
            {
                NameObject("/S"): NameObject("/JavaScript"),
                NameObject("/JS"): TextStringObject("app.alert('xss');"),
            }
        )
    if launch:
        writer._root_object[NameObject("/OpenAction")] = DictionaryObject(
            {NameObject("/S"): NameObject("/Launch"), NameObject("/F"): TextStringObject("cmd.exe")}
        )
    if additional_action:
        writer._root_object[NameObject("/AA")] = DictionaryObject(
            {NameObject("/WC"): DictionaryObject({NameObject("/S"): NameObject("/JavaScript")})}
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

    with pytest.raises(DomainError) as exc_aa:
        validate_document(_make_pdf(additional_action=True), "application/pdf")
    assert exc_aa.value.code == "DOCUMENT_MALWARE"


def test_pdf_scanner_fails_closed_on_step_limit_and_broken_indirect_object():
    from pypdf import PdfReader
    from pypdf.generic import IndirectObject

    reader = PdfReader(io.BytesIO(_make_pdf(pages=5)))
    with pytest.raises(DomainError) as exc_limit:
        _pdf_has_active_script(reader, max_steps=2)
    assert exc_limit.value.code == "DOCUMENT_UNSAFE"

    class _BrokenIndirect(IndirectObject):
        def get_object(self):
            raise RuntimeError("corrupt xref")

    class _FakeReader:
        trailer = DictionaryObject({NameObject("/Bad"): _BrokenIndirect(99, 0, reader)})

    with pytest.raises(DomainError) as exc_broken:
        _pdf_has_active_script(_FakeReader())
    assert exc_broken.value.code == "DOCUMENT_UNSAFE"


def test_image_pixel_limit_is_configured_globally_once():
    assert Image.MAX_IMAGE_PIXELS == MAX_IMAGE_PIXELS
    validated = validate_document(_make_image("PNG"), "image/png")
    assert validated.page_count == 1
    assert Image.MAX_IMAGE_PIXELS == MAX_IMAGE_PIXELS


@pytest.mark.parametrize(("mode", "fmt", "output"), [("CMYK", "JPEG", "RGB"), ("P", "PNG", "RGBA")])
def test_attachment_normalizes_uncommon_image_modes(mode, fmt, output):
    buf = io.BytesIO()
    Image.new(mode, (20, 30)).save(buf, format=fmt)
    result = validate_document(buf.getvalue(), "image/" + fmt.lower())
    with Image.open(io.BytesIO(result.cleaned_bytes)) as img:
        assert img.mode == output and img.size == (20, 30)
    assert result.size_bytes == len(result.cleaned_bytes)


def test_invalid_and_empty_document_submissions_do_not_yield_attachments():
    blank_pdf = io.BytesIO()
    PdfWriter().write(blank_pdf)
    for data, mime in [
        (b"", "image/png"),
        (b"plain", "application/pdf"),
        (blank_pdf.getvalue(), "application/pdf"),
        (b"plain", "text/plain"),
    ]:
        with pytest.raises(DomainError) as err:
            validate_document(data, mime)
        assert err.value.code == "DOCUMENT_UNSAFE"


def test_inspection_requires_capacity_and_limits_normalized_file_size(monkeypatch):
    from threading import BoundedSemaphore

    slot = BoundedSemaphore(1)
    monkeypatch.setattr(validation, "_INSPECTION_SLOT", slot)
    data = _make_image("PNG")
    with slot, pytest.raises(DomainError) as err:
        validate_document(data, "image/png")
    assert err.value.code == "DOCUMENT_SCAN_UNAVAILABLE"
    assert validate_document(data, "image/png").page_count == 1
    monkeypatch.setattr(validation, "MAX_IMAGE_BYTES", 1)
    with pytest.raises(DomainError) as err:
        validation._clean_image(data, "image/png")
    assert err.value.code == "DOCUMENT_TOO_LARGE"
