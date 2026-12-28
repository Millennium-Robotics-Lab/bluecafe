"""Release discovery, immutable source snapshots and verified CDN reads."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import os
import re
import struct
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path

from curl_cffi import requests
from jp_assets import Slice

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache/sync-cache"
SCHALE = "https://schaledb.com/data/"
_thread = threading.local()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def dump(path, obj):
    write(path, json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())


def snapshot(folder, name, url, data):
    digest = sha(data)
    path = folder / digest / name
    if not path.exists() or sha(path.read_bytes()) != digest:
        write(path, data)
    return dict(url=url, bytes=len(data), sha256=digest, path=str(path.relative_to(ROOT)))


def check_range(response, start, end, size=None):
    value = {k.lower(): v for k, v in response.headers.items()}.get("content-range", "")
    match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", value.strip(), re.I)
    if match and response.status_code == 206:
        lo, hi, total = map(int, match.groups())
        if start < 0:
            start, end = total + start, total
        if (
            0 <= start == lo <= hi == end - 1 < total
            and len(response.content) == end - start
            and size in (None, total)
        ):
            return total
    raise ValueError(f"Invalid HTTP range {value!r} for {start}:{end}/{size}")


def request(url, *, span=None, **kwargs):
    if not url.startswith("https://"):
        raise ValueError("Expected HTTPS URL")
    if not hasattr(_thread, "session"):
        _thread.session = requests.Session(impersonate="chrome")
    if span:
        start, end, size = span
        value = str(start) if start < 0 else f"{start}-{end - 1}"
        kwargs["headers"] = {"Range": "bytes=" + value, "Accept-Encoding": "identity"}
    for attempt in range(4):
        try:
            response = _thread.session.request(
                "POST" if "json" in kwargs else "GET", url, timeout=90, **kwargs
            )
            response.raise_for_status()
            if span:
                check_range(response, *span)
            elif response.status_code != 200 or not response.content:
                raise ValueError(f"Incomplete response from {url}")
            return response
        except (requests.exceptions.RequestException, ValueError):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


class Remote(io.RawIOBase):
    """Seekable ZIP backed by exact half-open byte ranges."""

    def __init__(self, url, size):
        self.url, self.size, self.pos = url, size, 0
        self.blocks = []
        self.transferred = 0

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        if self.pos < 0:
            raise ValueError("Negative ZIP offset")
        return self.pos

    def read(self, n=-1):
        end = self.size if n < 0 else min(self.size, self.pos + n)
        data = self.range(self.pos, end) if self.pos < end else b""
        self.pos += len(data)
        return data

    def range(self, start, end):
        if not 0 <= start <= end <= self.size:
            raise ValueError("Invalid ZIP bounds")
        if start == end:
            return b""
        for lo, hi, data in reversed(self.blocks):
            if lo <= start and end <= hi:
                return data[start - lo : end - lo]
        data = request(self.url, span=(start, end, self.size)).content
        self.transferred += len(data)
        self.blocks.append((start, end, data))
        return data


def release(package):
    # A moved checkout can leave the existing editable install pointing to its old path.
    if importlib.util.find_spec("ba_downloader") is None:
        sys.path.append(str(ROOT / ".cache/upstream/downloader/src"))
    from ba_downloader.infrastructure.packages.apkpure import (
        ApkPureReleaseClient as Client,
    )

    response = request(
        Client.API_URL, headers=Client.HEADERS, params={"hl": "en-US", "package_name": package}
    )
    return Client.parse_releases(response.content, package)[-1]


def jp_bootstrap(client):
    import UnityPy
    from ba_downloader.infrastructure.packages.jp_server_info import JPServerInfoDecoder

    folder = CACHE / "jp" / client.version
    marker = folder / "bootstrap.json"
    if marker.exists():
        return json.loads(marker.read_bytes())
    url = client.download_url
    tail = (-22, None, None)
    size = check_range(request(url, span=tail), *tail)
    remote = Remote(url, size)
    archives = []
    for info in zipfile.ZipFile(remote).infolist():
        if info.filename not in ("com.YostarJP.BlueArchive.apk", "UnityDataAssetPack.apk"):
            continue
        if info.compress_type != zipfile.ZIP_STORED:
            raise ValueError("Nested APK is not stored")
        pos = info.header_offset
        name, extra = struct.unpack_from("<HH", remote.range(pos, pos + 30), 26)
        archives.append(zipfile.ZipFile(Slice(remote, pos + 30 + name + extra, info.file_size)))

    def read_member(name):
        for archive in archives:
            for member in archive.namelist():
                if member.endswith("/" + name):
                    return archive.read(member)
        raise ValueError("Missing APK member " + name)

    managers = read_member("globalgamemanagers")
    target = next(
        Path(obj.assets_file.externals[ptr["m_FileID"] - 1].path).name
        for obj in UnityPy.load(managers).objects
        if obj.type.name == "ResourceManager"
        for name, ptr in obj.read_typetree()["m_Container"]
        if name.lower() == "gamemainconfig"
    )
    config = read_member(target)
    script = next(
        data.m_Script
        for obj in UnityPy.load(config).objects
        if obj.type.name == "TextAsset"
        if (data := obj.read()).m_Name == "GameMainConfig"
    )
    server = JPServerInfoDecoder().decode_server_url(script.encode("utf8", "surrogateescape"))
    result = dict(
        serverUrl=server,
        package=url,
        packageBytes=size,
        transferred=remote.transferred + 22,
        managers=snapshot(folder, "globalgamemanagers", url, managers),
        config=snapshot(folder, target, url, config),
    )
    dump(marker, result)
    return result


def valid_global(data, entry):
    return len(data) == entry["resource_size"] and hashlib.md5(data).hexdigest() == entry[
        "resource_hash"
    ].lower().zfill(32)


def global_source():
    package = "com.nexon.bluearchive"
    version = release(package).version
    url = "https://api-patch.nexon.com/patch/v1.1/version-check"
    response = request(
        url,
        json=dict(
            market_game_id=package,
            market_code="playstore",
            curr_build_version=version,
            curr_build_number=version.split(".")[-1],
        ),
    )
    info = response.json()
    patch = info["patch"]
    manifest = patch["resource_path"]
    folder = CACHE / "global"
    payload = request(manifest).content
    resources = json.loads(payload)["resources"]
    entry = next(r for r in resources if r["resource_path"] == "Catalog/Android/catalog_Android.bytes")
    addr = manifest.rsplit("/", 1)[0] + "/" + entry["resource_path"]
    if not re.fullmatch(r"[a-fA-F0-9]{1,32}", entry["resource_hash"]):
        raise ValueError("Invalid Global catalog MD5")
    path = folder / "catalogs" / entry["resource_hash"] / "catalog_Android.bytes"
    data = path.read_bytes() if path.is_file() else b""
    if not valid_global(data, entry):
        data = request(addr).content
        if not valid_global(data, entry):
            raise ValueError("Global catalog MD5 or size mismatch")
        write(path, data)
    source = dict(
        region="global",
        release=info["latest_build_version"],
        patchVersion=patch["patch_version"],
        sourceCatalog=manifest,
        bootstrap=snapshot(folder, "release.json", url, response.content),
        manifest=snapshot(folder, "resource-data.json", manifest, payload),
        addressables=dict(
            url=addr,
            path=str(path.relative_to(ROOT)),
            bytes=len(data),
            sha256=sha(data),
            md5=entry["resource_hash"],
        ),
    )
    return source, {
        Path(r["resource_path"]).name: r for r in resources if r["resource_path"].endswith(".bundle")
    }


def jp_source():
    client = release("com.YostarJP.BlueArchive")
    bootstrap = jp_bootstrap(client)
    server_url = bootstrap["serverUrl"]
    server = request(server_url)
    roots = [
        g["AddressablesCatalogUrlRoot"]
        for c in server.json()["ConnectionGroups"]
        for g in c.get("OverrideConnectionGroups", [])
        if g.get("AddressablesCatalogUrlRoot")
    ]
    base = roots[-1].rstrip("/") + "/Android_PatchPack/"
    folder = CACHE / "jp"
    url = base + "BundlePackingInfo.json"
    payload = request(url).content
    packing = json.loads(payload)
    addr = base + "catalog_Android.bin"
    digest = request(base + "catalog_Android.hash").content.decode().strip().lower()
    if not re.fullmatch(r"[a-f0-9]{32}", digest):
        raise ValueError("Invalid JP catalog MD5")
    path = folder / "catalogs" / digest / "catalog_Android.bin"
    data = path.read_bytes() if path.exists() else b""
    if hashlib.md5(data).hexdigest() != digest:
        data = request(addr).content
        if hashlib.md5(data).hexdigest() != digest:
            raise ValueError("JP catalog MD5 mismatch")
        write(path, data)
    source = dict(
        region="jp",
        release=client.version,
        patchVersion=packing["PatchVersion"],
        milestone=packing["Milestone"],
        sourceCatalog=url,
        bootstrap=bootstrap,
        server=snapshot(folder, "server-info.json", server_url, server.content),
        manifest=snapshot(folder, "BundlePackingInfo.json", url, payload),
        addressables=dict(
            url=addr, path=str(path.relative_to(ROOT)), bytes=len(data), sha256=sha(data), md5=digest
        ),
    )
    return source, {
        b["Name"]: (p, b)
        for p in packing["FullPatchPacks"] + packing["UpdatePacks"]
        for b in p["BundleFiles"]
    }
