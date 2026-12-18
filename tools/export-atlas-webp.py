#!/usr/bin/env python3
"""Encode the expression atlas pages as lossless WebP for Android builds.

Usage: python3 tools/export-atlas-webp.py OUTPUT_DIR
Requires the libpng and libwebp shared libraries. The reference encoder is
libwebp 1.3.2. Texture dimensions and frame placements come from atlas.json.
"""

import argparse
import ctypes as C
from ctypes.util import find_library
import json
from pathlib import Path
import re


ATLAS_DIR = Path(__file__).resolve().parent.parent / "lab/assets/expression"
PNG_IMAGE_VERSION = 1
PNG_FORMAT_RGBA = 3


class PngImage(C.Structure):
    # libpng 1.6 simplified read API, png_image from png.h.
    _fields_ = [
        ("opaque", C.c_void_p),
        ("version", C.c_uint32),
        ("width", C.c_uint32),
        ("height", C.c_uint32),
        ("format", C.c_uint32),
        ("flags", C.c_uint32),
        ("colormap_entries", C.c_uint32),
        ("warning_or_error", C.c_uint32),
        ("message", C.c_char * 64),
    ]


def library(name, signatures):
    path = find_library(name)
    if not path:
        raise RuntimeError(f"Shared library lib{name} was not found")
    lib = C.CDLL(path)
    for function, result, arguments in signatures:
        call = getattr(lib, function)
        call.restype = result
        call.argtypes = arguments
    return lib


def read_png(lib, source, width, height):
    image = PngImage(version=PNG_IMAGE_VERSION)
    data = source.read_bytes() if isinstance(source, Path) else source
    try:
        if not lib.png_image_begin_read_from_memory(C.byref(image), data, len(data)):
            raise RuntimeError(image.message.decode())
        if (image.width, image.height) != (width, height):
            raise RuntimeError("PNG dimensions differ from the manifest")
        image.format = PNG_FORMAT_RGBA
        pixels = C.create_string_buffer(width * height * 4)
        if not lib.png_image_finish_read(C.byref(image), None, pixels, 0, None):
            raise RuntimeError(image.message.decode())
        return pixels.raw
    finally:
        lib.png_image_free(C.byref(image))


def encode_and_verify(lib, pixels, width, height):
    output = C.c_void_p()
    size = lib.WebPEncodeLosslessRGBA(pixels, width, height, width * 4, C.byref(output))
    if not size:
        raise RuntimeError("Lossless WebP encoder failed")
    try:
        data = C.string_at(output, size)
    finally:
        lib.WebPFree(output)
    if data[12:16] != b"VP8L":
        raise RuntimeError("Missing lossless VP8L chunk")

    decoded_width, decoded_height = C.c_int(), C.c_int()
    output = lib.WebPDecodeRGBA(data, len(data), C.byref(decoded_width), C.byref(decoded_height))
    if not output:
        raise RuntimeError("WebP decoder failed")
    try:
        if (decoded_width.value, decoded_height.value) != (width, height):
            raise RuntimeError("WebP dimensions differ from the PNG")
        decoded = C.string_at(output, len(pixels))
    finally:
        lib.WebPFree(output)
    if pixels[3::4] != decoded[3::4]:
        raise RuntimeError("WebP changed the alpha channel")
    # The encoder may normalize hidden RGB at alpha=0. Those pixels are zero
    # after the renderer premultiplies them for filtering and blending.
    for offset in range(0, len(pixels), 4):
        if pixels[offset + 3] and pixels[offset:offset + 3] != decoded[offset:offset + 3]:
            raise RuntimeError(f"WebP changed visible RGB at pixel {offset // 4}")
    return data


def load_codecs():
    png = library("png16", [
        ("png_image_begin_read_from_memory", C.c_int, [C.POINTER(PngImage), C.c_void_p, C.c_size_t]),
        ("png_image_finish_read", C.c_int, [C.POINTER(PngImage), C.c_void_p, C.c_void_p, C.c_int32, C.c_void_p]),
        ("png_image_free", None, [C.POINTER(PngImage)]),
    ])
    webp = library("webp", [
        ("WebPGetEncoderVersion", C.c_int, []),
        ("WebPEncodeLosslessRGBA", C.c_size_t, [C.c_void_p, C.c_int, C.c_int, C.c_int, C.POINTER(C.c_void_p)]),
        ("WebPDecodeRGBA", C.c_void_p, [C.c_void_p, C.c_size_t, C.POINTER(C.c_int), C.POINTER(C.c_int)]),
        ("WebPFree", None, [C.c_void_p]),
    ])
    return png, webp


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_dir", type=Path, help="Destination for the generated atlas-N.webp files")
    args = parser.parse_args()
    png, webp = load_codecs()
    version = webp.WebPGetEncoderVersion()
    print(f"libwebp {version >> 16}.{(version >> 8) & 255}.{version & 255}")
    manifest = json.loads((ATLAS_DIR / "atlas.json").read_text(encoding="utf-8"))
    pages = manifest["pages"]
    if not pages or len({page["file"] for page in pages}) != len(pages):
        raise RuntimeError("Atlas must list distinct pages")

    outputs = {}
    for page in pages:
        name, width, height = page["file"], page["width"], page["height"]
        if not re.fullmatch(r"atlas-\d+\.png", name) or not (0 < width <= 2048 and 0 < height <= 2048):
            raise RuntimeError(f"Invalid atlas page {page!r}")
        try:
            pixels = read_png(png, ATLAS_DIR / name, width, height)
            data = encode_and_verify(webp, pixels, width, height)
        except RuntimeError as error:
            raise RuntimeError(f"{name}: {error}") from error
        output_name = Path(name).with_suffix(".webp").name
        outputs[output_name] = data
        print(f"{output_name}: {width}×{height}, {len(data):,} bytes (verified RGBA)")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    for name, data in outputs.items():
        (args.output_dir / name).write_bytes(data)
    print(f"{len(outputs)} WebP pages, {sum(map(len, outputs.values())):,} bytes total")


if __name__ == "__main__":
    main()
