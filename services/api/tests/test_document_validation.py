"""In-app v2 document validation tests: Pillow image sanitization and 50MiB PDF checks."""

import base64
import io
import sys

import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, TextStringObject

from sallimbook.core.errors import DomainError
from sallimbook.documents import pictures, validation
from sallimbook.documents.models import MAX_DOCUMENT_BYTES
from sallimbook.documents.pictures import MAX_IMAGE_PIXELS
from sallimbook.documents.schemas import DocumentCreate
from sallimbook.documents.validation import _pdf_has_active_script, validate_document

# A drawn 96x64 picture: red top left, grey elsewhere, camera name "SyntheticPhone", and stored
# with "turn right to view" the way a phone held upright does. It is kept as bytes because making
# one here would load the HEIC library into this process, which the API must never do.
HEIC_PHOTO = base64.b64decode("""
AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAZ9tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAA
AAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABwwABAAAAAAAAAEEAAgAAAAACBAABAAAAAAAAAEAAAAA4aWlu
ZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAAA5waXRtAAAAAAABAAAA
3mlwcnAAAAC+aXBjbwAAAHhodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMA
AAMAHroCQGEAAQArQgEBA3AAAAMAkAAAAwAAAwAeoDCBBZbqSSmubgIaDAgAAAMAyAAAAwAIQGIAAQAHRAHBcrAi
QAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAABgAAAAQAAAAA5waXhpAAAAAAEIAAAACWlyb3QDAAAA
GGlwbWEAAAAAAAAAAQABBYECAwSFAAAAGmlyZWYAAAAAAAAADmNkc2MAAgABAAEAAACJbWRhdAAAAD0oAa9Yi48H
SS//+Vrv/6j/IfKAYdG4t+U2Yu3Pn+eQKAx2FY5YGZ7F4255cAhZsH/990HHUHd/jyi8733cAAAABkV4aWYAAE1N
ACoAAAAIAAIBDwACAAAADwAAACYBEgADAAAAAQAGAAAAAAAAU3ludGhldGljUGhvbmUAAA==
""")


def _make_image(fmt: str, *, exif_bytes: bytes | None = None) -> bytes:
    img = Image.new("RGB", (64, 48), color=(34, 103, 95))
    buf = io.BytesIO()
    if exif_bytes:
        img.save(buf, format=fmt, exif=exif_bytes)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def _opened(document) -> Image.Image:
    with Image.open(io.BytesIO(document.cleaned_bytes)) as img:
        img.load()
        return img


def _make_pdf(
    pages: int = 1,
    *,
    js: bool = False,
    launch: bool = False,
    additional_action: bool = False,
    open_password: str | None = None,
    algorithm: str = "AES-256",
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
    if open_password is not None:
        # An empty one opens for everybody and only restricts what a viewer lets them change.
        writer.encrypt(
            user_password=open_password,
            owner_password="synthetic-owner",
            permissions_flag=0,
            algorithm=algorithm,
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


@pytest.mark.parametrize("declared", ["JPEG", "PNG", "WEBP"])
@pytest.mark.parametrize("real", ["JPEG", "PNG", "WEBP"])
def test_a_picture_named_after_another_format_is_written_in_the_declared_one(real, declared):
    exif = Image.Exif()
    exif[271] = "SyntheticPhone"
    named = _make_image(real, exif_bytes=exif.tobytes())
    assert b"SyntheticPhone" in named
    result = validate_document(named, f"image/{declared.lower()}")
    picture = _opened(result)
    assert picture.format == declared and picture.size == (64, 48)
    assert result.content_type == f"image/{declared.lower()}"
    assert b"SyntheticPhone" not in result.cleaned_bytes


def test_heic_photos_become_upright_pictures_without_camera_data():
    assert b"SyntheticPhone" in HEIC_PHOTO
    for declared in ("JPEG", "PNG", "WEBP"):
        result = validate_document(HEIC_PHOTO, f"image/{declared.lower()}")
        picture = _opened(result)
        assert picture.format == declared and picture.size == (64, 96)
        assert b"SyntheticPhone" not in result.cleaned_bytes
        # Turned once, not twice: the red corner moved from top left to top right.
        red, _, blue = picture.convert("RGB").getpixel((60, 4))
        assert red > 150 and blue < 90
        assert min(picture.convert("RGB").getpixel((4, 4))) > 200


def test_heic_is_read_in_a_limited_process_of_its_own(monkeypatch):
    run, calls = pictures.subprocess.run, []

    def watched(command, **options):
        calls.append(options)
        return run(command, **options)

    monkeypatch.setattr(pictures.subprocess, "run", watched)
    validate_document(HEIC_PHOTO, "image/jpeg")
    assert [(call["env"], call["cwd"]) for call in calls] == [({}, "/")]
    # The library never loaded beside the keys and sessions this process stands for.
    assert not {"pillow_heif", "_pillow_heif"} & sys.modules.keys()

    # Whatever happens to that process, the upload is refused and this one goes on.
    for broken in (HEIC_PHOTO[:-100], HEIC_PHOTO[:40], b"\0\0\0\x18ftypheic" + b"\0" * 400):
        with pytest.raises(DomainError) as exc:
            validate_document(broken, "image/jpeg")
        assert exc.value.code == "DOCUMENT_IMAGE_UNSUPPORTED"
    monkeypatch.setattr(validation, "MAX_IMAGE_BYTES", 10)
    with pytest.raises(DomainError) as large:
        validation._clean_image(HEIC_PHOTO, "image/jpeg")
    assert large.value.code == "DOCUMENT_TOO_LARGE"
    monkeypatch.setattr(pictures, "HEIC_SECONDS", 0.01)
    with pytest.raises(DomainError) as slow:
        validation._clean_image(HEIC_PHOTO, "image/jpeg")
    assert slow.value.code == "DOCUMENT_IMAGE_UNSUPPORTED"


def test_the_first_picture_of_a_multi_picture_jpeg_is_kept():
    # Portrait shots carry a second picture in the same file.
    first, second = Image.new("RGB", (40, 30), "white"), Image.new("RGB", (40, 30), "black")
    buf = io.BytesIO()
    first.save(buf, format="MPO", save_all=True, append_images=[second])
    with Image.open(io.BytesIO(buf.getvalue())) as opened:
        assert opened.format == "MPO"
    picture = _opened(validate_document(buf.getvalue(), "image/jpeg"))
    assert picture.format == "JPEG" and min(picture.getpixel((5, 5))) > 240


def test_see_through_parts_become_white_paper_in_a_jpeg():
    drawing = Image.new("RGBA", (20, 10), (0, 0, 0, 0))
    drawing.paste((200, 30, 30, 255), (0, 0, 10, 10))
    buf = io.BytesIO()
    drawing.save(buf, format="PNG")
    picture = _opened(validate_document(buf.getvalue(), "image/jpeg"))
    assert min(picture.getpixel((17, 5))) > 240
    assert picture.getpixel((2, 5))[0] > 150 and picture.getpixel((2, 5))[2] < 90


def test_other_picture_formats_and_oversized_files_are_refused():
    for fmt in ("GIF", "BMP", "TIFF"):
        with pytest.raises(DomainError) as exc:
            validate_document(_make_image(fmt), "image/png")
        assert exc.value.code == "DOCUMENT_IMAGE_UNSUPPORTED"

    with pytest.raises(DomainError) as exc_pdf:
        validate_document(_make_pdf(), "image/jpeg")
    assert exc_pdf.value.code == "DOCUMENT_IMAGE_UNSUPPORTED"

    with pytest.raises(DomainError) as exc_big:
        validate_document(b"x" * (MAX_DOCUMENT_BYTES + 1), "application/pdf")
    assert exc_big.value.status == 413


@pytest.mark.parametrize("algorithm", ["RC4-128", "AES-128", "AES-256"])
def test_a_pdf_that_opens_without_a_password_is_kept_and_still_checked(algorithm):
    restricted = _make_pdf(pages=3, open_password="", algorithm=algorithm)
    result = validate_document(restricted, "application/pdf")
    assert result.page_count == 3 and result.cleaned_bytes == restricted

    for script in ({"js": True}, {"launch": True}, {"additional_action": True}):
        with pytest.raises(DomainError) as active:
            validate_document(
                _make_pdf(open_password="", algorithm=algorithm, **script), "application/pdf"
            )
        assert active.value.code == "DOCUMENT_MALWARE"

    with pytest.raises(DomainError) as closed:
        validate_document(
            _make_pdf(open_password="synthetic-open", algorithm=algorithm), "application/pdf"
        )
    assert closed.value.code == "DOCUMENT_PASSWORD_REQUIRED"


def test_a_pdf_with_a_viewer_specific_lock_says_it_is_locked():
    locked = _make_pdf(open_password="").replace(b"/Standard", b"/OtherDRM")
    with pytest.raises(DomainError) as exc:
        validate_document(locked, "application/pdf")
    assert exc.value.code == "DOCUMENT_PASSWORD_REQUIRED"


def test_a_photo_that_grows_when_written_again_steps_down_in_quality(monkeypatch):
    noise = io.BytesIO()
    Image.effect_noise((200, 200), 60).convert("RGB").save(noise, format="JPEG", quality=70)
    largest = validate_document(noise.getvalue(), "image/jpeg").size_bytes
    monkeypatch.setattr(validation, "MAX_IMAGE_BYTES", largest - 1)
    smaller = validate_document(noise.getvalue(), "image/jpeg")
    assert smaller.size_bytes < largest
    assert _opened(smaller).size == (200, 200)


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


@pytest.mark.parametrize(
    ("given", "mime", "kept", "kept_mime"),
    [
        ("영수증.jpeg", "image/jpeg", "영수증.jpeg", "image/jpeg"),
        ("영수증.JPG", "image/jpeg", "영수증.JPG", "image/jpeg"),
        ("화면 캡처.jpg", "image/png", "화면 캡처.png", "image/png"),
        ("IMG_0001.HEIC", "image/heic", "IMG_0001.jpg", "image/jpeg"),
        ("IMG_0002.heif", "image/heif", "IMG_0002.jpg", "image/jpeg"),
        ("2026.12.31 영수증", "image/webp", "2026.12.31 영수증.webp", "image/webp"),
        ("보험증권", "application/pdf", "보험증권.pdf", "application/pdf"),
        ("약관.html", "application/pdf", "약관.html.pdf", "application/pdf"),
        ("가" * 255, "application/pdf", "가" * 251 + ".pdf", "application/pdf"),
    ],
)
def test_the_kept_name_ends_with_the_kept_type(given, mime, kept, kept_mime):
    document = DocumentCreate(
        original_name=given,
        mime_type=mime,
        size_bytes=10,
        checksum_sha256="0" * 64,
        target={"kind": "asset", "id": "00000000-0000-4000-8000-000000000001"},
    )
    assert (document.stored_name, document.stored_mime_type) == (kept, kept_mime)
