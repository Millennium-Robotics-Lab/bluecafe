"""Resolve region-specific prefab locations and verify raw bundles before import."""

import json
import re
import zipfile
import zlib
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .sources import CACHE, ROOT, Remote, dump, request, sha, valid_global, write


def closure(catalog, roots):
    seen, names = set(), set()
    pending = list(roots)
    while pending:
        location = pending.pop()
        key = (location.primary_key, location.internal_id, location.dependency_key)
        if key in seen:
            continue
        seen.add(key)
        if location.internal_id.endswith(".bundle"):
            names.add(Path(location.internal_id).name)
        pending.extend(getattr(location, "dependencies", None) or ())
        if location.dependency_key is not None:
            deps = catalog.locate(location.dependency_key)
            if not deps:
                raise ValueError(f"Unresolved Addressables key {location.dependency_key}")
            pending.extend(deps)
    return sorted(names)


def prefab_index(source):
    from addressables_closure import parse_ccdb
    from addressablestools import parse_binary

    data = (ROOT / source["addressables"]["path"]).read_bytes()
    catalog = parse_ccdb(data) if source["region"] == "global" else parse_binary(data)
    return {
        key[5:].lower(): closure(catalog, roots)
        for key, locations in catalog.resources.items()
        if isinstance(key, str) and key.lower().startswith("cafe/")
        if (roots := [loc for loc in locations if loc.internal_id.lower().endswith(".prefab")])
    }


def groups(resources, names):
    result = defaultdict(list)
    for name in sorted(names):
        pack, bundle = resources[name]
        result[pack["PackName"]].append(bundle)
    return result


def prefetch(remote, infos, prefix=None):
    ranges = []
    for info in sorted(infos, key=lambda i: i.header_offset):
        start = info.header_offset
        size = min(info.compress_size, prefix) if prefix else info.compress_size
        end = min(remote.size, start + size + len(info.filename.encode()) + 256)
        gap = 4096 if prefix else 1024
        if ranges and start <= ranges[-1][1] + gap and end - ranges[-1][0] <= 8 * 1024 * 1024:
            ranges[-1][1] = max(end, ranges[-1][1])
        else:
            ranges.append([start, end])
    for start, end in ranges:
        remote.range(start, end)


class Bundles:
    def __init__(self, source, resources):
        self.source = source
        self.resources = resources
        self.region = source["region"]
        self.base = source["sourceCatalog"].rsplit("/", 1)[0] + "/"
        self.folder = CACHE / self.region / "bundles"
        self.records = {}
        self.archives = {}

    def path(self, name):
        if not re.fullmatch(r"[\w.+-]+\.bundle", name):
            raise ValueError(f"Unsafe bundle name {name}")
        return self.folder / name

    def store(self, name, data, **details):
        path = self.path(name)
        record = dict(
            name=name,
            bytes=len(data),
            sha256=sha(data),
            region=self.region,
            release=self.source["release"],
            patchVersion=self.source["patchVersion"],
            path=str(path.relative_to(ROOT)),
            manifestSha256=self.source["manifest"]["sha256"],
            **details,
        )
        old = path.read_bytes() if path.is_file() else None
        if old != data:
            if old is not None:
                archive = self.folder / "previous" / sha(old) / name
                write(archive, old)
                if path.with_suffix(".json").is_file():
                    write(archive.with_suffix(".json"), path.with_suffix(".json").read_bytes())
            write(path, data)
        dump(path.with_suffix(".json"), record)
        self.records[name] = record

    def receipt(self, name):
        try:
            record = json.loads(self.path(name).with_suffix(".json").read_bytes())
        except (FileNotFoundError, ValueError):
            return {}
        if isinstance(record, dict) and record.get("name") == name:
            return record
        return {}

    def cached(self, name):
        path = self.path(name)
        record = self.receipt(name)
        if path.is_file() and record:
            data = path.read_bytes()
            if sha(data) == record.get("sha256"):
                return data
        return b""

    def get_global(self, name):
        entry = self.resources[name]
        url = self.base + entry["resource_path"]
        data = self.cached(name)
        if not valid_global(data, entry):
            data = request(url).content
            if not valid_global(data, entry):
                raise ValueError("CDN MD5 or size mismatch: " + name)
        self.store(name, data, url=url, md5=entry["resource_hash"])

    def archive(self, pack):
        name = pack["PackName"]
        if name not in self.archives:
            remote = Remote(self.base + name, pack["PackSize"])
            archive = zipfile.ZipFile(remote)
            entries = {Path(i.filename).name: i for i in archive.infolist()}
            self.archives[name] = remote, archive, entries
        return self.archives[name]

    def get_jp(self, wanted):
        pack = self.resources[wanted[0]["Name"]][0]
        remote, archive, entries = self.archive(pack)
        todo = []
        for b in wanted:
            name = b["Name"]
            info = entries[name]
            if info.file_size != b["Size"]:
                raise ValueError("ZIP/packing size mismatch: " + name)
            data = self.cached(name)
            if len(data) != b["Size"] or zlib.crc32(data) != info.CRC:
                todo.append(info)
        prefetch(remote, todo)
        for b in wanted:
            name = b["Name"]
            info = entries[name]
            data = archive.read(info) if info in todo else self.path(name).read_bytes()
            if len(data) != b["Size"] or zlib.crc32(data) != info.CRC:
                raise ValueError("ZIP CRC or size mismatch: " + name)
            self.store(
                name,
                data,
                url=remote.url,
                member=info.filename,
                zipCrc32=info.CRC,
                unityBundleCrc=b["Crc"],
                unityHash=b.get("Hash"),
                milestone=self.source["milestone"],
                offset=info.header_offset,
                compressedBytes=info.compress_size,
            )
        remote.blocks.clear()

    def fetch(self, names):
        todo = set(names) - self.records.keys()
        for name in tuple(todo):
            record = self.receipt(name)
            if record.get("manifestSha256") != self.source["manifest"]["sha256"]:
                continue
            data = self.cached(name)
            if self.region == "jp":
                valid = len(data) == self.resources[name][1]["Size"] and zlib.crc32(
                    data
                ) == record.get("zipCrc32")
            else:
                valid = valid_global(data, self.resources[name])
            if valid:
                self.records[name] = record
                todo.remove(name)
        with ThreadPoolExecutor(max_workers=6) as pool:
            if self.region == "jp":
                list(pool.map(self.get_jp, groups(self.resources, todo).values()))
            else:
                list(pool.map(self.get_global, sorted(todo)))
        return [self.path(name) for name in sorted(names)]

    def index(self):
        index = prefab_index(self.source)
        if not index:
            raise ValueError("Empty prefab index")
        return {
            key: names
            for key, names in index.items()
            if names and self.resources.keys() >= set(names)
        }

    def probe_group(self, wanted):
        pack = self.resources[wanted[0]["Name"]][0]
        remote, archive, entries = self.archive(pack)
        infos = [entries[b["Name"]] for b in wanted]
        prefetch(remote, infos, 4096)
        results = {}
        for info in infos:
            with archive.open(info) as stream:
                results[Path(info.filename).name] = header_cabs(stream)
        remote.blocks.clear()
        return results

    def resolve(self, roots, icons, unresolved=None):
        """Follow all serialized file references. Bundle name ranking only orders ZIP header reads."""
        import UnityPy

        index_path = CACHE / self.region / "cabs" / (self.source["manifest"]["sha256"] + ".json")
        index = json.loads(index_path.read_bytes()) if index_path.exists() else {}
        edges, owners = {}, {}
        pending = set(roots)
        while pending:
            paths = self.fetch(pending)
            for path in paths:
                env = UnityPy.load(str(path))
                provided, references = set(), set()
                for asset in env.assets:
                    provided.add(asset.name.lower())
                    references.update(externals(asset))
                if not provided:
                    raise ValueError("Empty serialized bundle: " + path.name)
                index[path.name] = sorted(provided)
                edges[path.name] = references
                for cab in provided:
                    owners[cab] = path.name
            missing = set().union(*edges.values()) - owners.keys()
            if not missing:
                break
            if self.region == "jp":
                self.find_cabs(missing, icons, index, index_path)
            by_cab = {cab: name for name, cabs in index.items() for cab in cabs}
            unknown = missing - by_cab.keys()
            if unknown and unresolved is None:
                raise ValueError(f"Unresolved {self.region} CABs: {sorted(unknown)}")
            # The static exporter still has to resolve every mesh, material and main
            # texture. Let the animation pass diagnose absent optional references.
            if missing == unknown:
                break
            pending = {by_cab[cab] for cab in missing - unknown} - edges.keys()
            if not pending:
                raise ValueError("CAB index disagrees with serialized files")
        if unresolved is not None:
            unresolved.update(
                {
                    name: sorted(refs - owners.keys())
                    for name, refs in edges.items()
                    if refs - owners.keys()
                }
            )
        return {
            name: sorted({owners[cab] for cab in refs if cab in owners})
            for name, refs in edges.items()
        }

    def find_cabs(self, missing, icons, index, path):
        need = missing - {cab for cabs in index.values() for cab in cabs}
        if not need:
            return
        ranked = defaultdict(list)
        for name in self.resources.keys() - index.keys():
            ranked[priority(name, icons)].append(name)
        with ThreadPoolExecutor(max_workers=6) as pool:
            for rank in sorted(ranked):
                candidates = sorted(ranked[rank], key=lambda n: self.resources[n][0]["PackName"])
                for start in range(0, len(candidates), 256):
                    batch = groups(self.resources, candidates[start : start + 256])
                    for result in pool.map(self.probe_group, batch.values()):
                        index.update(result)
                        for cabs in result.values():
                            need.difference_update(cabs)
                    dump(path, index)
                    if not need:
                        return


def priority(name, icons):
    # Prefer item or set tokens. No bundle family is excluded from the search.
    if any(token in name for token in icons[0]):
        return 0
    if (
        "unitybuiltin" in name
        or "-_mx-shaders-" in name
        or "packages-com.unity.render-pipelines" in name
    ):
        return 1
    if "-_mxcommon-" in name and "cafe-" in name:
        return 2
    if any(token in name for token in icons[1]):
        return 3
    if "prolog" in name or "common" in name:
        return 4
    return 5


def tokens(values):
    specific, themes = set(), set()
    for icon in values:
        parts = icon.lower().removeprefix("my_").split("_")
        themes.add("-" + parts[0] + "-")
        if len(parts) > 1:
            suffix = "_".join(parts[2:] if parts[1].isdigit() else parts[1:])
            if suffix:
                specific.add(f"-{parts[0]}-{suffix}-")
    return specific, themes


def externals(asset):
    refs = getattr(asset, "externals", None)
    if refs is None:
        refs = asset.m_Externals
    return {name for ref in refs if (name := Path(ref.path).name.lower()).startswith("cab-")}


def header_cabs(stream):
    """Read only the UnityFS block directory, never trust it as a verified bundle."""
    import struct

    import lz4.block

    header = stream.read(64)
    if not header.startswith(b"UnityFS\0"):
        raise ValueError("Unsupported Unity bundle")
    pos = header.index(b"\0", header.index(b"\0", 12) + 1) + 1
    _, compressed, size, flags = struct.unpack_from(">QIII", header, pos)
    if flags & 128 or size > 16 * 1024 * 1024:
        raise ValueError("Unsupported UnityFS directory format")
    start = (pos + 20 + 15) & ~15
    data = (header + stream.read(start + compressed - len(header)))[start : start + compressed]
    if flags & 63 in (2, 3):
        data = lz4.block.decompress(data, uncompressed_size=size)
    if len(data) != size:
        raise ValueError("Invalid UnityFS directory")
    return sorted({m.decode().lower() for m in re.findall(rb"CAB-[a-fA-F0-9]{32}(?=\0)", data)})
