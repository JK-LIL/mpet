#!/usr/bin/env python3
"""Export Mera's native Android textures and C++17 model data."""

import argparse
import base64
import json
import math
from pathlib import Path
import re
import runpy
import subprocess
from tempfile import NamedTemporaryFile


TOOLS = Path(__file__).resolve().parent
ASSETS = TOOLS.parent / "lab/assets"
ASSET_PREFIX = "mera/native/"
PARTS = (
    ("shadow", "Shadow"), ("tail", "Tail"), ("haunches", "Haunches"),
    ("ears", "Ears"), ("body", "Body"), ("chest-ruff", "ChestRuff"),
    ("limbs", "Limbs"), ("face", "Face"), ("face-pout", "FacePout"),
    ("eyes-open", "EyesOpen"), ("eyes-pout", "EyesPout"), ("eyes-closed", "EyesClosed"),
    ("ahoge", "Ahoge"), ("hair-wings", "HairWings"), ("hair-locks", "HairLocks"),
)
EXPRESSION_IDS = {"face", "face-pout", "eyes-open", "eyes-pout", "eyes-closed"}
CODEC = runpy.run_path(str(TOOLS / "export-atlas-webp.py"))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def world_rect(raw):
    values = [raw[key] for key in "xywh"] if isinstance(raw, dict) else raw
    if len(values) != 4 or not all(map(math.isfinite, values)) or min(values[2:]) <= 0:
        raise ValueError(f"Invalid world bounds: {raw}")
    return values


def pixel_rect(rect, width, height):
    x, y, w, h = rect
    if (not all(type(value) is int for value in rect) or min(x, y) < 0 or
            min(w, h) <= 0 or x + w > width or y + h > height):
        raise ValueError(f"Invalid pixel rectangle: {rect} in {width}×{height}")
    return rect


def texture(name, width, height, atlas, source):
    if not re.fullmatch(r"[a-z0-9-]+\.png", name) or not all(
        type(value) is int and 0 < value <= 2048 for value in (width, height)
    ):
        raise ValueError(f"Invalid texture: {name} {width}×{height}")
    return (Path(name).with_suffix(".webp").name, width, height, atlas, source)


def load_model():
    part_manifest = read_json(ASSETS / "parts/parts.json")
    static = read_json(ASSETS / "gpu/manifest.json")
    atlas = read_json(ASSETS / "expression/atlas.json")
    masks = read_json(ASSETS / "parts/hit.json")
    part_ids = [part_id for part_id, _ in PARTS]
    if [part["id"] for part in part_manifest["parts"]] != part_ids or set(masks) != set(part_ids):
        raise ValueError("Source part IDs or layer order changed")
    if static["version"] != 1 or set(static["parts"]) != set(part_ids) - EXPRESSION_IDS:
        raise ValueError("Unexpected static texture manifest")
    if atlas["version"] != 1 or len(atlas["pages"]) != 4:
        raise ValueError("Expected four version 1 expression atlas pages")

    textures = []
    layers = []
    bounds = [world_rect(masks[part_id]["bounds"]) for part_id in part_ids]
    for part_id, source_bounds in zip(part_ids, bounds):
        if part_id in EXPRESSION_IDS:
            layers.append((-1, source_bounds, [0, 0, 0, 0]))
            continue
        entry = static["parts"][part_id]
        name, width, height = (entry[key] for key in ("file", "width", "height"))
        layers.append((len(textures), world_rect(entry["bounds"]), [0, 0, width, height]))
        textures.append(texture(name, width, height, False, ASSETS / "gpu" / name))

    page_offset = len(textures)
    for page in atlas["pages"]:
        name, width, height = (page[key] for key in ("file", "width", "height"))
        textures.append(texture(name, width, height, True, ASSETS / "expression" / name))

    axes = [atlas["axes"][key] for key in ("face", "closure", "drop")]
    for axis in axes:
        if len(axis) < 2 or axis[0] != 0 or axis[-1] != 1 or not all(a < b for a, b in zip(axis, axis[1:])):
            raise ValueError(f"Invalid expression axis: {axis}")

    tracks = []
    for key, count in (("face", len(axes[0])), ("eyes", math.prod(map(len, axes)))):
        entries = atlas["tracks"][key]["frames"]
        if len(entries) != count:
            raise ValueError(f"Expected {count} {key} frames, found {len(entries)}")
        frames = []
        for entry in entries:
            page = entry["page"]
            if type(page) is not int or not 0 <= page < len(atlas["pages"]):
                raise ValueError(f"Invalid atlas page index: {page}")
            index = page_offset + page
            _, width, height, _, _ = textures[index]
            frames.append((index, world_rect(entry["bounds"]), pixel_rect(entry["rect"], width, height)))
        tracks.append(frames)

    blush = json.loads(subprocess.check_output(["node", str(TOOLS / "export-native-paw-blush.cjs")]))
    width, height = blush["width"], blush["height"]
    blush_frames = [
        (len(textures), world_rect(blush[key]["bounds"]), pixel_rect(blush[key]["rect"], width, height))
        for key in ("hot", "warm")
    ]
    png_bytes = base64.b64decode(blush["png"], validate=True)
    textures.append(texture("paw-blush.png", width, height, True, png_bytes))
    if len({entry[0] for entry in textures}) != len(textures):
        raise ValueError("Native texture filenames must be unique")
    mask_rows = build_mask_rows([masks[part_id]["hit"] for part_id in part_ids])
    return textures, layers, bounds, tracks, axes, blush_frames, mask_rows


def build_mask_rows(masks):
    # Keep JS's row format: run count, then [start, length, alpha] triplets.
    # Row offsets give constant-time access to the queried row.
    dimensions = []
    rows = []
    packed = bytearray()
    for mask in masks:
        w, h, encoded = (mask[key] for key in ("w", "h", "data"))
        if not all(type(value) is int and 1 <= value <= 220 for value in (w, h)):
            raise ValueError(f"Invalid hit mask dimensions: {w}×{h}")
        dimensions.append((w, h, len(rows)))
        data = base64.b64decode(encoded, validate=True)
        pos = 0
        for _ in range(h):
            if pos >= len(data):
                raise ValueError("Truncated hit mask")
            count = data[pos]
            end = pos + 1 + 3 * count
            if end > len(data):
                raise ValueError("Truncated hit mask run")
            last_end = 0
            for i in range(pos + 1, end, 3):
                x, n, alpha = data[i:i + 3]
                if x < last_end or n == 0 or x + n > w or alpha not in (25, 32):
                    raise ValueError("Invalid hit mask run")
                last_end = x + n
            rows.append(len(packed))
            packed.extend(data[pos:end])
            pos = end
        if pos != len(data):
            raise ValueError("Trailing data in hit mask")
    return dimensions, rows, packed


def cpp_float(value):
    if int(value) == value:
        return f"{int(value)}.0f"
    return f"{value!r}f"


def cpp_rect(rect):
    return "{" + ", ".join(map(cpp_float, rect)) + "}"


def cpp_frame(frame):
    index, bounds, rect = frame
    return f"{{{index}, {cpp_rect(bounds)}, {cpp_rect(rect)}}}"


def cpp_array(declaration, entries, columns=1):
    entries = list(entries)
    lines = (", ".join(entries[start:start + columns]) for start in range(0, len(entries), columns))
    return declaration + " = {\n" + "".join(f"    {line},\n" for line in lines) + "};\n\n"


def cpp_model(textures, layers, bounds, tracks, axes, blush, mask_rows):
    parts = ", ".join(name for _, name in PARTS)
    out = [f'''// Generated by tools/export-native-mera.py. Do not edit.
#pragma once

#include <cstdint>

namespace mera::model {{

struct Rect {{ float x, y, w, h; }};
enum Part : int {{
    {parts}, PartCount
}};
struct Texture {{ const char* path; int width, height; bool atlas; }};
struct Frame {{ int texture; Rect bounds; Rect rect; }};

''']
    out.append(cpp_array("inline constexpr Rect bounds[PartCount]", map(cpp_rect, bounds)))
    out.append(cpp_array("inline constexpr Texture textures[]", (
        f'{{"{ASSET_PREFIX}{name}", {width}, {height}, {str(atlas).lower()}}}'
        for name, width, height, atlas, _ in textures
    )))
    out.append(cpp_array("inline constexpr Frame layers[PartCount]", map(cpp_frame, layers)))
    for name, frames in zip(("faceFrames[]", "eyeFrames[]", "blushFrames[2]"), (*tracks, blush)):
        out.append(cpp_array(f"inline constexpr Frame {name}", map(cpp_frame, frames)))
    for name, values in zip(("faceAxis", "closureAxis", "dropAxis"), axes):
        out.append(cpp_array(f"inline constexpr float {name}[]", map(cpp_float, values), columns=8))

    dimensions, rows, packed = mask_rows
    out.append("namespace detail {\n\nstruct HitMask { int width, height, firstRow; };\n\n")
    out.append(cpp_array("inline constexpr HitMask masks[PartCount]", (
        f"{{{w}, {h}, {first}}}" for w, h, first in dimensions
    )))
    out.append(cpp_array("inline constexpr std::uint32_t hitRows[]", map(str, rows), columns=16))
    out.append(cpp_array("inline constexpr std::uint8_t hitRuns[]", map(str, packed), columns=24))
    out.append('''} // namespace detail

// Sample an undeformed point in world coordinates, as in the JS alpha mask.
// JS point hits use >24. Solid-ink sampling uses >=32.
inline bool hit(int part, float x, float y, int threshold = 25) {
    if (part < 0 || part >= PartCount) return false;
    const auto& b = bounds[part];
    const auto& mask = detail::masks[part];
    const float fx = ((x - b.x) / b.w) * (mask.width - 1);
    const float fy = ((y - b.y) / b.h) * (mask.height - 1);
    if (!(fx >= 0 && fx <= mask.width - 1 && fy >= 0 && fy <= mask.height - 1)) return false;
    const int col = static_cast<int>(static_cast<double>(fx) + 0.5);
    const int row = static_cast<int>(static_cast<double>(fy) + 0.5);
    const auto* run = detail::hitRuns + detail::hitRows[mask.firstRow + row];
    const int count = *run++;
    for (int i = 0; i < count; ++i, run += 3) {
        if (col < run[0]) break;
        if (col < run[0] + run[1]) return run[2] >= threshold;
    }
    return threshold <= 0;
}

} // namespace mera::model
''')
    return "".join(out).encode("utf-8")


def atomic_write(destination, data):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as temp:
        temp_path = Path(temp.name)
        try:
            temp.write(data)
            temp.close()
            temp_path.chmod(0o644)
            temp_path.replace(destination)
        finally:
            temp_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("main_dir", type=Path, help="Android app's src/main directory")
    args = parser.parse_args()
    model = load_model()
    textures = model[0]
    header = cpp_model(*model)
    png, webp = CODEC["load_codecs"]()
    version = webp.WebPGetEncoderVersion()
    print(f"libwebp {version >> 16}.{(version >> 8) & 255}.{version & 255}", flush=True)
    outputs = {}
    for name, width, height, _, source in textures:
        try:
            pixels = CODEC["read_png"](png, source, width, height)
            outputs[name] = CODEC["encode_and_verify"](webp, pixels, width, height)
        except RuntimeError as error:
            raise RuntimeError(f"{name}: {error}") from error
        print(f"{name}: {width}×{height}, {len(outputs[name]):,} bytes (verified RGBA)", flush=True)

    asset_dir = args.main_dir / "assets" / ASSET_PREFIX
    header_path = args.main_dir / "cpp/mera/model_generated.hpp"
    for name, data in outputs.items():
        atomic_write(asset_dir / name, data)
    atomic_write(header_path, header)
    print(f"{len(outputs)} textures, {sum(map(len, outputs.values())):,} bytes: {asset_dir}")
    print(f"{len(header):,} bytes: {header_path}")


if __name__ == "__main__":
    main()
