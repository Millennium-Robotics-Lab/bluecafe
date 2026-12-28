"""Read-only prepared pack audit, including the Pack.cs v1 fingerprint."""

import hashlib
import io
import json
import math
import struct
import zlib
from pathlib import Path

from PIL import Image

from . import animation_schema
from .audit import stencil
from .sources import ROOT, sha

LEGACY = "Assets/BlueCafe/Content/"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def safe_root(path):
    root = Path(path).absolute()
    for p in (root, *root.parents):
        require(not p.is_symlink(), f"Symlink in pack path: {p}")
    return root.resolve()


def relative(value):
    require(isinstance(value, str), "Expected a string path")
    name = value.removeprefix(LEGACY)
    require(
        name.strip()
        and not any(c in name for c in ("\\", ":", "\0"))
        and not any(p in ("", ".", "..") for p in name.split("/")),
        f"Unsafe path: {value}",
    )
    return name


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate JSON member")
    return result


def strict(data, *, bom=False):
    def number(value):
        n = float(value)
        require(math.isfinite(n), "Nonfinite JSON value")
        return n

    def depth(obj, level=0):
        require(level <= 64, "JSON nesting exceeds 64 levels")
        if isinstance(obj, dict):
            for v in obj.values():
                depth(v, level + 1)
        elif isinstance(obj, list):
            for v in obj:
                if isinstance(v, (dict, list)):
                    depth(v, level + 1)

    result = json.loads(
        data.decode("utf-8-sig" if bom else "utf-8"),
        object_pairs_hook=unique,
        parse_constant=number,
        parse_float=number,
    )
    require(isinstance(result, dict), "Expected JSON object")
    depth(result)
    return result


def read_catalog(root):
    path = safe_root(root) / "catalog.json"
    require(not path.is_symlink(), "Symlinked catalog")
    return strict(path.read_bytes(), bom=True)


def hashes(root):
    files = {}
    for path in root.rglob("*"):
        require(not path.is_symlink(), f"Symlink in pack: {path}")
        if not path.is_dir():
            require(path.is_file(), f"Not a regular file: {path}")
            files[path.relative_to(root).as_posix()] = sha(path.read_bytes())
    return files


def check_manifest(root, catalog, files):
    if "syncManifest" in catalog:
        name = relative(catalog["syncManifest"])
        require(name in files, "Missing sync manifest")
        expected = strict((root / name).read_bytes())["files"]
        require(expected and "catalog.json" in expected, "Empty sync manifest")
        for path, digest in expected.items():
            require(files.get(path) == digest, f"SHA-256 mismatch: {path}")
        require({name, *expected} == files.keys(), "Pack file set changed")


def finite(v):
    return type(v) in (int, float) and abs(v) <= 3.4028234663852886e38


def vector(obj, key, count):
    v = obj.get(key)
    require(isinstance(v, list) and len(v) == count and all(map(finite, v)), f"Invalid {key}")
    return v


def array(obj, key, optional=False):
    value = obj.get(key)
    if optional and value is None:
        return []
    require(isinstance(value, list), "Invalid array " + key)
    return value


def resources(catalog):
    require(type(catalog.get("version")) is int and catalog["version"] == 1, "Expected version 1")
    require(finite(catalog.get("gridUnit")) and catalog["gridUnit"] > 0, "Invalid gridUnit")
    seen, meshes, textures, thumbnails = set(), set(), set(), set()
    for item in array(catalog, "items"):
        require(isinstance(item, dict), "Invalid item")
        for field in ("id", "name", "placement"):
            require(isinstance(item.get(field), str) and item[field].strip(), f"Invalid {field}")
        key = item["id"]
        require(key not in seen, "Duplicate ID " + key)
        seen.add(key)
        require(type(item.get("available")) is bool, "Expected availability boolean")
        require(
            item["placement"] in ("floor", "wall", "background", "wallpaper", "flooring"),
            "Invalid placement " + key,
        )
        for field in ("width", "depth", "height"):
            require(finite(item.get(field)) and item[field] > 0, f"Invalid {field} for {key}")
        if item.get("bounds") is not None:
            lo, hi = [vector(item["bounds"], k, 3) for k in ("min", "max")]
            require(all(a <= b for a, b in zip(lo, hi)), "Inverted bounds " + key)
        if item.get("modelPath") not in ("", None):
            relative(item["modelPath"])
        if item.get("thumbnailPath") not in ("", None):
            thumbnails.add(relative(item["thumbnailPath"]))
        parts = array(item, "parts", optional=True)
        require(parts or not item["available"], "Available without geometry " + key)
        for part in parts:
            require(isinstance(part, dict), "Invalid part")
            if part.get("modelPath") not in ("", None):
                relative(part["modelPath"])
            if item["available"] or part.get("meshJsonPath") not in ("", None):
                meshes.add(relative(part.get("meshJsonPath")))
            vector(part, "position", 3)
            q = vector(part, "rotation", 4)
            require(abs(sum(x * x for x in q) - 1) <= 0.0001, "Invalid quaternion " + key)
            require(all(vector(part, "scale", 3)), "Zero scale " + key)
            for mat in array(part, "materials"):
                require(isinstance(mat, dict), "Invalid material")
                vector(mat, "color", 4)
                for field in ("textureScale", "textureOffset"):
                    if mat.get(field) is not None:
                        vector(mat, field, 2)
                for field in ("cutoff", "cull"):
                    require(finite(mat.get(field, 0)), "Invalid " + field)
                if mat.get("texturePath") not in ("", None):
                    textures.add(relative(mat["texturePath"]))
    return meshes, textures, thumbnails


def mesh(data):
    obj = strict(data)
    vertices = array(obj, "vertices")
    count = len(vertices) // 3
    require(
        count > 0 and len(vertices) == 3 * count and all(map(finite, vertices)), "Invalid vertices"
    )
    for key, width in (("normals", 3), ("uv", 2)):
        values = array(obj, key, optional=True)
        require(len(values) in (0, width * count) and all(map(finite, values)), f"Invalid {key}")
    subs = array(obj, "submeshes")
    require(subs, "Missing submeshes")
    triangles = 0
    for sub in subs:
        require(isinstance(sub, dict), "Invalid submesh")
        indices = array(sub, "triangles")
        require(
            len(indices) % 3 == 0 and all(type(i) is int and 0 <= i < count for i in indices),
            "Invalid triangle indices",
        )
        triangles += len(indices) // 3
    return count, triangles


def png(data):
    require(data.startswith(b"\x89PNG\r\n\x1a\n"), "Expected PNG")
    pos, compressed, palette = 8, bytearray(), False
    while True:
        require(pos + 12 <= len(data), "Truncated PNG")
        length, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + 8 + length
        require(
            end + 4 <= len(data)
            and zlib.crc32(data[pos + 4 : end]) == struct.unpack_from(">I", data, end)[0],
            "PNG chunk CRC failed",
        )
        require(
            kind[0] & 32 or kind in (b"IHDR", b"PLTE", b"IDAT", b"IEND"),
            "Unknown critical PNG chunk",
        )
        require((pos == 8) == (kind == b"IHDR"), "Invalid PNG header order")
        if kind == b"IHDR":
            require(length == 13, "Invalid PNG header")
            w, h, bits, color, method, filtering, interlace = struct.unpack_from(
                ">IIBBBBB", data, pos + 8
            )
            require(0 < w <= 16384 and 0 < h <= 16384 and w * h <= 67108864, "PNG dimensions")
            require(not method and not filtering and interlace <= 1, "Invalid PNG encoding")
            legal = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}
            require(bits in legal.get(color, ()), "Invalid PNG bit depth")
        if kind == b"PLTE":
            require(not compressed and 0 < length <= 768 and length % 3 == 0, "Invalid palette")
            palette = True
        if kind == b"IDAT":
            compressed.extend(data[pos + 8 : end])
        pos = end + 4
        if kind == b"IEND":
            require(not length and pos == len(data), "Trailing PNG data")
            break
    require(color != 3 or palette, "Missing PNG palette")
    with Image.open(io.BytesIO(data)) as im:
        im.load()
    # Pillow may accept extra/truncated deflate data, which PngValidation rejects.
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
    passes = (
        [(0, 0, 1, 1)]
        if not interlace
        else [
            (0, 0, 8, 8),
            (4, 0, 8, 8),
            (0, 4, 4, 8),
            (2, 0, 4, 4),
            (0, 2, 2, 4),
            (1, 0, 2, 2),
            (0, 1, 1, 2),
        ]
    )
    size = 0
    for x, y, dx, dy in passes:
        width, height = (w - x + dx - 1) // dx, (h - y + dy - 1) // dy
        if width > 0 and height > 0:
            size += height * (1 + (width * bits * channels + 7) // 8)
    stream = zlib.decompressobj()
    require(
        len(stream.decompress(compressed, size + 1)) == size
        and stream.eof
        and not stream.unused_data,
        "Invalid PNG pixel data",
    )


def legacy_stencils(catalog):
    """Use original local audit evidence only when prefab, source bundle and material agree."""
    found = set()
    items = {item["id"]: item for item in catalog["items"]}
    references = {s.get("evidence") for s in catalog.get("supplements", []) if isinstance(s, dict)}
    for path in (ROOT / "evidence").glob("*/native-sources.json"):
        if str(path.with_name("downloads.json").relative_to(ROOT)) not in references:
            continue
        data = json.loads(path.read_bytes())
        flagged = {(m["name"], m["bundle"]) for m in data["materials"] if stencil(m["floats"])}
        for root in data["roots"]:
            item = items.get(root["id"])
            if not item or item.get("sourcePrefab") != root["container"]:
                continue
            bundles = item.get("sourceBundles", [])
            if root["bundle"] in bundles and any(
                (m.get("name"), b) in flagged
                for p in item["parts"]
                for m in p["materials"]
                for b in bundles
            ):
                found.add(item["id"])
    return found


def verify_animations(root, catalog, files, finger):
    counts, textures = {}, set()
    for item in catalog["items"]:
        key = item["id"]
        default = f"Animations/{key}.anim.json"
        if "animationPath" not in item and default not in files:
            continue
        name = relative(item.get("animationPath", default))
        require(name in files, "Missing animation " + name)
        require(
            (root / name).stat().st_size <= animation_schema.MAX_BYTES, "Animation exceeds 8 MiB"
        )
        try:
            data = strict((root / name).read_bytes(), bom=True)
            animation_schema.validate(data, item)
            status = data["status"]
            counts[status] = counts.get(status, 0) + 1
            digests = [files[name]]
            for path in dict.fromkeys(t["texturePath"] for t in data.get("screenTracks", [])):
                texture = relative(path)
                require(texture in files, "Missing animation texture " + texture)
                if texture not in textures:
                    png((root / texture).read_bytes())
                    textures.add(texture)
                if status in ("available", "partial"):
                    digests.append(files[texture])
            finger.update((f"\nanimation:{key}\n" + "".join(digests)).encode())
        except (ValueError, OSError) as exc:
            raise ValueError(f"{name}: {exc}") from exc
    return counts, len(textures)


def verify(root):
    root = safe_root(root)
    files = hashes(root)
    catalog = read_catalog(root)
    check_manifest(root, catalog, files)
    meshes, textures, thumbnails = resources(catalog)
    finger = hashlib.sha256(b"BlueCafe.PreparedPack.v1\n" + (root / "catalog.json").read_bytes())
    vertices = triangles = 0
    require(not meshes & (textures | thumbnails), "Conflicting resource formats")
    models = {
        relative(part["modelPath"])
        for item in catalog["items"]
        for part in (item, *(item.get("parts") or []))
        if part.get("modelPath")
    }
    static = meshes | textures | thumbnails
    for name in sorted(static | models, key=lambda n: n.encode("utf-16be")):
        finger.update(f"\n{name}\n".encode())
        finger.update(files.get(name, "missing").encode())
        if name not in static:
            continue
        require(name in files, "Missing file " + name)
        data = (root / name).read_bytes()
        try:
            if name in meshes:
                v, t = mesh(data)
                vertices += v
                triangles += t
            else:
                png(data)
        except Exception as exc:
            raise ValueError(f"{name}: {exc}") from exc
    statuses, atlas_count = verify_animations(root, catalog, files, finger)
    stencil, animation, audited = set(), set(), set()
    for name in files:
        if (
            name.endswith("/ConversionReport/native-audit.json")
            or name == "ConversionReport/native-audit.json"
        ):
            records = strict((root / name).read_bytes())["items"]
            audited.update(records)
            stencil.update(k for k, v in records.items() if v["stencilReview"])
        if (
            name.endswith("/ConversionReport/animation-audit.json")
            or name == "ConversionReport/animation-audit.json"
        ):
            records = strict((root / name).read_bytes())["items"]
            animation.update(k for k, v in records.items() if v["animationReview"])
    legacy = legacy_stencils(catalog) - audited
    return dict(
        status="passed",
        catalogCount=len(catalog["items"]),
        fingerprint=finger.hexdigest(),
        catalogSha256=files["catalog.json"],
        filesHashed=len(files),
        manifestVerified="syncManifest" in catalog,
        available=sum(item["available"] for item in catalog["items"]),
        unavailable=[i["id"] for i in catalog["items"] if not i["available"]],
        missingBuiltins=[i["id"] for i in catalog["items"]
                         if not i["available"] and i.get("availability") == "missing-unity-builtin"],
        meshes=len(meshes),
        textures=len(textures),
        thumbnails=len(thumbnails),
        vertices=vertices,
        triangles=triangles,
        stencilReview=sorted(stencil | legacy),
        legacyStencilReview=sorted(legacy),
        animationReview=sorted(animation),
        animationStatuses=statuses,
        animationTextures=atlas_count,
        nativeAudited=len(audited),
    )
