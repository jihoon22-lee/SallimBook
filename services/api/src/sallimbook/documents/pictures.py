"""Rewrite an attached picture as a clean, upright JPEG, PNG or WebP.

JPEG, PNG and WebP are read here in the API. HEIC, which phones save photos as, is read by running
this file as a short-lived process of its own: the C libraries behind it keep getting fixes for
memory errors in hostile files, so they never load beside the API's keys and sessions. The process
gets the photo and nothing else, has a memory and time limit, and takes only itself down in a crash.
"""

import io
import resource
import subprocess
import sys
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_IMAGE_PIXELS = 40_000_000
# Configure Pillow's decompression-bomb limit once at import time to avoid thread races.
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

HEIC_SECONDS = 60
HEIC_MEMORY_BYTES = 768 * 1024 * 1024  # A 50-megapixel photo needs about 600 MB.
_TOO_LARGE = 3


class PictureUnreadable(Exception):
    """No picture of a supported format comes out of these bytes."""


class PictureTooLarge(Exception):
    """Even at the lowest acceptable quality the picture exceeds the limit."""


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
    "image/png": _Writer("PNG", ("RGBA", "RGB", "L", "LA"), ({"optimize": True},)),
    "image/webp": _Writer("WEBP", ("RGBA", "RGB"), tuple({"quality": q} for q in (90, 80, 65))),
}


def _on_paper(image: Image.Image) -> Image.Image:
    """JPEG has no transparency: show see-through parts as white paper instead of black."""
    see_through = image.convert("RGBA")
    paper = Image.new("RGB", see_through.size, "white")
    paper.paste(see_through, mask=see_through.getchannel("A"))
    return paper


def rewrite(data: bytes, mime_type: str, limit: int, *, readable=("JPEG", "PNG", "WEBP")) -> bytes:
    """Read whichever `readable` format the bytes really are and write it as `mime_type`."""
    writer = _WRITERS[mime_type]
    try:
        with Image.open(io.BytesIO(data), formats=readable) as opened:
            opened.load()
            image = ImageOps.exif_transpose(opened)
        if writer.format == "JPEG" and image.has_transparency_data:
            image = _on_paper(image)
        if image.mode not in writer.modes:
            image = image.convert(writer.modes[0])
        for options in writer.attempts:
            out = io.BytesIO()
            image.save(out, format=writer.format, **options)
            if out.tell() <= limit:
                return out.getvalue()
    except UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError:
        raise PictureUnreadable from None
    raise PictureTooLarge


def is_heic(data: bytes) -> bool:
    return data[4:8] == b"ftyp"


def rewrite_heic(data: bytes, mime_type: str, limit: int) -> bytes:
    """`rewrite` for HEIC, in a process that shares nothing with this one."""
    try:
        done = subprocess.run(
            [sys.executable, "-I", "-B", __file__, mime_type, str(limit)],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd="/",
            env={},
            timeout=HEIC_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise PictureUnreadable from None
    if done.returncode == _TOO_LARGE:
        raise PictureTooLarge
    if done.returncode != 0 or not done.stdout:
        raise PictureUnreadable
    return done.stdout


def _main(mime_type: str, limit: int) -> int:
    for kind, most in (
        (resource.RLIMIT_AS, HEIC_MEMORY_BYTES),
        (resource.RLIMIT_CPU, HEIC_SECONDS),
        (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_CORE, 0),
    ):
        resource.setrlimit(kind, (most, most))
    from pillow_heif import register_heif_opener

    register_heif_opener(thumbnails=False, depth_images=False, aux_images=False, decode_threads=2)
    try:
        picture = rewrite(sys.stdin.buffer.read(), mime_type, limit, readable=("HEIF",))
    except PictureTooLarge:
        return _TOO_LARGE
    except PictureUnreadable, MemoryError:
        return 1
    sys.stdout.buffer.write(picture)
    return 0


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1], int(sys.argv[2])))
