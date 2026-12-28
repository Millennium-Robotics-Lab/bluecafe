"""Prepared animation v1. Validate the wire types before interpreting track values."""

import math
import struct

MAX_BYTES = 8 * 1024 * 1024


def check(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    check(type(value) in (float, int), "Expected animation number")
    try:
        result = struct.unpack("f", struct.pack("f", value))[0]
    except (OverflowError, struct.error) as exc:
        raise ValueError("Float overflow") from exc
    check(math.isfinite(result), "Expected finite animation float")
    return result


def fields(obj, *, strings="", ints="", numbers="", flags="", arrays="", optional=""):
    """Match AnimationJson, including omitted versus explicitly null arrays."""
    check(isinstance(obj, dict), "Expected animation object")
    required = set(f"{strings} {ints} {numbers} {flags} {arrays}".split())
    check(required <= obj.keys(), f"Missing animation fields {sorted(required - obj.keys())}")
    unknown = obj.keys() - required - set(optional.split())
    check(not unknown, f"Unknown animation fields {sorted(unknown)}")
    for key in strings.split():
        check(isinstance(obj[key], str) and obj[key].strip(), "Invalid " + key)
    for key in ints.split():
        check(type(obj[key]) is int and -(2**31) <= obj[key] < 2**31, "Invalid " + key)
    for key in numbers.split():
        number(obj[key])
    for key in flags.split():
        check(type(obj[key]) is bool, "Invalid " + key)
    for key in (arrays + " " + optional).split():
        check(isinstance(obj.get(key, []), list), "Invalid " + key)


def vector(values, length):
    check(len(values) == length, "Invalid animation vector length")
    return [number(v) for v in values]


def rotation(values):
    check(abs(sum(v * v for v in vector(values, 4)) - 1) <= 0.0001, "Invalid rotation")


def timed(values, limit):
    previous = -1
    for value in values:
        time = number(value)
        check(previous < time and 0 <= time <= limit, "Invalid or unordered animation time")
        previous = time


def screen(track):
    fields(
        track,
        strings="name nodePath texturePath blendMode",
        ints="tilesX tilesY sortingOrder",
        numbers="duration startDelay lifetime cycles scrollSpeedU scrollSpeedV",
        flags="loop stepScroll",
        arrays="localPosition localRotation localScale size color burstTimes frameCurve",
    )
    x, y = track["tilesX"], track["tilesY"]
    check(x > 0 and y > 0 and x * y < 2**31, "Invalid atlas")
    check(number(track["startDelay"]) >= 0, "Negative delay")
    for key in ("duration", "lifetime", "cycles"):
        check(number(track[key]) > 0, "Invalid " + key)
    vector(track["localPosition"], 3)
    rotation(track["localRotation"])
    check(all(vector(track["localScale"], 3)), "Zero screen scale")
    check(min(vector(track["size"], 2)) > 0, "Invalid screen size")
    vector(track["color"], 4)
    timed(track["burstTimes"], number(track["duration"]))
    for key in track["frameCurve"]:
        fields(key, numbers="time value")
        check(0 <= number(key["value"]) <= 1, "Invalid normalized frame")
    timed((k["time"] for k in track["frameCurve"]), 1)


def transform(track, duration, part_count, used):
    channels = ("positionKeys", "rotationKeys", "scaleKeys")
    fields(track, strings="nodePath", ints="partIndex", optional=" ".join(channels))
    index = track["partIndex"]
    check(0 <= index < part_count and index not in used, "Invalid or duplicate animated part")
    used.add(index)
    check(any(track.get(channel) for channel in channels), "Empty transform track")
    for channel in channels:
        keys = track.get(channel, [])
        for key in keys:
            fields(key, numbers="time", arrays="value")
            if channel == "rotationKeys":
                rotation(key["value"])
            else:
                vector(key["value"], 3)
        timed((k["time"] for k in keys), duration)


def validate(data, item):
    fields(
        data,
        strings="itemId sourcePrefab status",
        ints="version",
        numbers="duration fps",
        flags="loop",
        optional="screenTracks transformTracks unsupportedReasons missingDependencies",
    )
    check(data["version"] == 1 and data["itemId"] == item["id"], "Animation version or id mismatch")
    check(
        not item.get("sourcePrefab") or item["sourcePrefab"] == data["sourcePrefab"],
        "Prefab mismatch",
    )
    reasons = data.get("unsupportedReasons", []) + data.get("missingDependencies", [])
    check(all(isinstance(v, str) for v in reasons), "Invalid animation diagnostics")
    screens, tracks = data.get("screenTracks", []), data.get("transformTracks", [])
    status = data["status"]
    check(status in ("available", "partial", "missing_dependency", "unsupported"), "Unknown status")
    check(status != "available" or not reasons, "Available animation has diagnostics")
    duration = number(data["duration"])
    if status in ("available", "partial"):
        check(
            duration > 0 and number(data["fps"]) > 0 and (screens or tracks), "No playable tracks"
        )
    for track in screens:
        screen(track)
    used = set()
    for track in tracks:
        transform(track, duration, len(item.get("parts") or []), used)
