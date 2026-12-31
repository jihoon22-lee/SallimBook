"""Read one attached picture or PDF in a process of its own.

`validation` runs this file for every upload: the attachment comes in on standard input, and a
clean, upright picture or the number of pages goes out on standard output. The C libraries behind
the picture formats keep getting fixes for memory errors in hostile files, and a PDF can be built
to use up all time and memory. Here that costs only this process. It is given the attachment and
nothing else, loads what it needs and from then on cannot open a file or a connection, and it has
a limit on its time, its memory and the size of its answer.
"""

import codecs
import io
import re
import resource
import sys
from collections import defaultdict
from dataclasses import dataclass
from itertools import chain

SECONDS = 60
MEMORY_BYTES = 768 * 1024 * 1024  # A 50-megapixel photo needs about 600 MB.
MAX_IMAGE_PIXELS = 40_000_000  # Pillow refuses pictures of more than twice as many.

# How the process ends when it could read the attachment but it must not be kept.
# It ends in any other way when the attachment is damaged or not what it should be.
TOO_LARGE, LOCKED, ACTIVE = 3, 4, 5


@dataclass(frozen=True)
class _Writer:
    format: str
    modes: tuple[str, ...]  # Kept as they are; any other mode becomes the first one.
    # A large photo can outgrow the limit when it is written again: step down before giving up.
    attempts: tuple[dict, ...]


_WRITERS = {
    "image/jpeg": _Writer(
        "JPEG", ("RGB", "L"), tuple({"quality": q, "optimize": True} for q in (92, 80, 65))
    ),
    "image/png": _Writer("PNG", ("RGBA", "RGB", "L", "LA"), ({}, {"optimize": True})),
    "image/webp": _Writer("WEBP", ("RGBA", "RGB"), tuple({"quality": q} for q in (90, 80, 65))),
}


def _on_paper(image):
    """JPEG has no transparency: show see-through parts as white paper instead of black."""
    from PIL import Image

    see_through = image.convert("RGBA")
    paper = Image.new("RGB", see_through.size, "white")
    paper.paste(see_through, mask=see_through.getchannel("A"))
    return paper


def clean_picture(data: bytes, mime_type: str, limit: int) -> bytes:
    """Read whichever format the bytes really are and write only the picture as `mime_type`."""
    from PIL import Image, ImageOps

    writer = _WRITERS[mime_type]
    with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP", "HEIF")) as image:
        ImageOps.exif_transpose(image, in_place=True)
        # Camera, place and comments stay behind; only what the colours need goes along.
        image.info = {
            name: image.info[name] for name in ("icc_profile", "transparency") if name in image.info
        }
        if writer.format == "JPEG" and image.has_transparency_data:
            image = _on_paper(image)
        if image.mode not in writer.modes:
            image = image.convert(writer.modes[0])
        for options in writer.attempts:
            out = io.BytesIO()
            image.save(out, format=writer.format, **options)
            if out.tell() <= limit:
                return out.getvalue()
    sys.exit(TOO_LARGE)


_ACTIVE_KEYS = frozenset({"/JavaScript", "/JS", "/Launch", "/AA", "/RichMedia", "/XFA"})
_ACTIVE_ACTIONS = frozenset(
    {"/JavaScript", "/Launch", "/GoToE", "/GoToR", "/SubmitForm", "/ImportData"}
)
_OBJECT_START = re.compile(rb"(?<!\d)(\d++)[\s\0]++(\d++)[\s\0]++obj")
# The same as words in the file. A short one can also turn up in the data of a photo: a script
# of its own always comes with its action, and /JS counts beside the only other one that has it.
_ACTIVE_WORDS = frozenset(name.encode() for name in _ACTIVE_ACTIONS | {"/XFA"})
_SCRIPTED_MEDIA = frozenset({b"/Rendition", b"/JS"})
_NAME = re.compile(rb"/[^\s\0()<>\[\]{}/%]*+")
_ESCAPED = re.compile(rb"#([0-9A-Fa-f]{2})")
_UNBROKEN = re.compile(rb"[^\s\0()<>\[\]{}]*+")
_THEN_A_NUMBER = re.compile(rb"(?:[\s\0]|%[^\r\n]*)*+[+-]*+\d")


class _Objects:
    """The numbered objects of a PDF, as any viewer may see them."""

    def __init__(self, reader, data: bytes):
        self._reader = reader
        self._data = data
        self._unlisted: dict[int, set[int]] | None = None

    def _generations(self, number: int) -> set[int]:
        listed = {g for g, objects in self._reader.xref.items() if number in objects}
        if number in self._reader.xref_objStm:
            listed.add(0)
        if listed:
            return listed
        # The reader would search the whole file for each object that its table does not list.
        if self._unlisted is None:
            self._unlisted = defaultdict(set)
            for found in _OBJECT_START.finditer(self._data):
                self._unlisted[int(found[1])].add(int(found[2]))
        return self._unlisted.get(number, set())

    def read(self, value) -> list:
        """What `value` stands for: more than one object when the file has several generations.

        Viewers go by the number and ignore the generation. Something the file has but the reader
        cannot make out is not the same as nothing: a viewer might, so the file is refused.
        """
        from pypdf.generic import IndirectObject

        if not isinstance(value, IndirectObject):
            return [value]
        number, objects = value.idnum, []
        for generation in self._generations(number):
            found = self._reader.get_object(IndirectObject(number, generation, self._reader))
            compressed = generation == 0 and number in self._reader.xref_objStm
            if found is None or compressed and (0, number) not in self._reader.resolved_objects:
                raise ValueError("An object of this file cannot be read")
            objects.append(found)
        return objects


def _is_active(reader, objects: _Objects) -> bool:
    """Whether anything in the PDF starts a script, a program or a form, wherever it is."""
    from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject

    seen, waiting = set(), [reader.trailer]
    while waiting:
        value = waiting.pop()
        if isinstance(value, IndirectObject):
            if value.idnum not in seen:
                seen.add(value.idnum)
                waiting.extend(objects.read(value))
        elif isinstance(value, ArrayObject):
            waiting.extend(value)
        elif isinstance(value, DictionaryObject):
            if not _ACTIVE_KEYS.isdisjoint(value):
                return True
            actions = objects.read(value.get("/S"))
            if any(isinstance(name, str) and name in _ACTIVE_ACTIONS for name in actions):
                return True
            waiting.extend(value.values())
    return False


def _in_a_string(text: bytes, at: int) -> bool:
    """Whether the name at `at` is a part of a string, such as a link."""
    opened = text.rfind(b"(", 0, at)
    return opened >= 0 and _UNBROKEN.fullmatch(text, opened + 1, at) is not None


def _mentions_active(reader, objects: _Objects, data: bytes) -> bool:
    """Whether a script, a program or a form is written anywhere in the file, also out of use.

    The reader keeps the first of two entries with the same name and leaves out what follows one
    that it cannot read. A viewer may go on with the rest.
    """
    from pypdf.generic import IndirectObject

    packed = (
        stream.get_data()
        for number in {number for number, _ in reader.xref_objStm.values()}
        for stream in objects.read(IndirectObject(number, 0, reader))
    )
    unseen, in_strings, elsewhere = set(_ACTIVE_WORDS | _SCRIPTED_MEDIA), False, False
    for text in chain([data], packed):
        for found in _NAME.finditer(text):
            name = _ESCAPED.sub(lambda code: bytes([int(code[1], 16)]), found[0])
            if name == b"/S" and _THEN_A_NUMBER.match(text, found.end()):
                elsewhere = True
            elif name in unseen and _in_a_string(text, found.start()):
                in_strings = True
            elif name in unseen:
                unseen.remove(name)
                if name in _ACTIVE_WORDS or unseen.isdisjoint(_SCRIPTED_MEDIA):
                    return True
    # An action can have its name in an object of its own, and a packed object starts wherever
    # its stream says. Only then may a word in a string be more than text.
    return in_strings and elsewhere


def count_pages(data: bytes) -> int:
    """Count the pages of a PDF that opens without a password and only shows something."""
    from pypdf import PasswordType, PdfReader

    if b"%PDF-" not in data[:1024]:
        raise ValueError("Not a PDF")
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
        # One that restricts only editing or printing opens with an empty password.
        locked = reader.is_encrypted and reader.decrypt("") is PasswordType.NOT_DECRYPTED
    except NotImplementedError:
        locked = True  # A lock that only one viewer can open.
    if locked:
        sys.exit(LOCKED)
    pages = len(reader.pages)
    if pages < 1:
        raise ValueError("No pages")
    objects = _Objects(reader, data)
    if _is_active(reader, objects) or _mentions_active(reader, objects, data):
        sys.exit(ACTIVE)
    return pages


def _limit(kind: int, most: int) -> None:
    resource.setrlimit(kind, (most, most))


def main(mime_type: str, limit: int) -> None:
    _limit(resource.RLIMIT_AS, MEMORY_BYTES)
    _limit(resource.RLIMIT_CPU, SECONDS)
    _limit(resource.RLIMIT_FSIZE, limit)
    _limit(resource.RLIMIT_CORE, 0)
    # Load everything first, also what Python and the libraries would load on first use.
    if mime_type == "application/pdf":
        import pypdf  # noqa: F401

        for name in ("charmap", "gbk", "latin-1", "utf-8", "utf-16", "utf-16-be", "utf-16-le"):
            codecs.lookup(name)
    else:
        from PIL import Image
        from pillow_heif import register_heif_opener

        Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
        Image.init()
        register_heif_opener(
            thumbnails=False, depth_images=False, aux_images=False, decode_threads=2
        )
    _limit(resource.RLIMIT_NOFILE, 0)
    data = sys.stdin.buffer.read()
    if mime_type == "application/pdf":
        answer = str(count_pages(data)).encode()
    else:
        answer = clean_picture(data, mime_type, limit)
    sys.stdout.buffer.write(answer)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]))
