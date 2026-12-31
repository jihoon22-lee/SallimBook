"""In-app v2 document validation tests: Pillow image sanitization and 50MiB PDF checks."""

import base64
import io
import subprocess
import sys
import zlib

import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, TextStringObject

from sallimbook.core.errors import DomainError
from sallimbook.documents import inspection, validation
from sallimbook.documents.models import MAX_DOCUMENT_BYTES
from sallimbook.documents.schemas import DocumentCreate
from sallimbook.documents.validation import validate_document

# A drawn 96x64 picture: red top left, grey elsewhere, camera name "SyntheticPhone", and stored
# with "turn right to view" the way a phone held upright does.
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


def _refused(data: bytes, mime: str) -> str:
    with pytest.raises(DomainError) as refused:
        validate_document(data, mime)
    return refused.value.code


def test_every_attachment_is_read_in_a_process_of_its_own(monkeypatch):
    run, calls = subprocess.run, []

    def watched(command, **options):
        calls.append(options)
        return run(command, **options)

    monkeypatch.setattr(validation.subprocess, "run", watched)
    validate_document(HEIC_PHOTO, "image/jpeg")
    validate_document(_make_image("PNG"), "image/png")
    validate_document(_make_pdf(), "application/pdf")
    # Nothing of the API's surroundings goes along: no settings, no working directory.
    assert [(call["env"], call["cwd"]) for call in calls] == [({"MALLOC_ARENA_MAX": "1"}, "/")] * 3
    # The libraries that read attachments never load beside the keys and sessions of the API.
    loaded = "import sallimbook.documents.router, sys; print(*sys.modules)"
    modules = run([sys.executable, "-c", loaded], capture_output=True, text=True, check=True)
    assert "sallimbook.documents.validation" in modules.stdout.split()
    assert not {"PIL", "pillow_heif", "pypdf"} & set(modules.stdout.split())


@pytest.mark.parametrize(
    ("answer", "kept"),
    [
        ("JPEG + (b'reached' if reach() else b'nothing')", b"\xff\xd8\xffnothing"),
        ("b'<html>' + JPEG", None),
        ("JPEG + bytes(limit)", None),
        ("os.abort()", None),
    ],
)
def test_a_reader_taken_over_by_a_file_gets_nowhere(answer, kept, monkeypatch, tmp_path):
    (tmp_path / "secret").write_text("synthetic")
    taken_over = tmp_path / "taken_over.py"
    taken_over.write_text(f"""
import importlib.util, os, socket, sys
spec = importlib.util.spec_from_file_location("inspection", {inspection.__file__!r})
sys.modules["inspection"] = reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
JPEG = b"\\xff\\xd8\\xff"

def reach():
    for attempt in (
        lambda: open({str(tmp_path / "secret")!r}),
        lambda: open(f"/proc/{{os.getppid()}}/environ"),
        lambda: os.listdir("/"),
        socket.socket,
    ):
        try:
            attempt()
        except OSError:
            continue
        return True
    return False

reader.clean_picture = lambda data, mime_type, limit: {answer}
reader.main(sys.argv[1], int(sys.argv[2]))
""")
    monkeypatch.setattr(inspection, "__file__", str(taken_over))
    if kept is None:
        assert _refused(b"photo", "image/jpeg") == "DOCUMENT_IMAGE_UNSUPPORTED"
    else:
        assert validate_document(b"photo", "image/jpeg").cleaned_bytes == kept


def test_an_attachment_that_cannot_be_read_costs_only_its_own_process(monkeypatch):
    photo, scan = HEIC_PHOTO, _make_image("PNG")
    for broken in (
        photo[:-100],
        photo[:40],
        b"\0\0\0\x18ftypheic" + b"\0" * 400,
        scan[:60],
        scan[:40] + b"\0" * 20 + scan[60:],
        _make_image("JPEG")[:200],
        _make_image("WEBP")[:40],
    ):
        assert _refused(broken, "image/jpeg") == "DOCUMENT_IMAGE_UNSUPPORTED"
    monkeypatch.setattr(inspection, "SECONDS", 0.01)
    assert _refused(photo, "image/jpeg") == "DOCUMENT_IMAGE_UNSUPPORTED"
    assert _refused(_make_pdf(), "application/pdf") == "DOCUMENT_UNSAFE"

    def no_room(*_, **__):
        raise OSError

    # Not the file's fault: it can be sent again.
    monkeypatch.setattr(validation.subprocess, "run", no_room)
    assert _refused(photo, "image/jpeg") == "DOCUMENT_SCAN_UNAVAILABLE"


def test_the_first_picture_of_a_multi_picture_jpeg_is_kept():
    # Portrait shots carry a second picture in the same file.
    first, second = Image.new("RGB", (40, 30), "white"), Image.new("RGB", (40, 30), "black")
    buf = io.BytesIO()
    first.save(buf, format="MPO", save_all=True, append_images=[second])
    with Image.open(io.BytesIO(buf.getvalue())) as opened:
        assert opened.format == "MPO"
    picture = _opened(validate_document(buf.getvalue(), "image/jpeg"))
    assert picture.format == "JPEG" and min(picture.getpixel((5, 5))) > 240


@pytest.mark.parametrize("declared", ["JPEG", "PNG", "WEBP"])
def test_notes_written_into_a_picture_stay_behind(declared):
    commented = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(commented, format="JPEG", comment=b"SyntheticPlace")
    assert b"SyntheticPlace" in commented.getvalue()
    result = validate_document(commented.getvalue(), f"image/{declared.lower()}")
    assert b"SyntheticPlace" not in result.cleaned_bytes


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


_SCRIPT = b"<< /S /JavaScript /JS (app.alert\\(1\\)) >>"


def _raw_pdf(opens: bytes, objects=None, compressed=None, *, generation=0) -> bytes:
    """A one-page PDF written by hand that says what it `opens` with.

    `compressed` lists the objects that are in the object stream with the number 4, which can be
    of another `generation`.
    """
    body = {
        1: b"<< /Type /Catalog /Pages 2 0 R /OpenAction " + opens + b" >>",
        2: b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        3: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
    }
    body.update(objects or {})
    data, rows = bytearray(b"%PDF-1.7\n"), {number: (2, 4, 0) for number in compressed or ()}
    for number, content in sorted(body.items()):
        rows[number] = (1, len(data), generation if number == 4 else 0)
        data += b"%d %d obj\n%s\nendobj\n" % (number, rows[number][2], content)
    last, start = max(rows) + 1, len(data)
    rows[last] = (1, start, 0)
    table = b"".join(
        bytes([kind]) + where.to_bytes(4) + index.to_bytes(2)
        for kind, where, index in (rows.get(n, (0, 0, 0)) for n in range(last + 1))
    )
    data += b"%d 0 obj\n<< /Type /XRef /Size %d /W [1 4 2] /Root 1 0 R /Length %d >>\n" % (
        last,
        last + 1,
        len(table),
    )
    data += b"stream\n%s\nendstream\nendobj\nstartxref\n%d\n%%%%EOF\n" % (table, start)
    return bytes(data)


def _object_stream(number: int, content: bytes, *, count: int = 1, skip: int = 0) -> bytes:
    """An object stream with one object. A reader has to `skip` so much before it starts."""
    head = b"%d %d " % (number, skip)
    packed = zlib.compress(head + content)
    return (
        b"<< /Type /ObjStm /N %d /First %d /Filter /FlateDecode /Length %d >>\nstream\n"
        % (count, len(head), len(packed))
        + packed
        + b"\nendstream"
    )


def test_an_opening_action_that_only_turns_to_a_page_is_fine():
    for opens in (b"[3 0 R /Fit]", b"<< /S /GoTo /D [3 0 R /Fit] >>", b"5 0 R", b"null"):
        pdf = _raw_pdf(opens, {5: b"<< /S /GoTo /D [3 0 R /Fit] >>"})
        assert validate_document(pdf, "application/pdf").page_count == 1
    packed = _raw_pdf(b"5 0 R", {4: _object_stream(5, b"[3 0 R /Fit]")}, compressed=[5])
    assert validate_document(packed, "application/pdf").page_count == 1


@pytest.mark.parametrize(
    ("opens", "objects", "compressed"),
    [
        (b"5 0 R", {5: _SCRIPT}, []),
        (b"5 0 R", {4: _object_stream(5, _SCRIPT)}, [5]),
        # Viewers go by the number: another generation leads to the same object.
        (b"5 1 R", {5: _SCRIPT}, []),
        (b"<< /S 5 0 R /F (synthetic) >>", {5: b"/Launch"}, []),
        (b"<< /S 5 1 R /F (synthetic) >>", {5: b"/Launch"}, []),
        (b"<< /S /GoTo /D [3 0 R /Fit] /Next [5 0 R] >>", {5: _SCRIPT}, []),
        (b"<< /S /L#61unch /F (synthetic) >>", {}, []),
    ],
)
def test_a_script_is_found_however_the_pdf_refers_to_it(opens, objects, compressed):
    assert _refused(_raw_pdf(opens, objects, compressed), "application/pdf") == "DOCUMENT_MALWARE"


_TURNS = b"<< /S /GoTo /D [3 0 R /Fit] "


@pytest.mark.parametrize(
    ("opens", "objects", "compressed"),
    [
        # Of two entries with the same name viewers may take the other one.
        (b"[3 0 R /Fit] /OpenAction 5 0 R", {5: _SCRIPT}, []),
        (b"[3 0 R /Fit] /OpenAction 5 0 R", {4: _object_stream(5, _SCRIPT)}, [5]),
        (_TURNS + b"/S/Launch /F (synthetic) >>", {}, []),
        (_TURNS + b"/S /L#61unch /F (synthetic) >>", {}, []),
        # What cannot be read ends the entries for one reader and only this entry for another.
        (_TURNS + b"/X ? /Next << /S /Launch /F (synthetic) >> >>", {}, []),
        (b"5 0 R", {4: _object_stream(5, _TURNS + b"/X ? /Next << /S /Launch >> >>")}, [5]),
        (_TURNS + b"null /Next << /S /Launch /F (synthetic) >> >>", {}, []),
        # Media that comes with a script, and a form that follows a name without a space.
        (_TURNS + b">> /OpenAction << /S /Rendition /OP 0 /JS (synthetic) >>", {}, []),
        (b"[3 0 R /Fit] /AcroForm << >> /AcroForm <</X/Y/XFA(synthetic)>>", {}, []),
    ],
)
def test_a_script_is_found_where_the_reader_leaves_it_out(opens, objects, compressed):
    assert _refused(_raw_pdf(opens, objects, compressed), "application/pdf") == "DOCUMENT_MALWARE"


def test_a_script_is_found_in_packed_objects_the_reader_overlooks():
    again = b"[3 0 R /Fit] /OpenAction "
    # An object starts where its stream says, even in the middle of what looks like a string.
    in_a_string = {4: _object_stream(5, b"(/Launch ", skip=1)}
    named = (b"/S 5 0 R", b"/S% synthetic\n+5 0 R", b"/S +\n5 0 R", b"/S .5E1 0 R")
    for pdf in (
        _raw_pdf(again + b"5 0 R", {4: _object_stream(5, _SCRIPT)}, [5], generation=1),
        *(_raw_pdf(again + b"<< " + name + b" >>", in_a_string, [5]) for name in named),
    ):
        assert _refused(pdf, "application/pdf") == "DOCUMENT_MALWARE"


def test_a_pdf_with_small_mistakes_and_links_is_kept():
    for more in (
        b"/PageMode /UseNone /PageMode /UseOutlines",
        b"/X ? /PageMode /UseNone",
        b"/URI << /Base (https://example.com/wiki/JavaScript) >>",
        b"/X << /S /Rendition /OP 0 >>",
    ):
        for pdf in (
            _raw_pdf(b"[3 0 R /Fit] " + more),
            _raw_pdf(b"[3 0 R /Fit] /X 5 0 R", {4: _object_stream(5, b"<< " + more + b">>")}, [5]),
        ):
            assert validate_document(pdf, "application/pdf").page_count == 1


def test_a_pdf_with_something_unreadable_inside_is_refused():
    for pdf in (
        # The table names an object that its stream does not give out: a viewer might find it.
        _raw_pdf(b"5 0 R", {4: _object_stream(5, _SCRIPT, count=0)}, compressed=[5]),
        _raw_pdf(b"5 0 R", {4: b"<< /Type /ObjStm /N 1 /First 4 >>"}, compressed=[5]),
        # A stream whose length is written in itself.
        _raw_pdf(b"5 0 R", {5: b"<< /Length 5 0 R >>\nstream\nx\nendstream"}),
        _make_pdf()[:200],
    ):
        assert _refused(pdf, "application/pdf") == "DOCUMENT_UNSAFE"


def test_references_to_nothing_do_not_hold_up_a_pdf(monkeypatch):
    # Looking through the whole file for each of them would take minutes.
    nowhere = b" ".join(b"%d 0 R" % number for number in range(1000, 21000))
    padding = b"<< /Length 20000000 >>\nstream\n" + b"0" * 20_000_000 + b"\nendstream"
    pdf = _raw_pdf(b"[5 0 R 6 0 R]", {5: b"[" + nowhere + b"]", 6: padding})
    monkeypatch.setattr(inspection, "SECONDS", 30)
    assert validate_document(pdf, "application/pdf").page_count == 1


_LARGE_HEIC = """
import sys
from PIL import Image
from pillow_heif import from_pillow

upright = Image.Exif()
upright[274] = 6
photo = from_pillow(Image.new("RGB", (8160, 6120), "white"))
photo.info["exif"] = upright.tobytes()
photo.save(sys.stdout.buffer, quality=30)
"""


def test_a_50_megapixel_photo_fits_and_an_enormous_picture_does_not():
    command = [sys.executable, "-c", _LARGE_HEIC]
    photo = subprocess.run(command, capture_output=True, check=True).stdout
    assert _opened(validate_document(photo, "image/jpeg")).size == (6120, 8160)

    enormous = io.BytesIO()
    Image.new("1", (9100, 9100)).save(enormous, format="PNG")
    assert _refused(enormous.getvalue(), "image/png") == "DOCUMENT_IMAGE_UNSUPPORTED"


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
