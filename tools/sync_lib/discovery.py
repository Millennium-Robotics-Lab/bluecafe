"""Join SchaleDB on game ID and match actual region prefab keys."""

import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from convert_assets import validate_metadata

from .bundles import Bundles
from .sources import CACHE, SCHALE, global_source, jp_source, request, snapshot


@dataclass
class Discovery:
    metadata: dict
    localization: dict
    sources: dict
    stores: dict
    matches: dict
    report: dict


def prefab(raw, index):
    icon = raw["Icon"].lower()
    choices = [icon]
    if raw.get("SubCategory") == "Wallpaper":
        choices.extend([icon.removesuffix("_1x20") + "_right_1x20", icon + "_right"])
    if icon.endswith("_01"):
        choices.append(icon[:-3])
    return next((name for name in choices if index.get(name)), None)


def diff(metadata, baseline, indexes):
    available = {i["id"] for i in baseline if i["available"]}
    groups = {key: [] for key in ("alreadyAvailable", "newGlobal", "newJP", "unavailable")}
    matches = {}
    for key in sorted(metadata, key=int):
        if key in available:
            groups["alreadyAvailable"].append(key)
            continue
        for region, label in (("global", "newGlobal"), ("jp", "newJP")):
            if region in indexes and (name := prefab(metadata[key], indexes[region])):
                groups[label].append(key)
                matches[key] = (region, name, indexes[region][name])
                break
        else:
            groups["unavailable"].append(key)
    return matches, dict(
        metadataCount=len(metadata), counts={k: len(v) for k, v in groups.items()}, **groups
    )


def metadata_file(path):
    url = SCHALE + path
    data = request(url).content
    return json.loads(data), snapshot(CACHE / "metadata", path.split("/")[-1], url, data)


def discover(regions, baseline):
    with ThreadPoolExecutor(max_workers=5) as pool:
        releases = {r: pool.submit({"jp": jp_source, "global": global_source}[r]) for r in regions}
        files = list(
            pool.map(metadata_file, ("en/furniture.json", "jp/furniture.json", "en/localization.json"))
        )
        (english, en), (japanese, jp), (localization, loc) = files
        metadata = {
            str(i["Id"]): i for db in (japanese, english) for i in validate_metadata(db).values()
        }
        stores = {r: Bundles(*job.result()) for r, job in releases.items()}
        jobs = {r: pool.submit(store.index) for r, store in stores.items()}
        indexes = {r: job.result() for r, job in jobs.items()}
    matches, report = diff(metadata, baseline, indexes)
    sources = dict(en=en, jp=jp, localization=loc)
    report["metadata"] = sources
    report["regions"] = {
        r: dict(store.source, prefabCount=len(indexes[r])) for r, store in stores.items()
    }
    return Discovery(metadata, localization, sources, stores, matches, report)
