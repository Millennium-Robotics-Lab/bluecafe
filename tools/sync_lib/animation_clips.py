"""Bake native clip motion into the prefab-space part transforms used by Pack v1."""

import math
import zlib
from dataclasses import dataclass

import numpy as np

from .animation_schema import check

CHANNELS = ("positionKeys", "rotationKeys", "scaleKeys")


def xyz(v, n=3):
    return np.array([getattr(v, k) for k in "xyzw"[:n]], dtype=float)


def unit(q):
    norm = np.linalg.norm(q)
    check(norm > 0 and math.isfinite(norm), "Invalid source quaternion")
    return q / norm


def product(a, b):
    x, y, z, w = a
    i, j, k, scalar = b
    return unit(
        np.array(
            [
                w * i + x * scalar + y * k - z * j,
                w * j + y * scalar + z * i - x * k,
                w * k + z * scalar + x * j - y * i,
                w * scalar - x * i - y * j - z * k,
            ]
        )
    )


def rotate(q, v):
    x, y, z, w = q
    return (
        np.array(
            [
                [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
            ]
        )
        @ v
    )


def compose(parent, child):
    p, q, s = parent
    a, b, c = child
    return p + rotate(q, a * s), product(q, b), s * c


@dataclass
class Node:
    path: str
    parent: object
    local: tuple
    pose: tuple
    components: dict

    def chain(self):
        nodes = []
        node = self
        while node:
            nodes.append(node)
            node = node.parent
        return nodes[::-1]


def hierarchy(root):
    """Mirror asset_extract.parts_for traversal. Match repeated names by renderer order."""
    nodes, parts = {}, []

    def visit(ptr, parent):
        go = ptr.read()
        if not go.m_IsActive:
            return
        components = {}
        for entry in go.m_Component:
            ref = entry.component
            if ref and ref.type.name in (
                "Transform",
                "MeshRenderer",
                "MeshFilter",
                "SkinnedMeshRenderer",
                "Animation",
                "Animator",
                "ParticleSystem",
                "ParticleSystemRenderer",
                "PlayableDirector",
            ):
                components[ref.type.name] = ref.read()
        tr = components.get("Transform")
        if not tr:
            return
        path = (parent.path + "/" if parent else "") + go.m_Name
        local = xyz(tr.m_LocalPosition), unit(xyz(tr.m_LocalRotation, 4)), xyz(tr.m_LocalScale)
        node = Node(
            path, parent, local, compose(parent.pose, local) if parent else local, components
        )
        key = tr.object_reader.path_id
        check(key not in nodes, "Repeated transform reference")
        nodes[key] = node
        renderer = components.get("MeshRenderer") or components.get("SkinnedMeshRenderer")
        mesh = getattr(components.get("MeshFilter"), "m_Mesh", None) or getattr(
            renderer, "m_Mesh", None
        )
        if renderer and renderer.m_Enabled and mesh and mesh.path_id:
            parts.append(node)
        for child in tr.m_Children:
            visit(child.read().m_GameObject, node)

    visit(root, None)
    return nodes, parts


def idle(component):
    """Use the automatic legacy clip or an unambiguous idle from the bound controller."""
    if hasattr(component, "m_Animation"):
        check(component.m_PlayAutomatically, "Legacy clip requires manual playback")
        check(component.m_Animation, "No default Animation clip")
        clip = component.m_Animation.read()
        return clip, (component.m_WrapMode or clip.m_WrapMode) == 2
    check(component.m_Controller, "Animator has no controller")
    controller = component.m_Controller.read()
    overrides = {}
    if hasattr(controller, "m_Clips"):
        overrides = {
            pair.m_OriginalClip.path_id: pair.m_OverrideClip
            for pair in controller.m_Clips
            if pair.m_OverrideClip
        }
        controller = controller.m_Controller.read()
    clips = [overrides.get(p.path_id, p).read() for p in controller.m_AnimationClips if p]
    candidates = [c for c in clips if "idle" in c.m_Name.lower()]
    check(len(candidates) == 1, "Animator has no unique idle clip")
    clip = candidates[0]
    return clip, bool(getattr(clip.m_MuscleClip, "m_LoopTime", False) or clip.m_WrapMode == 2)


def sample_times(duration, fps):
    check(duration > 0 and fps > 0 and duration * fps <= 18000, "Invalid or oversized clip")
    # Avoid double-sampling the end when the last key lies within one float32 ULP.
    times = np.arange(math.ceil(duration * fps)) / fps
    return np.append(times[times.astype("f") < np.float32(duration)], duration)


def legacy_values(keys, width, times):
    """Sample Unity's unweighted cubic Hermite segment, preserving stepped channels."""
    t = np.array([k.time for k in keys])
    values = np.array([xyz(k.value, width) for k in keys])
    check(np.all(np.diff(t) > 0), "Unordered native curve")
    if len(t) == 1:
        return np.repeat(values, len(times), axis=0)
    left = (np.searchsorted(t, times, side="right") - 1).clip(0, len(t) - 2)
    right = left + 1
    span = (t[right] - t[left])[:, None]
    u = ((times - t[left])[:, None] / span).clip(0, 1)
    start = np.array([xyz(k.outSlope, width) for k in keys])[left]
    end = np.array([xyz(k.inSlope, width) for k in keys])[right]
    with np.errstate(invalid="ignore"):
        values_at = (
            values[left] * (1 + 2 * u) * (1 - u) ** 2
            + values[right] * (3 - 2 * u) * u**2
            + span * u * (1 - u) * ((1 - u) * start - u * end)
        )
    return np.where(
        np.isfinite(start) & np.isfinite(end),
        values_at,
        np.where(u < 1, values[left], values[right]),
    )


def animator_values(clip, paths, times, reasons):
    """Decode streamed polynomials, dense samples and constants in binding order."""
    muscle = clip.m_MuscleClip
    raw = muscle.m_Clip.data
    stream, dense = raw.m_StreamedClip, raw.m_DenseClip
    words = np.asarray(stream.data, dtype=np.uint32)
    floats = words.view(np.float32)
    curves = [[] for _ in range(stream.curveCount)]
    pos = 0
    while pos < len(words):
        time, count = float(floats[pos]), int(words[pos + 1])
        pos += 2
        check(pos + count * 5 <= len(words), "Malformed streamed clip")
        for _ in range(count):
            curves[words[pos]].append((time, *floats[pos + 1 : pos + 5]))
            pos += 5
    absolute = times + muscle.m_StartTime
    samples = []
    for curve in curves:
        check(curve, "Empty streamed curve")
        t, a, b, c, d = np.array(curve).T
        idx = (np.searchsorted(t, absolute, side="right") - 1).clip(0)
        dt = absolute - t[idx]
        dt[~np.isfinite(dt)] = 0
        samples.append(((a[idx] * dt + b[idx]) * dt + c[idx]) * dt + d[idx])
    if dense.m_CurveCount:
        rows = np.array(dense.m_SampleArray).reshape(dense.m_FrameCount, dense.m_CurveCount)
        t = dense.m_BeginTime + np.arange(len(rows)) / dense.m_SampleRate
        samples.extend(np.interp(absolute, t, column) for column in rows.T)
    if raw.m_ConstantClip:
        samples.extend(np.full(len(times), v) for v in raw.m_ConstantClip.data)
    hashes = {zlib.crc32(path.encode()): path for path in paths}
    result, offset = {}, 0
    for binding in clip.m_ClipBindingConstant.genericBindings:
        is_transform = (binding.typeID or binding.classID) == 4
        attr = binding.attribute if is_transform else 0
        width = {1: 3, 2: 4, 3: 3, 4: 3}.get(attr, 1)
        if attr in (1, 2, 3) and binding.path in hashes:
            result[hashes[binding.path], attr - 1] = np.column_stack(
                samples[offset : offset + width]
            )
        else:
            reasons.add("Unmapped Animator, Euler or non-transform binding")
        offset += width
    check(offset == len(samples), "Animator binding mismatch")
    return result


def bake(clip, origin, nodes, parts, reasons):
    fps = clip.m_SampleRate
    groups = (clip.m_PositionCurves, clip.m_RotationCurves, clip.m_ScaleCurves)
    curves = {
        (curve.path, i): curve.curve.m_Curve
        for i, group in enumerate(groups)
        for curve in group
        if curve.curve.m_Curve
    }
    paths = {
        n.path[len(origin.path) + 1 :]: n
        for n in nodes.values()
        if any(a is origin for a in n.chain())
    }
    if curves:
        duration = max(keys[-1].time for keys in curves.values())
        times = sample_times(duration, fps)
        if any(k.weightedMode for keys in curves.values() for k in keys):
            reasons.add("Weighted tangents sampled without weights")
        if clip.m_FloatCurves or clip.m_EulerCurves or clip.m_PPtrCurves:
            reasons.add("Non-TRS or Euler curves omitted")
        values = {
            key: legacy_values(keys, 4 if key[1] == 1 else 3, times) for key, keys in curves.items()
        }
    else:
        duration = clip.m_MuscleClip.m_StopTime - clip.m_MuscleClip.m_StartTime
        times = sample_times(duration, fps)
        values = animator_values(clip, paths, times, reasons)
    bound = {
        (id(paths[path]), channel): samples
        for (path, channel), samples in values.items()
        if path in paths
    }
    animated = {key for key, channel in bound}
    tracks = []
    for index, part in enumerate(parts):
        renderer = part.components.get("SkinnedMeshRenderer")
        bone = nodes.get(renderer.m_RootBone.path_id) if renderer and renderer.m_RootBone else None
        target = bone or part
        chain = target.chain()
        if not any(id(node) in animated for node in chain):
            continue
        if bone:
            # Move the original mesh by the bone's delta from its prefab bind transform.
            # Applying absolute bone coordinates would collapse all repeated mesh instances.
            reasons.add("Rigid root-bone motion only. No per-vertex skinning")
            p, q, s = bone.pose
            inverse = q * [-1, -1, -1, 1]
            offset = (
                rotate(inverse, part.pose[0] - p) / s,
                product(inverse, part.pose[1]),
                part.pose[2] / s,
            )
        track = dict(nodePath=target.path, partIndex=index, **{k: [] for k in CHANNELS})
        for i, time in enumerate(times):
            pose = None
            for node in chain:
                local = list(node.local)
                for j in range(3):
                    samples = bound.get((id(node), j))
                    if samples is not None:
                        local[j] = unit(samples[i]) if j == 1 else samples[i]
                pose = compose(pose, local) if pose is not None else local
            if bone:
                pose = compose(pose, offset)
            for channel, v in zip(CHANNELS, pose):
                track[channel].append({"time": float(time), "value": v.tolist()})
        tracks.append(track)
    check(tracks, "Clip has no matching active part")
    if len(animated) != len({path for path, channel in values}):
        reasons.add("Unmapped clip paths")
    return tracks, duration, fps
