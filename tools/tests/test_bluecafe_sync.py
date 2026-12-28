"""Offline CLI, verification, and atomic publication regression tests."""

import hashlib
import io
import json
import sys
import tempfile
import unittest
import zipfile
import zlib
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import Mock, patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bluecafe_sync import parser
from sync_lib.animation_clips import Node, animator_values, bake, idle
from sync_lib.animations import bursts, frames, prepare, scroll
from sync_lib.audit import clip_data, stencil
from sync_lib.bundles import Bundles, closure, externals
from sync_lib.discovery import diff
from sync_lib.install import mark_missing_builtins, extract_animations, install, merge, reachable, sync
from sync_lib.sources import ROOT, Remote, check_range, dump, sha, valid_global
from sync_lib.verify import hashes, mesh, png, read_catalog, resources, strict, verify


class DiscoveryTests(unittest.TestCase):
    def test_builtin_exception_is_opt_in_and_excludes_other_missing_files(self):
        background = dict(id="3303", available=False, availability="missing-dependency",
                          error="File unity default resources not found in /private/cache")
        broken = dict(background, id="7", error="File table.bundle not found in /private/cache")
        self.assertEqual(mark_missing_builtins([background, broken], False), [])
        self.assertEqual(mark_missing_builtins([background, broken], True), ["3303"])
        self.assertEqual(background["availability"], "missing-unity-builtin")
        self.assertFalse(background["available"])
        self.assertNotIn("/private", background["error"])
        self.assertEqual(broken["availability"], "missing-dependency")


    def test_partition_by_prefab_not_release_flag(self):
        rows = {str(i): {"Icon": f"my_{i}", "IsReleased": [True, False]} for i in range(1, 6)}
        before = [{"id": "1", "available": True}, {"id": "2", "available": False}]
        rows["5"].update(Icon="my_wall_1x20", SubCategory="Wallpaper")
        indexes = {
            "global": {"my_2": ["g"]},
            "jp": {"my_2": ["j"], "my_3": ["k"], "my_wall_right_1x20": ["w"]},
        }
        matches, report = diff(rows, before, indexes)
        self.assertEqual(
            report["counts"], dict(alreadyAvailable=1, newGlobal=1, newJP=2, unavailable=1)
        )
        self.assertEqual(report["unavailable"], ["4"])
        self.assertEqual(matches["2"][0], "global")
        self.assertEqual(matches["5"][1], "my_wall_right_1x20")

    def test_addressables_cycle_and_missing_key(self):
        def loc(name, key):
            return Obj(primary_key=name, internal_id="folder/" + name, dependency_key=key)

        a, b, c = loc("a.prefab", 1), loc("b.bundle", 2), loc("c.bundle", 1)
        deps = {1: [b], 2: [c]}
        self.assertEqual(closure(Obj(locate=deps.get), [a]), ["b.bundle", "c.bundle"])
        deps.pop(2)
        with self.assertRaises(ValueError):
            closure(Obj(locate=deps.get), [a])

    def test_binary_addressables_dependencies(self):
        def loc(name):
            return Obj(primary_key=name, internal_id=name, dependency_key=None, dependencies=[])

        root, mesh, shared = map(loc, ("root.prefab", "mesh.bundle", "shared.bundle"))
        root.dependencies.append(mesh)
        mesh.dependencies.extend([root, shared])
        self.assertEqual(closure(Obj(), [root]), ["mesh.bundle", "shared.bundle"])

    def test_external_cabs(self):
        refs = [Obj(path="archive:/CAB-Foo/CAB-Foo"), Obj(path="Library/unity default resources")]
        self.assertEqual(externals(Obj(m_Externals=refs)), {"cab-foo"})
        graph = {
            "root": ["common"],
            "common": ["effect"],
            "effect": ["common", "character"],
            "character": [],
        }
        self.assertEqual(reachable(graph, ["root"]), sorted(graph))

    def test_animation_and_stencil(self):
        clip = Obj(
            m_Name="water",
            m_SampleRate=30,
            m_FloatCurves=[Obj(path="a", attribute="material._MainTex_ST.x")],
            m_ClipBindingConstant=Obj(
                genericBindings=[Obj(path=1, typeID=23, attribute=123, customType=0)]
            ),
        )
        result = clip_data(clip)
        self.assertEqual(len(result["materialOrUV"]), 1)
        self.assertEqual(result["rendererBindings"][0]["attribute"], 123)
        self.assertTrue(stencil({"_StencilIndex": 4}))
        self.assertTrue(stencil({"_StencilComp": 3}))
        self.assertFalse(stencil({"_Stencil": 0, "_StencilComp": 8, "_StencilOp": 0}))


class AnimationTests(unittest.TestCase):
    def test_cli_defaults(self):
        args = ["sync", "--out", "pack"]
        self.assertTrue(parser().parse_args(args).with_animations)
        self.assertFalse(parser().parse_args(args + ["--no-animations"]).with_animations)

    def test_native_curve_bursts_and_scroll(self):
        keys = [Obj(time=0, value=0), Obj(time=1, value=1)]
        curve = Obj(minMaxState=1, maxCurve=Obj(m_Curve=keys), scalar=0.5)
        uv = Obj(
            enabled=True,
            mode=0,
            animationType=0,
            timeMode=0,
            cycles=1,
            startFrame=Obj(minMaxState=0, scalar=0.25),
            frameOverTime=curve,
        )
        self.assertEqual(frames(uv), [dict(time=0, value=0.25), dict(time=1, value=0.75)])
        curve.minMaxState = 3
        with self.assertRaises(ValueError):
            frames(uv)
        burst = Obj(
            probability=1,
            countCurve=Obj(scalar=1, minMaxState=0),
            cycleCount=0,
            repeatInterval=0.5,
            time=0.25,
        )
        self.assertEqual(bursts(Obj(m_Bursts=[burst]), 2), [0.25, 0.75, 1.25, 1.75])
        self.assertEqual(scroll({"_Mask_Speed_Y": 1.5}), ("Mask", 0, 1.5))

    def test_legacy_hierarchy_and_duplicate_mesh_names(self):
        import numpy as np

        def pose(x):
            return (np.array([x, 0, 0]), np.array([0, 0, 0, 1]), np.ones(3))

        def key(t, x):
            slope = Obj(x=0, y=0, z=0)
            return Obj(
                time=t, value=Obj(x=x, y=0, z=0), inSlope=slope, outSlope=slope, weightedMode=0
            )

        curve = Obj(path="mesh", curve=Obj(m_Curve=[key(0, 1), key(1, 3)]))
        clip = Obj(
            m_SampleRate=2,
            m_PositionCurves=[curve],
            m_RotationCurves=[],
            m_ScaleCurves=[],
            m_EulerCurves=[],
            m_FloatCurves=[],
            m_PPtrCurves=[],
        )
        component = Obj(m_PlayAutomatically=True, m_Animation=Obj(read=lambda: clip), m_WrapMode=2)
        origin = Node("root", None, pose(10), pose(10), {})
        part = Node("root/mesh", origin, pose(1), pose(11), {})
        other = Node("other/mesh", None, pose(5), pose(5), {})
        selected, loop = idle(component)
        batch, duration, fps = bake(
            selected, origin, {0: origin, 1: part, 2: other}, [other, part], set()
        )
        self.assertEqual((duration, fps, loop), (1, 2, True))
        self.assertEqual([t["partIndex"] for t in batch], [1])
        self.assertEqual([k["value"][0] for k in batch[0]["positionKeys"]], [11, 12, 13])

    def test_animator_stream_dense_and_constant_bindings(self):
        import numpy as np

        words = np.array([0, 1, 0, 0, 0, 0x3F800000, 0x40000000], dtype=np.uint32)
        raw = Obj(
            m_StreamedClip=Obj(data=words, curveCount=1),
            m_DenseClip=Obj(
                m_CurveCount=1, m_FrameCount=2, m_SampleArray=[3, 5], m_SampleRate=1, m_BeginTime=0
            ),
            m_ConstantClip=Obj(data=[7]),
        )
        clip = Obj(
            m_MuscleClip=Obj(m_Clip=Obj(data=raw), m_StartTime=0),
            m_ClipBindingConstant=Obj(
                genericBindings=[Obj(typeID=4, attribute=1, path=zlib.crc32(b"mesh"))]
            ),
        )
        values = animator_values(clip, ["mesh"], np.array([0, 0.5, 1]), set())
        self.assertEqual(values["mesh", 0].tolist(), [[2, 3, 7], [2.5, 4, 7], [3, 5, 7]])


class TransportTests(unittest.TestCase):
    def test_exact_range(self):
        r = Obj(headers={"cOnTeNt-rAnGe": "bytes 2-4/5"}, content=b"abc", status_code=206)
        self.assertEqual(check_range(r, 2, 5), 5)
        self.assertEqual(check_range(r, -3, None), 5)
        for span in [(2, 5, 6), (1, 4, 5), (2, 4, 5)]:
            with self.assertRaises(ValueError):
                check_range(r, *span)
        r.status_code = 200
        with self.assertRaises(ValueError):
            check_range(r, 2, 5)
        r.status_code, r.content = 206, b"a"
        with self.assertRaises(ValueError):
            check_range(r, 2, 5)

    def test_zip_ranges_and_corruption(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("folder/test.bundle", b"original")

        def read(data):
            with patch(
                "sync_lib.sources.request",
                side_effect=lambda url, span: Obj(content=data[span[0] : span[1]]),
            ):
                remote = Remote("https://test", len(data))
                with zipfile.ZipFile(remote) as z:
                    return z.read("folder/test.bundle")

        self.assertEqual(read(buf.getvalue()), b"original")
        with self.assertRaises(zipfile.BadZipFile):
            read(buf.getvalue().replace(b"original", b"tampered"))

    def test_md5_and_size(self):
        entry = dict(resource_size=3, resource_hash=hashlib.md5(b"abc").hexdigest())
        self.assertTrue(valid_global(b"abc", entry))
        self.assertFalse(valid_global(b"abd", entry))
        entry["resource_size"] = 4
        self.assertFalse(valid_global(b"abc", entry))


class PackTests(unittest.TestCase):
    def setUp(self):
        parent = ROOT / ".cache/sync-anim-test"
        if not parent.exists():
            parent.mkdir(parents=True)
            self.addCleanup(parent.rmdir)
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)
        self.base = self.work / "base"
        self.out = self.work / "out"
        self.geometry = dict(
            vertices=[0, 0, 0, 1, 0, 0, 0, 1, 0], submeshes=[dict(triangles=[0, 1, 2])]
        )
        self.part = dict(
            meshJsonPath="Assets/BlueCafe/Content/a.mesh.json",
            position=[0, 0, 0],
            rotation=[0, 0, 0, 1],
            scale=[1, 1, 1],
            materials=[dict(texturePath="a.png", color=[1] * 4)],
        )
        self.item = dict(
            id="1",
            name="fixture",
            placement="floor",
            width=1,
            depth=1,
            height=1,
            available=True,
            parts=[self.part],
        )
        self.catalog = dict(
            version=1, gridUnit=0.6, items=[self.item], supplements=[{"existing": True}]
        )
        dump(self.base / "a.mesh.json", self.geometry)
        Image.new("RGB", (2, 2)).save(self.base / "a.png")
        dump(self.base / "catalog.json", self.catalog)
        (self.base / "keep.meta").write_bytes(b"unchanged")

    def build(self, stage, generation):
        return [dict(self.item, id="2")], [dict(region="jp")]

    def test_atomic_merge_and_hash_recheck(self):
        before = hashes(self.base)
        result = install(self.out, self.base, deepcopy(self.catalog), self.build)
        self.assertEqual(result["added"], ["2"])
        after = read_catalog(self.out)
        self.assertEqual(after["items"][0], self.item)
        self.assertEqual(after["supplements"][0], {"existing": True})
        self.assertEqual(before, hashes(self.base))
        for name, digest in before.items():
            if name != "catalog.json":
                self.assertEqual(sha((self.out / name).read_bytes()), digest)
        (self.out / "keep.meta").write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            verify(self.out)

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux renameat2")
    def test_in_place(self):
        install(self.base, self.base, deepcopy(self.catalog), self.build, True)
        self.assertEqual(verify(self.base)["available"], 2)
        self.assertEqual(list(self.work.iterdir()), [self.base])

    def test_no_partial_publish(self):
        before = hashes(self.base)

        def corrupt(stage, generation):
            (stage / "keep.meta").write_bytes(b"changed")
            return self.build(stage, generation)

        with self.assertRaisesRegex(ValueError, "Changed baseline"):
            install(self.out, self.base, deepcopy(self.catalog), corrupt)

        def invalid(stage, generation):
            return [dict(self.item, id="2", width=0)], []

        with self.assertRaises(ValueError):
            install(self.base, self.base, deepcopy(self.catalog), invalid, True)
        self.assertEqual(before, hashes(self.base))
        self.assertFalse(self.out.exists())

    def test_only_unavailable_can_be_replaced(self):
        with self.assertRaises(ValueError):
            merge(self.catalog, [self.item])
        self.catalog["items"] = [dict(self.item, available=False)]
        merge(self.catalog, [self.item])
        self.assertEqual(self.catalog["items"], [self.item])

    def test_reject_schema(self):
        for change in (
            dict(version=1.0),
            dict(gridUnit=True),
            dict(items=[self.item, self.item]),
            dict(items=[dict(self.item, width=0)]),
            dict(items=[dict(self.item, available=1)]),
            dict(items=[dict(self.item, bounds=dict(min=[2, 1, 0], max=[1, 1, 0]))]),
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                resources(dict(self.catalog, **change))
        for change in (
            dict(rotation=[0] * 4),
            dict(scale=[1, 0, 1]),
            dict(position=[0, 0, float("inf")]),
            dict(materials=[{}]),
            dict(materials=[dict(color=[1] * 4, textureOffset=[0])]),
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                resources(
                    dict(self.catalog, items=[dict(self.item, parts=[dict(self.part, **change)])])
                )

    def test_duplicate_key_and_invalid_numbers(self):
        for data in [
            b'{"x":1,"x":2}',
            b'{"x":NaN}',
            b'{"x":1e999}',
            b'{"x":' + b"[" * 70 + b"]" * 70 + b"}",
        ]:
            with self.assertRaises(ValueError):
                strict(data)

    def test_bad_mesh(self):
        for change in (
            dict(vertices=[1, 2]),
            dict(normals=[0] * 8),
            dict(uv=[1e40] * 6),
            dict(submeshes=[]),
            *[
                dict(submeshes=[dict(triangles=t)])
                for t in ([0, 1, 3], [0, 1], [0, 1, True], [0, 1, 2.0])
            ],
        ):
            with self.assertRaises(ValueError):
                mesh(json.dumps(dict(self.geometry, **change)).encode())

    def test_bad_png(self):
        data = (self.base / "a.png").read_bytes()
        for broken in [data[:-1], data + b"extra", data[:45] + bytes([data[45] ^ 1]) + data[46:]]:
            with self.assertRaises(ValueError):
                png(broken)

    def test_traversal_and_links(self):
        for name in ["../x", "/abs", "a//b", "./x", "C:/a", "a\\b", "Assets/BlueCafe/Content/../x"]:
            with self.assertRaises(ValueError):
                resources(dict(self.catalog, items=[dict(self.item, thumbnailPath=name)]))
        (self.base / "alias").symlink_to(self.base / "a.png")
        with self.assertRaisesRegex(ValueError, "Symlink"):
            verify(self.base)
        (self.work / "link").symlink_to(self.base)
        with self.assertRaisesRegex(ValueError, "Symlink"):
            verify(self.work / "link")

    def test_dry_run_and_filter(self):
        before = hashes(self.base)
        args = parser().parse_args(
            [
                "sync",
                "--out",
                str(self.out),
                "--base-pack",
                str(self.base),
                "--ids",
                "3,2",
                "--limit",
                "1",
                "--dry-run",
            ]
        )
        discovery = Obj(
            metadata={"2": {}, "3": {}},
            matches={"3": None, "2": None},
            report={"unavailable": [], "counts": {}},
        )
        with patch("sync_lib.install.install") as commit:
            result = sync(args, Mock(return_value=discovery))
            commit.assert_not_called()
        self.assertEqual(result["selected"], ["2"])
        self.assertFalse(self.out.exists())
        self.assertEqual(hashes(self.base), before)

    def test_reject_overlap(self):
        args = parser().parse_args(
            ["sync", "--out", str(self.base / "nested"), "--base-pack", str(self.base)]
        )
        with self.assertRaisesRegex(ValueError, "overlap"):
            sync(args, Mock())

    def animation(self):
        self.item.update(animationPath="Animations/1.anim.json", sourcePrefab="x.prefab")
        dump(self.base / "catalog.json", self.catalog)
        screen = dict(
            name="screen",
            nodePath="root/screen",
            texturePath="a.png",
            blendMode="alpha",
            localPosition=[0] * 3,
            localRotation=[0, 0, 0, 1],
            localScale=[1] * 3,
            tilesX=4,
            tilesY=8,
            sortingOrder=-1,
            duration=2,
            startDelay=0,
            lifetime=1,
            cycles=1,
            loop=True,
            stepScroll=False,
            burstTimes=[0, 1],
            frameCurve=[dict(time=0, value=0), dict(time=1, value=1)],
            scrollSpeedU=0,
            scrollSpeedV=1.5,
            color=[1] * 4,
            size=[1, 1],
        )
        transform = dict(nodePath="root", partIndex=0, positionKeys=[dict(time=0, value=[0] * 3)])
        return dict(
            version=1,
            itemId="1",
            sourcePrefab="x.prefab",
            status="available",
            duration=2,
            fps=30,
            loop=True,
            screenTracks=[screen],
            transformTracks=[transform],
        )

    def test_animation_identity_schema_and_types(self):
        data = self.animation()
        path = self.base / self.item["animationPath"]
        for change in (
            dict(itemId="2"),
            dict(sourcePrefab="other"),
            dict(version=1.0),
            dict(status="unknown"),
            dict(fps=1e40),
            dict(duration=1e-50),
            dict(loop=1),
            dict(typo=True),
            dict(missingDependencies=["missing"]),
            dict(unsupportedReasons=[False]),
            dict(screenTracks=None),
            dict(screenTracks=[], transformTracks=[]),
        ):
            dump(path, dict(data, **change))
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify(self.base)
        path.write_text('{"version":1,' + json.dumps(data)[1:])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            verify(self.base)
        path.write_bytes(b" " * (8 * 1024 * 1024 + 1))
        with self.assertRaisesRegex(ValueError, "8 MiB"):
            verify(self.base)

    def test_animation_screen_constraints(self):
        data = self.animation()
        path = self.base / self.item["animationPath"]
        screen = data["screenTracks"][0]
        for change in (
            dict(name=" "),
            dict(localScale=[0, 1, 1]),
            dict(localPosition=[0]),
            dict(localRotation=[1] * 4),
            dict(size=[-1, 1]),
            dict(color=[1, 1, 1, True]),
            dict(tilesX=2**30),
            dict(tilesY=1.0),
            dict(sortingOrder=2**31),
            dict(stepScroll=1),
            dict(lifetime=0),
            dict(cycles=0),
            dict(startDelay=-1),
            dict(scrollSpeedV=1e40),
            dict(burstTimes=[1, 1.000000001]),
            dict(burstTimes=[3]),
            dict(frameCurve=[dict(time=0, value=2)]),
            dict(frameCurve=[dict(time=-1, value=0)]),
            dict(frameCurve=[dict(time=0, value=0, slope=1)]),
        ):
            dump(path, dict(data, screenTracks=[dict(screen, **change)]))
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify(self.base)
        for key in screen:
            dump(path, dict(data, screenTracks=[{k: v for k, v in screen.items() if k != key}]))
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify(self.base)

    def test_animation_transform_constraints(self):
        data = self.animation()
        track = data["transformTracks"][0]
        for tracks in (
            [track, track],
            [dict(track, partIndex=1)],
            [dict(track, partIndex=False)],
            [dict(track, positionKeys=[])],
            [dict(track, scaleKeys=None)],
            [dict(track, rotationKeys=[dict(time=1, value=[0] * 4)])],
            [dict(track, positionKeys=[dict(time=3, value=[1] * 3)])],
            [dict(track, scaleKeys=[dict(time=1, value=[1, 2])])],
        ):
            dump(self.base / self.item["animationPath"], dict(data, transformTracks=tracks))
            with self.subTest(tracks=tracks), self.assertRaises(ValueError):
                verify(self.base)

    def test_animation_paths_textures_and_implicit_sidecar(self):
        data = self.animation()
        path = self.base / self.item["animationPath"]
        dump(path, data)
        self.assertEqual(verify(self.base)["animationTextures"], 1)
        for name in ("../outside", "/abs", "missing", None):
            self.item["animationPath"] = name
            dump(self.base / "catalog.json", self.catalog)
            with self.assertRaises(ValueError):
                verify(self.base)
        self.item.pop("animationPath")
        dump(self.base / "catalog.json", self.catalog)
        fingerprint = verify(self.base)["fingerprint"]
        data["screenTracks"][0]["texturePath"] = "sheet.png"
        Image.new("RGB", (1, 2)).save(self.base / "sheet.png")
        dump(path, data)
        self.assertNotEqual(verify(self.base)["fingerprint"], fingerprint)
        (self.base / "sheet.png").write_bytes(b"corrupt")
        for value in ["sheet.png", "absent.png", "../a.png", "a//b", "C:/a"]:
            data["screenTracks"][0]["texturePath"] = value
            dump(path, data)
            with self.assertRaises(ValueError):
                verify(self.base)

    def test_animation_diagnostics_keep_static_furniture(self):
        data = self.animation()
        for status in ("partial", "missing_dependency", "unsupported"):
            data.update(status=status, missingDependencies=["CAB-a:1"])
            if status != "partial":
                data.update(screenTracks=[], transformTracks=[], duration=0)
            dump(self.base / self.item["animationPath"], data)
            result = verify(self.base)
            self.assertEqual(result["animationStatuses"], {status: 1})
            self.assertEqual(result["available"], 1)

    def test_particle_extraction_and_missing_material(self):
        import numpy as np

        asset = Obj(name="CAB-a", parent=Obj(name="x.bundle"))

        def ptr(key, value):
            return Obj(
                path_id=key,
                file_id=0,
                assetsfile=asset,
                read=Mock(return_value=value),
                deref=lambda: Obj(path_id=key, assets_file=asset),
            )

        def scalar(v):
            return Obj(scalar=v, minMaxState=0)

        tex = ptr(3, Obj(image=Image.new("RGB", (2, 2))))
        props = Obj(
            m_TexEnvs=[("_Texture", Obj(m_Texture=tex))],
            m_Floats=[("_Step_Scroll_Use", 1), ("_Dis_Speed_Y", -1.84)],
        )
        mat = ptr(
            2,
            Obj(
                m_Name="glitch",
                m_SavedProperties=props,
                m_Shader=ptr(4, Obj(m_Name="AlphaBlend_Add")),
            ),
        )
        initial = Obj(
            rotation3D=False,
            startSpeed=scalar(0),
            startSize=scalar(1),
            size3D=True,
            startSizeY=scalar(2),
            startLifetime=scalar(1),
            startRotation=scalar(0),
            startColor=Obj(minMaxState=0, maxColor=Obj(r=1, g=1, b=1, a=0.5)),
        )
        burst = Obj(probability=1, countCurve=scalar(1), time=0, cycleCount=2, repeatInterval=0.5)
        emission = Obj(
            enabled=True, m_Bursts=[burst], rateOverTime=scalar(0), rateOverDistance=scalar(0)
        )
        uv = Obj(
            enabled=True,
            tilesX=4,
            tilesY=8,
            cycles=1,
            startFrame=scalar(0),
            frameOverTime=scalar(0.25),
            mode=0,
            timeMode=0,
            animationType=0,
            fps=30,
        )
        particle = Obj(
            playOnAwake=True,
            looping=True,
            lengthInSec=2,
            startDelay=scalar(0.25),
            prewarm=False,
            UVModule=uv,
            InitialModule=initial,
            EmissionModule=emission,
            simulationSpeed=1,
        )
        renderer = Obj(
            m_Materials=[mat], m_Enabled=True, m_RenderMode=0, m_RenderAlignment=2, m_SortingOrder=3
        )
        node = Obj(
            path="root/screen",
            pose=(np.zeros(3), np.array([0, 0, 0, 1]), np.ones(3)),
            components=dict(ParticleSystem=particle, ParticleSystemRenderer=renderer),
        )
        with patch("sync_lib.animations.hierarchy", return_value=({1: node}, [])):
            self.item.update(sourcePrefab="x.prefab")
            prepare(ptr(1, None), self.item, self.base, {})
            dump(self.base / "catalog.json", self.catalog)
            self.assertEqual(verify(self.base)["animationTextures"], 1)
            data = strict((self.base / self.item["animationPath"]).read_bytes())
            t = data["screenTracks"][0]
            self.assertEqual(
                (t["tilesX"], t["tilesY"], t["burstTimes"], t["startDelay"]), (4, 8, [0, 0.5], 0.25)
            )
            self.assertEqual(
                (t["stepScroll"], t["scrollSpeedV"], t["blendMode"]), (True, -1.84, "additive")
            )
            mat.read.side_effect = FileNotFoundError()
            other = dict(self.item, id="2")
            result = prepare(ptr(1, None), other, self.base, {})
            self.assertEqual(result["status"], "missing_dependency")
            self.assertTrue(other["available"])

    def test_offline_animation_publish_and_refuse_overwrite(self):
        self.item["sourcePrefab"] = "x.prefab"
        dump(self.base / "catalog.json", self.catalog)
        before = hashes(self.base)
        bundle = self.work / "x.bundle"
        bundle.write_bytes(b"cached prefab")
        source = Obj(name="CAB-1", parent=Obj(name=bundle.name))
        ptr = Obj(deref=lambda: Obj(assets_file=source, path_id=123))
        node = Obj(path="root", components={"PlayableDirector": Obj()})
        args = parser().parse_args(
            [
                "extract-animations",
                "--pack",
                str(self.base),
                "--out",
                str(self.out),
                "--bundles",
                str(bundle),
                "--ids",
                "1",
            ]
        )
        with (
            patch("UnityPy.load", return_value=Obj(container={"x.prefab": ptr})),
            patch("sync_lib.animations.hierarchy", return_value=({1: node}, [])),
        ):
            result = extract_animations(args)
            self.assertEqual(result["animationStatuses"], {"unsupported": 1})
            self.assertEqual(result["animationsAdded"], ["1"])
            self.assertEqual(
                read_catalog(self.out)["items"][0]["animationPath"], "Animations/1.anim.json"
            )
            self.assertTrue(verify(self.out)["manifestVerified"])
            self.assertEqual(hashes(self.base), before)
            args.pack, args.out = self.out, self.work / "again"
            with self.assertRaisesRegex(ValueError, "already declared"):
                extract_animations(args)
            self.assertFalse(args.out.exists())

    def test_unresolved_bundle_references_are_recorded(self):
        source = {"region": "global", "sourceCatalog": "offline", "manifest": {"sha256": "local"}}
        store = Bundles(source, {})
        asset = Obj(name="CAB-primary", externals=[Obj(path="archive:/CAB-optional")])
        with (
            patch.object(store, "fetch", return_value=[Path("x.bundle")]),
            patch("UnityPy.load", return_value=Obj(assets=[asset])),
        ):
            missing = {}
            graph = store.resolve(["x.bundle"], [], unresolved=missing)
            self.assertEqual(missing, {"x.bundle": ["cab-optional"]})
            self.assertEqual(graph, {"x.bundle": []})
            with self.assertRaisesRegex(ValueError, "Unresolved"):
                store.resolve(["x.bundle"], [])

    def test_cached_jp_rechecks_sha_crc(self):
        source = dict(
            region="jp",
            sourceCatalog="https://test/catalog",
            manifest=dict(sha256="123"),
            release="1.0",
            patchVersion=5,
        )
        name = "original.bundle"
        store = Bundles(source, {name: ({"PackName": "p.zip"}, {"Name": name, "Size": 3})})
        store.folder = self.work
        store.store(name, b"abc", zipCrc32=zlib.crc32(b"abc"))
        store.records.clear()
        with patch.object(store, "get_jp") as download:
            store.fetch([name])
            download.assert_not_called()
            store.records.clear()
            store.path(name).write_bytes(b"xyz")
            store.fetch([name])
            download.assert_called_once()


if __name__ == "__main__":
    unittest.main()
