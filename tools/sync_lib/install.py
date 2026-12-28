"""Build and verify a detached generation before a single directory rename."""

import contextlib
import ctypes
import io
import json
import os
import re
import shutil
import sys
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

from asset_extract import extract
from PIL import Image

from .audit import audit, identity
from .bundles import tokens
from .sources import CACHE, SCHALE, dump, request, sha, snapshot
from .verify import (
    check_manifest,
    hashes,
    read_catalog,
    require,
    resources,
    safe_root,
    verify,
)


def thumbnail(folder, raw):
    key = str(raw["Id"])
    url = "https://schaledb.com/images/furniture/icon/" + quote(raw["Icon"], safe="") + ".webp"
    data = request(url).content
    record = snapshot(CACHE / "thumbnails", key + ".webp", url, data)
    path = folder / "Thumbnails" / (key + ".png")
    path.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(io.BytesIO(data)) as image:
        require(image.format == "WEBP", f"Expected WebP thumbnail {key}")
        image.save(path)
    return key, dict(record, pngSha256=sha(path.read_bytes()))


def reachable(graph, roots):
    result = set()
    pending = list(roots)
    while pending:
        name = pending.pop()
        if name not in result:
            result.add(name)
            pending.extend(graph[name])
    return sorted(result)


def mark_missing_builtins(items, enabled):
    missing = []
    if enabled:
        for item in items:
            if (not item["available"] and item.get("availability") == "missing-dependency"
                    and item.get("error", "").startswith("File unity default resources not found in ")):
                item.update(availability="missing-unity-builtin", sourceBundles=[], parts=[],
                            error="Requires a Unity built-in resource.")
                missing.append(item["id"])
    return missing


def convert(discovery, region, keys, stage, generation, unity_data, with_animations=True,
            allow_missing_builtins=False):
    store = discovery.stores[region]
    source = store.source
    require(re.fullmatch(r"[0-9]+(?:[.][0-9]+)*", source["release"]), "Unsafe release identifier")
    prefix = f"Updates/{region}-{source['release']}-{generation}/"
    folder = stage / prefix
    folder.mkdir(parents=True)
    report = folder / "ConversionReport"
    roots = {k: discovery.matches[k][2] for k in keys}
    unresolved = {}
    graph = store.resolve(
        {n for names in roots.values() for n in names},
        tokens([discovery.matches[k][1] for k in keys]),
        unresolved=unresolved,
    )
    paths = [store.path(name) for name in sorted(graph)]
    raw = {k: dict(discovery.metadata[k], Icon=discovery.matches[k][1]) for k in keys}
    with ThreadPoolExecutor(max_workers=6) as pool:
        thumbs = dict(pool.map(lambda k: thumbnail(folder, discovery.metadata[k]), keys))
    release = dict(
        region=region,
        latest_build_version=source["release"],
        metadataSource=SCHALE + "en/furniture.json",
        patch=dict(patch_version=source["patchVersion"], resource_path=source["sourceCatalog"]),
    )
    with contextlib.redirect_stdout(sys.stderr):
        stats = extract(paths, raw, discovery.localization, folder, release, unity_data)
    items = read_catalog(folder)["items"]
    missing = mark_missing_builtins(items, allow_missing_builtins and not stats["builtinResource"])
    require(
        stats["available"] + len(missing) == len(keys),
        f"Incomplete extraction: {stats['unavailable']} {stats['issues']}",
    )
    audit(paths, [i for i in items if i["available"]], report, stage if with_animations else None)
    for path in paths:
        require(
            sha(path.read_bytes()) == store.records[path.name]["sha256"],
            "Changed source " + path.name,
        )
    provenance = prefix + "ConversionReport/provenance.json"
    detail = {}
    for item in items:
        key = item["id"]
        icon = discovery.metadata[key]["Icon"]
        if item["icon"].lower() != icon.lower():
            item["sourceAlias"] = item["icon"]
        item.update(icon=icon, sourceCatalog=source["sourceCatalog"], provenancePath=provenance)
        if "" in item["sourceBundles"]:
            require(stats["builtinResource"], "Unidentified Unity built-in")
            item["sourceBuiltinResources"] = [stats["builtinResource"]]
            item["sourceBundles"].remove("")
        require(set(item["sourceBundles"]) <= graph.keys(), "Unexpected bundle in extraction")
        detail[key] = dict(
            prefab=item["sourcePrefab"],
            roots=roots[key],
            thumbnail=thumbs[key],
            closure=reachable(graph, roots[key]),
            used=item["sourceBundles"],
        )
        item["thumbnailPath"] = prefix + item["thumbnailPath"]
        for part in item["parts"]:
            part["meshJsonPath"] = prefix + part["meshJsonPath"]
            for mat in part["materials"]:
                if mat["texturePath"]:
                    mat["texturePath"] = prefix + mat["texturePath"]
    dump(
        stage / provenance,
        dict(
            source=source,
            metadata=discovery.sources,
            items=detail,
            builtinResource=stats["builtinResource"],
            dependencies=graph,
            unresolvedCabs=unresolved,
            bundles={n: store.records[n] for n in sorted(graph)},
        ),
    )
    supplement = {
        k: source[k]
        for k in ("region", "release", "patchVersion", "milestone", "sourceCatalog")
        if k in source
    }
    supplement.update(added=len(items), evidence=provenance)
    return items, supplement


def unavailable(raw):
    sub = raw.get("SubCategory", "")
    placement = {
        "Wallpaper": "wallpaper",
        "WallDecoration": "wall",
        "Floor": "flooring",
        "Background": "background",
    }.get(sub, "floor")
    width, depth = raw.get("Size", [1, 1])
    return dict(
        id=str(raw["Id"]),
        name=raw["Name"],
        icon=raw["Icon"],
        width=width,
        depth=depth,
        height=depth if placement in ("wall", "wallpaper") else 1,
        placement=placement,
        category=sub,
        themeId=raw.get("SetGroupId", 0),
        available=False,
        availability="missing-source-prefab",
        parts=[],
        released=raw["IsReleased"],
    )


def merge(catalog, additions):
    positions = {item["id"]: i for i, item in enumerate(catalog["items"])}
    for item in additions:
        key = item["id"]
        if key in positions:
            pos = positions[key]
            require(
                not catalog["items"][pos]["available"] and item["available"],
                "Refusing to replace " + key,
            )
            catalog["items"][pos] = item
        else:
            positions[key] = len(catalog["items"])
            catalog["items"].append(item)


def publish(stage, output, in_place):
    if sys.platform.startswith("linux"):
        libc = ctypes.CDLL(None, use_errno=True)
        # RENAME_EXCHANGE leaves the old generation at stage until cleanup.
        if libc.renameat2(
            -100, os.fsencode(stage), -100, os.fsencode(output), 2 if in_place else 1
        ):
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err), output)
    elif in_place:
        raise ValueError("Atomic --in-place requires Linux renameat2")
    else:
        require(not output.exists(), "Output already exists")
        stage.rename(output)


def install(output, base, catalog, build, in_place=False, *, animation_additions=None):
    before = hashes(base) if base else {}
    if base:
        check_manifest(base, catalog, before)
        require(catalog == read_catalog(base), "Catalog changed during discovery")
    output.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".bluecafe-", dir=output.parent))
    try:
        if base:
            shutil.copytree(base, stage, dirs_exist_ok=True, symlinks=True)
            require(hashes(stage) == before, "Baseline copy differs")
        generation = uuid.uuid4().hex[:12]
        original = {i["id"]: dict(i) for i in catalog["items"]}
        additions, supplements = build(stage, generation)
        # Keep prior reports immutable. Additional generations retain their own sidecars.
        for name in ("native-audit.json", "animation-audit.json"):
            report_path = stage / "ConversionReport" / name
            if not report_path.exists() and supplements:
                records = {}
                for source in supplements:
                    if "evidence" in source:
                        report = (stage / source["evidence"]).with_name(name)
                        records.update(json.loads(report.read_bytes())["items"])
                if records:
                    dump(report_path, dict(items=records))
        merge(catalog, additions)
        catalog.setdefault("supplements", []).extend(supplements)
        manifest = f"ConversionReport/files-{generation}.json"
        catalog["syncManifest"] = manifest
        dump(stage / "catalog.json", catalog)
        files = hashes(stage)
        for name, digest in before.items():
            if name != "catalog.json":
                require(files.get(name) == digest, "Changed baseline file " + name)
        dump(stage / manifest, dict(files=files, baselineCatalog=before.get("catalog.json")))
        result = verify(stage)
        saved = {i["id"]: i for i in read_catalog(stage)["items"]}
        updated = {i["id"] for i in additions}
        for key, item in original.items():
            if key not in updated:
                if animation_additions and key in animation_additions:
                    item["animationPath"] = saved[key]["animationPath"]
                require(saved.get(key) == item, "Changed baseline record " + key)
        if base:
            require(hashes(base) == before, "Base pack changed while syncing")
        meshes, textures, thumbs = resources(
            dict(version=1, gridUnit=catalog["gridUnit"], items=additions)
        )
        result.update(
            added=[i["id"] for i in additions if i["available"]],
            newMeshes=len(meshes),
            newTextures=len(textures),
            newThumbnails=len(thumbs),
            baselineFilesPreserved=max(len(before) - 1, 0),
            baselineItemsPreserved=len(original.keys() - updated - set(animation_additions or ())),
        )
        publish(stage, output, in_place)
        return result
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def sync(args, discover):
    output = safe_root(args.out)
    require(not (args.in_place and args.base_pack), "Choose either --base-pack or --in-place")
    base = output if args.in_place else safe_root(args.base_pack) if args.base_pack else None
    require(
        args.in_place or not output.exists(), "Output exists. Use --in-place for a prepared pack"
    )
    require(
        not base
        or args.in_place
        or (not output.is_relative_to(base) and not base.is_relative_to(output)),
        "Base pack and output overlap",
    )
    require(
        not output.is_relative_to(CACHE) and not CACHE.is_relative_to(output),
        "Output overlaps source cache",
    )
    catalog = (
        read_catalog(base)
        if base
        else dict(version=1, gridUnit=0.6, items=[], metadataSource=SCHALE + "en/furniture.json")
    )
    resources(catalog)
    discovery = discover(args.regions, catalog["items"])
    selected = set(discovery.metadata) if args.ids is None else set(args.ids)
    unknown = selected - discovery.metadata.keys()
    require(not unknown, f"Unknown furniture IDs: {sorted(unknown)}")
    keys = sorted(discovery.matches.keys() & selected, key=int)[: args.limit]
    missing = sorted(selected & set(discovery.report["unavailable"]), key=int)
    if args.limit is not None:
        missing = missing[: args.limit - len(keys)]
    if args.dry_run:
        return dict(
            dryRun=True, selected=keys, unavailable=missing, counts=discovery.report["counts"]
        )
    if not base:
        first = discovery.stores[discovery.matches[keys[0]][0] if keys else args.regions[0]].source
        catalog.update(
            region=first["region"],
            gameVersion=first["release"],
            patchVersion=first["patchVersion"],
            sourceCatalog=first["sourceCatalog"],
        )
    if not keys and args.in_place:
        return dict(verify(base), added=[], unresolved=missing)

    def build(stage, generation):
        additions, supplements = [], []
        for region in args.regions:
            targets = [k for k in keys if discovery.matches[k][0] == region]
            if targets:
                items, source = convert(
                    discovery,
                    region,
                    targets,
                    stage,
                    generation,
                    args.unity_data,
                    args.with_animations,
                    allow_missing_builtins=not base and getattr(args, "allow_missing_builtins", False),
                )
                additions.extend(items)
                supplements.append(source)
        if not base:
            additions.extend(unavailable(discovery.metadata[k]) for k in missing)
        return additions, supplements

    return dict(install(output, base, catalog, build, args.in_place), unresolved=missing)


def extract_animations(args):
    """Attach sidecars to a detached copy. Never replace an existing sidecar."""
    import UnityPy

    from .animations import prepare

    base, output = safe_root(args.pack), safe_root(args.out)
    require(not output.exists(), "Output exists")
    require(not output.is_relative_to(base) and not base.is_relative_to(output), "Packs overlap")
    require(
        not output.is_relative_to(CACHE) and not CACHE.is_relative_to(output),
        "Output overlaps cache",
    )
    catalog = read_catalog(base)
    resources(catalog)
    paths = sorted(set(args.bundles))
    require(
        all(p.is_file() and p.suffix == ".bundle" for p in paths), "Expected local .bundle files"
    )
    records = [dict(name=p.name, bytes=p.stat().st_size, sha256=sha(p.read_bytes())) for p in paths]
    env = UnityPy.load(*map(str, paths))
    roots = {}
    for path, ptr in env.container.items():
        if path.lower().endswith(".prefab"):
            require(path not in roots, "Ambiguous prefab " + path)
            roots[path] = ptr
    items = {item["id"]: item for item in catalog["items"] if item.get("sourcePrefab") in roots}
    selected = set(args.ids) if args.ids else items.keys()
    require(
        selected and selected <= items.keys(),
        f"No matching source prefab for {sorted(selected - items.keys())}",
    )
    prepared = {}

    def build(stage, generation):
        cache = {}
        for key in sorted(selected):
            item = items[key]
            require("animationPath" not in item, "Animation already declared for " + key)
            root = roots[item["sourcePrefab"]]
            if item.get("sourceBundles"):
                require(
                    identity(root.deref())["bundle"] in item["sourceBundles"],
                    "Prefab bundle differs from catalog for " + key,
                )
            result = prepare(root, item, stage, cache)
            if result:
                prepared[key] = result
        for path, record in zip(paths, records):
            require(sha(path.read_bytes()) == record["sha256"], "Changed source " + path.name)
        report = f"ConversionReport/animations-{generation}.json"
        dump(stage / report, dict(bundles=records, items=prepared))
        return [], [dict(animationEvidence=report)]

    result = install(output, base, catalog, build, animation_additions=prepared)
    return dict(result, animationsAdded=sorted(prepared))
