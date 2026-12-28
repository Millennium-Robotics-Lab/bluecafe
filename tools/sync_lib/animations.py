"""Extract idle tracks without changing the availability of static furniture."""

import io
import itertools
import json
import math
from pathlib import Path

from . import animation_schema as schema
from .animation_clips import bake, hierarchy, idle, product
from .audit import identity
from .sources import dump, sha, write
from .verify import png, relative, require


def bursts(emission, duration):
    times = set()
    for burst in emission.m_Bursts:
        if burst.probability == 0 or burst.countCurve.scalar == 0:
            continue
        require(
            burst.probability == 1
            and burst.countCurve.minMaxState == 0
            and burst.countCurve.scalar == 1,
            "Random or multi-particle burst",
        )
        interval = burst.repeatInterval
        count = burst.cycleCount
        if not count:
            require(interval > 0, "Invalid repeating burst")
            count = math.ceil((duration - burst.time) / interval)
        require(count <= 10000, "Too many burst cycles")
        for i in range(count):
            time = burst.time + i * interval
            if time <= duration:
                times.add(schema.number(time))
    require(times, "No deterministic emission bursts")
    return sorted(times)


def frames(uv):
    if not uv.enabled:
        return []
    require(not (uv.mode or uv.animationType or uv.timeMode), "Non-grid or non-lifetime UV mode")
    require(not uv.startFrame.minMaxState, "Random or curved start frame")
    curve = uv.frameOverTime
    require(curve.minMaxState in (0, 1), "Random sheet frame")
    if curve.minMaxState == 0:
        keys = [(0, curve.scalar)]
    else:
        keys = [(k.time, k.value * curve.scalar) for k in curve.maxCurve.m_Curve]
    require(keys and uv.cycles > 0, "No native frame keys or cycles")
    result = []
    for time, value in keys:
        value += uv.startFrame.scalar
        require(-1e-5 <= value <= 1.00001, "Frame wrap outside normalized range")
        result.append({"time": time, "value": min(1, max(0, value))})
    return result


def scroll(floats):
    for group in ("Mask", "Dis", "Main", "Tex"):
        u, v = (floats.get(f"_{group}_Speed_{axis}", 0) for axis in "XY")
        if u or v:
            return group, u, v
    return "", floats.get("_ScrollSpeedU", 0), floats.get("_ScrollSpeedV", 0)


def blend(material, floats, reasons):
    try:
        shader = material.m_Shader.read()
        name = (shader.m_Name or shader.m_ParsedForm.m_Name).lower()
        if "add" in name:
            return "additive"
        if "alphablend" in name:
            return "alpha"
    except (KeyError, ValueError, FileNotFoundError, AttributeError):
        reasons.add("Shader unavailable. Blend inferred from saved material properties")
    pair = floats.get("_SrcBlend"), floats.get("_DstBlend")
    return {
        (1, 0): "opaque",
        (1, 10): "premultiplied",
        (2, 0): "multiply",
        (5, 1): "additive",
        (1, 1): "additive",
    }.get(pair, "alpha")


def layer(node, particle, renderer, material, reasons):
    uv, initial, emission = particle.UVModule, particle.InitialModule, particle.EmissionModule
    props = material.m_SavedProperties
    floats = dict(props.m_Floats)
    textures = {k: v.m_Texture for k, v in props.m_TexEnvs if v.m_Texture}
    group, u, v = scroll(floats)
    bindings = ["_Texture", "_Tex_Main", "_MainTex", "_BaseMap"]
    if group and not uv.enabled:
        bindings.insert(0, "_Tex_" + group)
    texture = next((textures[k] for k in bindings if k in textures), None)
    require(texture, "No mapped screen texture on " + material.m_Name)
    if uv.enabled and uv.frameOverTime.minMaxState == 1:
        keys = uv.frameOverTime.maxCurve.m_Curve
        for a, b in itertools.pairwise(keys):
            slope = (b.value - a.value) / (b.time - a.time)
            if not (
                math.isclose(a.outSlope, slope, abs_tol=1e-5)
                and math.isclose(b.inSlope, slope, abs_tol=1e-5)
            ):
                reasons.add("Nonlinear frame curve reduced to linear keys")
                break
    if len(textures) > 1 or group == "Dis":
        reasons.add("One texture per layer. Mask composition and shader distortion omitted")
    if initial.rotation3D:
        reasons.add("3D particle rotation reduced to Z axis")
    if renderer.m_RenderMode != 0 or renderer.m_RenderAlignment != 2:
        reasons.add("Particle mesh or billboard alignment approximated by a local quad")
    if initial.startSpeed.scalar or particle.prewarm:
        reasons.add("Initial velocity or prewarm omitted")
    for name, module in vars(particle).items():
        if name not in ("EmissionModule", "InitialModule", "UVModule") and getattr(
            module, "enabled", False
        ):
            reasons.add("Particle module omitted: " + name)
    require(
        not emission.rateOverTime.scalar and not emission.rateOverDistance.scalar,
        "Continuous particle emission",
    )
    scalars = [particle.startDelay, initial.startSize, initial.startLifetime, initial.startRotation]
    if initial.size3D:
        scalars.append(initial.startSizeY)
    require(
        not any(c.minMaxState for c in scalars) and not initial.startColor.minMaxState,
        "Random or curved particle initial state",
    )
    speed = particle.simulationSpeed
    require(speed > 0, "Stopped particle simulation")
    p, q, s = node.pose
    half_angle = -initial.startRotation.scalar / 2
    q = product(q, (0, 0, math.sin(half_angle), math.cos(half_angle)))
    color = initial.startColor.maxColor
    track = {
        "name": node.path.rsplit("/", 1)[-1],
        "nodePath": node.path,
        "localPosition": p.tolist(),
        "localRotation": q.tolist(),
        "localScale": s.tolist(),
        "tilesX": uv.tilesX if uv.enabled else 1,
        "tilesY": uv.tilesY if uv.enabled else 1,
        "duration": particle.lengthInSec / speed,
        "startDelay": particle.startDelay.scalar / speed,
        "lifetime": initial.startLifetime.scalar / speed,
        "loop": bool(particle.looping),
        "cycles": uv.cycles if uv.enabled else 1,
        "burstTimes": [t / speed for t in bursts(emission, particle.lengthInSec)],
        "frameCurve": frames(uv),
        "size": [
            initial.startSize.scalar,
            (initial.startSizeY if initial.size3D else initial.startSize).scalar,
        ],
        "color": [getattr(color, k) for k in "rgba"],
        "scrollSpeedU": u,
        "scrollSpeedV": v,
        "stepScroll": bool(floats.get("_Step_Scroll_Use")),
        "blendMode": blend(material, floats, reasons),
        "sortingOrder": renderer.m_SortingOrder,
    }
    return track, texture


def reference(ptr):
    cab = ptr.assetsfile.name
    if ptr.file_id:
        cab = Path(ptr.assetsfile.externals[ptr.file_id - 1].path).name
    return f"{cab}:{ptr.path_id}"


def export_texture(ptr, folder, cache):
    key = reference(ptr)
    if key not in cache:
        buf = io.BytesIO()
        ptr.read().image.save(buf, format="PNG")
        data = buf.getvalue()
        png(data)
        name = f"Animations/Textures/{sha(data)}.png"
        path = folder / name
        if not path.exists():
            write(path, data)
        else:
            require(path.read_bytes() == data, "Animation texture collision")
        cache[key] = name
    return cache[key]


def prepare(root, item, folder, cache):
    reasons, missing, screens, tracks = set(), set(), [], []
    durations, rates, loops, native_periods = [], [], [], []
    native_loop = False
    evidence = {"prefab": identity(root.deref()), "layers": [], "clips": []}
    try:
        nodes, parts = hierarchy(root)
    except (FileNotFoundError, KeyError) as exc:
        nodes, parts = {}, []
        missing.add("Prefab hierarchy: " + str(exc))
    except (ValueError, AttributeError, NotImplementedError) as exc:
        nodes, parts = {}, []
        reasons.add("Prefab hierarchy: " + str(exc))
    names = [p.get("name") for p in (item.get("parts") or [])]
    parts_match = names == [node.path.rsplit("/", 1)[-1] for node in parts]
    used = set()
    for node in nodes.values():
        components = node.components
        if "PlayableDirector" in components:
            reasons.add("Timeline playback omitted")
        for kind in ("Animation", "Animator"):
            component = components.get(kind)
            if not component or not component.m_Enabled:
                continue
            try:
                require(parts_match, "Renderer order differs from prepared parts")
                clip, loop = idle(component)
                evidence["clips"].append(
                    dict(identity(clip.object_reader), nodePath=node.path, name=clip.m_Name)
                )
                batch, duration, fps = bake(clip, node, nodes, parts, reasons)
                indices = used.copy()
                for track in batch:
                    schema.transform(track, duration, len(parts), indices)
                used = indices
                tracks.extend(batch)
                durations.append(duration)
                rates.append(fps)
                loops.append(loop)
            except (FileNotFoundError, KeyError) as exc:
                missing.add(f"{node.path}: {exc}")
            except (ValueError, AttributeError, IndexError, TypeError, ArithmeticError) as exc:
                reasons.add(f"{node.path}: {exc}")
        particle = components.get("ParticleSystem")
        renderer = components.get("ParticleSystemRenderer")
        if not (
            particle
            and particle.playOnAwake
            and particle.EmissionModule.enabled
            and renderer
            and renderer.m_Enabled
        ):
            continue
        if particle.simulationSpeed > 0 and math.isfinite(particle.lengthInSec):
            native_periods.append(particle.lengthInSec / particle.simulationSpeed)
            native_loop |= bool(particle.looping)
        ptr = renderer.m_Materials[0] if renderer.m_Materials else None
        if any(renderer.m_Materials[1:]):
            reasons.add("Extra particle materials omitted")
        if not ptr:
            missing.add(node.path + ": no particle material")
            continue
        dep = ptr
        try:
            material = ptr.read()
            track, texture = layer(node, particle, renderer, material, reasons)
            dep = texture
            track["texturePath"] = export_texture(texture, folder, cache)
            schema.screen(track)
            evidence["layers"].append(
                {
                    "nodePath": node.path,
                    "material": identity(ptr.deref()),
                    "texture": identity(texture.deref()),
                }
            )
            screens.append(track)
            durations.append(track["duration"])
            loops.append(track["loop"])
            if (
                particle.UVModule.enabled
                and particle.UVModule.fps
                and 0 < particle.UVModule.fps < math.inf
            ):
                rates.append(particle.UVModule.fps)
        except (FileNotFoundError, KeyError):
            missing.add(reference(dep))
        except (
            ValueError,
            AttributeError,
            IndexError,
            TypeError,
            ArithmeticError,
            NotImplementedError,
        ) as exc:
            reasons.add(f"{node.path}: {exc}")
    if not (screens or tracks or reasons or missing):
        return None
    if tracks or screens:
        status = "partial" if reasons or missing else "available"
    else:
        status = "missing_dependency" if missing else "unsupported"
    data = {
        "version": 1,
        "itemId": item["id"],
        "sourcePrefab": item["sourcePrefab"],
        "status": status,
        "duration": max(durations or native_periods, default=0),
        "fps": max(rates, default=30),
        "loop": any(loops) if loops else native_loop,
        "unsupportedReasons": sorted(reasons),
        "missingDependencies": sorted(missing),
        "screenTracks": screens,
        "transformTracks": tracks,
    }
    if len(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()) > schema.MAX_BYTES:
        data.update(
            status="unsupported",
            screenTracks=[],
            transformTracks=[],
            unsupportedReasons=["Baked animation exceeds the 8 MiB runtime limit"],
        )
    schema.validate(data, item)
    name = relative(f"Animations/{item['id']}.anim.json")
    require(
        "/" not in item["id"] and not (folder / name).exists(),
        "Unsafe or existing animation " + name,
    )
    dump(folder / name, data)
    item["animationPath"] = name
    return dict(
        evidence,
        status=data["status"],
        screenTracks=len(data["screenTracks"]),
        transformTracks=len(data["transformTracks"]),
    )
