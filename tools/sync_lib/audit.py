"""Capture source properties which the static exporter cannot reproduce."""

import re
from pathlib import Path

from .sources import dump


def stencil(floats):
    defaults = {"_stencilcomp": 8, "_stencilreadmask": 255, "_stencilwritemask": 255}
    return any(
        "stencil" in k.lower() and v != defaults.get(k.lower(), 0) for k, v in floats.items()
    )


def identity(obj):
    return dict(
        pathId=obj.path_id, cab=obj.assets_file.name, bundle=Path(obj.assets_file.parent.name).name
    )


def material(ptr, shaders):
    obj = ptr.deref()
    mat = obj.read()
    props = mat.m_SavedProperties
    floats = dict(props.m_Floats)
    shader = mat.m_Shader
    info = dict(fileId=shader.file_id, pathId=shader.path_id)
    if shader.path_id:
        try:
            ref = shader.deref()
            key = (ref.assets_file.name, ref.path_id)
            if key not in shaders:
                value = ref.read()
                shaders[key] = value.m_Name or getattr(value.m_ParsedForm, "m_Name", "")
            info.update(identity(ref), name=shaders[key])
        except Exception as exc:
            info["error"] = str(exc)
    return dict(
        identity(obj),
        name=mat.m_Name,
        shader=info,
        renderQueue=mat.m_CustomRenderQueue,
        floats=floats,
        stencilReview=stencil(floats),
        textures={
            key: dict(pathId=value.m_Texture.path_id, fileId=value.m_Texture.file_id)
            for key, value in props.m_TexEnvs
        },
    )


def clip_data(clip):
    curves = [
        dict(path=c.path, attribute=c.attribute)
        for group in ("m_FloatCurves", "m_PPtrCurves")
        for c in getattr(clip, group, None) or []
    ]
    bindings = [
        dict(
            pathHash=b.path,
            attribute=b.attribute,
            classId=b.typeID or b.classID,
            customType=b.customType,
        )
        for b in getattr(clip.m_ClipBindingConstant, "genericBindings", [])
    ]
    return dict(
        name=clip.m_Name,
        sampleRate=clip.m_SampleRate,
        curves=curves,
        bindings=bindings,
        materialOrUV=[c for c in curves if re.search("material|tex|uv|_ST", c["attribute"], re.I)],
        rendererBindings=[b for b in bindings if b["classId"] in (21, 23, 25, 96, 137, 199)],
    )


def inspect_prefab(root, shaders):
    materials, components, clips, seen, errors = {}, [], [], set(), []

    def follow(ptr):
        if not ptr or not ptr.path_id:
            return
        obj = ptr.deref()
        key = obj.assets_file.name, obj.path_id
        if key in seen:
            return
        seen.add(key)
        data = obj.read()
        kind = obj.type.name
        if kind == "AnimationClip":
            clips.append(dict(identity(obj), **clip_data(data)))
        else:
            components.append(
                dict(identity(obj), type=kind, enabled=getattr(data, "m_Enabled", None))
            )
            for name in ("m_Animation", "m_Controller"):
                follow(getattr(data, name, None))
            for name in ("m_Animations", "m_AnimationClips"):
                for child in getattr(data, name, []):
                    follow(child)
            for override in getattr(data, "m_Clips", []):
                follow(override.m_OriginalClip)
                follow(override.m_OverrideClip)

    def visit(ptr):
        go = ptr.read()
        for pair in go.m_Component:
            ref = pair.component
            if not ref:
                continue
            kind = ref.deref().type.name
            if kind in ("Animation", "Animator", "AnimationClip"):
                try:
                    follow(ref)
                except Exception as exc:
                    errors.append(f"{go.m_Name}: {exc}")
            if kind in ("MeshRenderer", "SkinnedMeshRenderer", "ParticleSystemRenderer"):
                for mat in ref.read().m_Materials:
                    if mat:
                        try:
                            obj = mat.deref()
                            key = obj.assets_file.name, obj.path_id
                            if key not in materials:
                                materials[key] = material(mat, shaders)
                        except (FileNotFoundError, KeyError) as exc:
                            if kind != "ParticleSystemRenderer":
                                raise
                            errors.append(f"{go.m_Name}: {exc}")
            if kind in ("Transform", "RectTransform"):
                for child in ref.read().m_Children:
                    visit(child.read().m_GameObject)

    visit(root)
    states = list(materials.values())
    return (
        dict(nativeRenderState=states, stencilReview=any(m["stencilReview"] for m in states)),
        dict(
            components=components,
            clips=clips,
            errors=errors,
            animationReview=bool(components or clips or errors),
        ),
    )


def audit(paths, items, folder, animation_root=None):
    import UnityPy

    env = UnityPy.load(*map(str, paths))
    roots = {path: ptr for path, ptr in env.container.items() if path.lower().endswith(".prefab")}
    native, animated, shaders, cache = {}, {}, {}, {}
    for item in items:
        key = item["id"]
        root = roots[item["sourcePrefab"]]
        native[key], animated[key] = inspect_prefab(root, shaders)
        if animation_root is not None:
            from .animations import prepare

            result = prepare(root, item, animation_root, cache)
            if result:
                animated[key].update(animationReview=True, prepared=result)
    dump(folder / "native-audit.json", dict(items=native))
    dump(folder / "animation-audit.json", dict(items=animated))
