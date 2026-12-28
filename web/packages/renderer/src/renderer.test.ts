import { describe, it, expect } from "vitest";
import { CafeScene } from "./index.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import type { Catalog, Position } from "@bluecafe/core";
import {
  convertMesh,
  reflectPosition,
  reflectRotation,
  BakedMaterial,
  Resources,
} from "./resources.js";
import type { MeshData } from "./resources.js";
import { applySurface, isFramingHelper, profile } from "./surfaces.js";
import {
  AnimationPlayer,
  particleAges,
  concurrentBursts,
  frameAt,
} from "./animation.js";
import type { AnimationData, ScreenTrack } from "./animation.js";
import {
  GeometryBuilder,
  nativeMatrix,
  readTriangles,
  extractSkirt,
  buildSkirt,
  polygonTriangles,
  clipTriangle,
  fitWall,
} from "./geometry.js";
const root = resolve(import.meta.dirname, "../../../..");
const path = resolve(root, "Assets/BlueCafe/Content/catalog.json");
const real = !process.env.BLUECAFE_PORTABLE && existsSync(path);
const catalog = (real ? JSON.parse(readFileSync(path, "utf8")) : null) as Catalog;
const item = (id: string) => catalog.items.find((i) => i.id === id)!;
const load = (id: string) => {
  const i = item(id),
    p = i.parts![0],
    data = JSON.parse(
      readFileSync(resolve(root, p.meshJsonPath), "utf8"),
    ) as MeshData;
  return { i, p, data, g: convertMesh(data) };
};
const rectangle = (
  x0: number,
  z0: number,
  x1: number,
  z1: number,
): Position[] => [
  { x: x0, y: 0, z: z0 },
  { x: x1, y: 0, z: z0 },
  { x: x1, y: 0, z: z1 },
  { x: x0, y: 0, z: z1 },
];
describe("Original asset coordinates and materials", () => {
  it.skipIf(!real)("reflects native positions, quaternions, and index winding without a negative root scale", () => {
    const { data, g } = load("207307"),
      p = g.getAttribute("position");
    expect(p.getZ(3)).toBeCloseTo(-data.vertices[11], 5);
    expect(Array.from(g.index!.array.slice(0, 3))).toEqual([
      data.submeshes[0].triangles[0],
      data.submeshes[0].triangles[2],
      data.submeshes[0].triangles[1],
    ]);
    const source = new THREE.Vector3(0.2, 1, 3),
      q = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI / 2,
      );
    const actual = reflectPosition(source.toArray()).applyQuaternion(
      reflectRotation(q.toArray()),
    );
    const expected = source.clone().applyQuaternion(q);
    expected.z *= -1;
    expect(actual.distanceTo(expected)).toBeLessThan(1e-9);
    g.dispose();
  });
  it("matches Original normalized tint and retains raw HDR values as an explicit option", () => {
    const m = new BakedMaterial(null, {
      color: [1.498, 0.749, 0.3745, 1],
      cutoff: 0.5,
    });
    expect(m.uniforms.tint.value.toArray()).toEqual([1, 0.5, 0.25, 1]);
    expect(m.uniforms.useAlpha.value).toBe(0);
    m.setRawTint(true);
    expect(m.uniforms.tint.value.x).toBe(1.498);
    expect(m.uniforms.cutoff.value).toBe(0.5);
    m.dispose();
  });
  it.skipIf(!real)("uses exact audited prefab and material identities for portals", () => {
    for (const id of [
      "26305",
      "26306",
      "210394",
      "22116",
      "19212",
      "23309",
      "23302",
      "15300",
      "22309",
      "18304",
      "23304",
      "23112",
    ]) {
      const i = item(id),
        p = profile(i);
      expect(p, id).toBeDefined();
      expect(profile({ ...i, sourcePrefab: "wrong" })).toBeUndefined();
      const mask = i.parts!.find((part) =>
        part.materials.some((m) => m.name === p!.cover),
      )!;
      expect(isFramingHelper(i, mask)).toBe(true);
      const m = new BakedMaterial(null);
      expect(
        applySurface(
          i,
          mask.materials.find((m) => m.name === p!.cover)!,
          m,
        ),
      ).toBe(1974);
      expect(m.stencilRef).toBe(4);
      expect(m.stencilFunc).toBe(THREE.GreaterEqualStencilFunc);
      expect(m.stencilZPass).toBe(THREE.ReplaceStencilOp);
      expect(m.colorWrite).toBe(false);
      expect(m.depthTest).toBe(false);
      m.dispose();
    }
  });
  it.skipIf(!real)("keeps wallpaper behind hole stencil and Odyssey body/head queues distinct", () => {
    const i = item("26305"),
      states = new Map<string, [number, BakedMaterial]>();
    for (const p of i.parts!)
      for (const spec of p.materials) {
        const m = new BakedMaterial(null, spec);
        states.set(spec.name, [applySurface(i, spec, m), m]);
      }
    expect(states.get("my_odyssey_01_wallacc_01_hole")![0]).toBe(1979);
    expect(states.get("my_odyssey_01_wallacc_01_out")![0]).toBe(1984);
    expect(states.get("my_odyssey_01_wallacc_01_jellyfish_body")![0]).toBe(
      2900,
    );
    expect(states.get("my_odyssey_01_wallacc_01_jellyfish_head")![0]).toBe(
      3000,
    );
    expect(
      states.get("my_odyssey_01_wallacc_01_jellyfish_head")![1].stencilRef,
    ).toBe(4);
    for (const [, m] of states.values()) m.dispose();
  });
});
describe.skipIf(!real)("Derived original floor and wall geometry", () => {
  it("retains the complete 12209 skirt on all four shifted enclosure edges", () => {
    const { i, p, g } = load("12209"),
      matrix = new THREE.Matrix4()
        .makeRotationY(Math.PI / 2)
        .multiply(nativeMatrix(p)),
      triangles = readTriangles(g, matrix),
      b = i.bounds!,
      width = b.max[2] - b.min[2],
      depth = b.max[0] - b.min[0],
      skirt = extractSkirt(
        triangles,
        new THREE.Vector3(b.min[2], 0, -b.max[0]),
        width,
        depth,
        true,
      );
    expect(skirt).not.toBeNull();
    const out = buildSkirt(
      skirt!.strips,
      [
        { side: 0, origin: new THREE.Vector3(2, 0, 3), from: 0, to: 4.8 },
        { side: 1, origin: new THREE.Vector3(2, 0, 7.8), from: 0, to: 6 },
        { side: 2, origin: new THREE.Vector3(8, 0, 7.8), from: 0, to: 4.8 },
        { side: 3, origin: new THREE.Vector3(8, 0, 3), from: 0, to: 6 },
      ],
      width,
      depth,
      g.groups.length,
      true,
    )!;
    expect(out.boundingBox!.min.x).toBeCloseTo(2);
    expect(out.boundingBox!.max.x).toBeCloseTo(8);
    expect(out.boundingBox!.min.z).toBeCloseTo(-7.8);
    expect(out.boundingBox!.max.z).toBeCloseTo(-3);
    expect(out.boundingBox!.min.y).toBeLessThan(-0.01);
    g.dispose();
    out.dispose();
  });
  it("clips a concave polygon and excludes selected floor coverage without filling the notch", () => {
    const { g, p } = load("12209"),
      triangles = readTriangles(
        g,
        new THREE.Matrix4()
          .makeRotationY(Math.PI / 2)
          .multiply(nativeMatrix(p)),
      );
    const include = polygonTriangles([
        { x: -1, y: 0, z: -1 },
        { x: 1, y: 0, z: -1 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        { x: -1, y: 0, z: 1 },
      ]),
      exclude = polygonTriangles(rectangle(-1, -1, -0.6, 1));
    const builder = new GeometryBuilder(g.groups.length);
    for (const t of triangles)
      for (const piece of clipTriangle(t.v, include, exclude))
        builder.add(t.sub, piece);
    const out = builder.build()!;
    const v = out.getAttribute("position");
    for (let n = 0; n < v.count; n++) {
      const x = v.getX(n),
        z = -v.getZ(n);
      expect(x < 0.0001 || z < 0.0001).toBe(true);
      expect(x).toBeGreaterThanOrEqual(-0.60001);
    }
    expect(out.getAttribute("uv").count).toBe(v.count);
    out.dispose();
    g.dispose();
  });
  it("fits original wallpaper to 6m and leaves an opening without scaling trim", () => {
    const i = catalog.items.find(
        (i) =>
          i.placement === "wallpaper" &&
          i.available &&
          i.bounds &&
          i.parts?.length,
      )!,
      p = i.parts![0],
      g = convertMesh(
        JSON.parse(readFileSync(resolve(root, p.meshJsonPath), "utf8")),
      ),
      b = i.bounds!;
    const out = fitWall(g, p, b.min[1], b.max[1], 6, b.min[2], b.max[2], [
      [b.min[1], 1],
      [3, 6],
    ])!;
    expect(out.boundingBox!.max.y).toBeCloseTo(6);
    const v = out.getAttribute("position");
    for (let n = 0; n < v.count; n++)
      expect(v.getY(n) <= 1.00001 || v.getY(n) >= 2.99999).toBe(true);
    out.dispose();
    g.dispose();
  });
});
describe("Native animation timing", () => {
  const sidecar = resolve(root, ".cache/sync-anim-test/v2/Animations/26305.anim.json");
  it.skipIf(!real || !existsSync(sidecar))("samples the real jellyfish at deterministic times with reflected transforms and exact loop wrap", () => {
    const data = JSON.parse(readFileSync(sidecar, "utf8")) as AnimationData;
    const parts = item("26305").parts!.map(() => new THREE.Object3D()),
      player = new AnimationPlayer(data, parts);
    player.sample(0);
    const zero = parts[5].position.clone();
    expect(zero.toArray()).toEqual(
      reflectPosition(data.transformTracks[0].positionKeys[0].value).toArray(),
    );
    player.sample(1);
    expect(parts[5].position.distanceTo(zero)).toBeGreaterThan(0.001);
    player.sample(data.duration);
    expect(parts[5].position.distanceTo(zero)).toBeLessThan(1e-9);
  });
  it("includes overlapping particles across cycle seams and honors delay", () => {
    const t = {
      duration: 2,
      lifetime: 3,
      startDelay: 0.5,
      burstTimes: [0, 1],
      loop: true,
    } as ScreenTrack;
    expect(concurrentBursts(t)).toBe(3);
    expect(particleAges(t, 0.4)).toEqual([]);
    expect(particleAges(t, 3)).toEqual([0.5, 2.5, 1.5]);
  });
  it("interpolates the native screen curve and clamps before the first key", () => {
    expect(
      frameAt(
        [
          { time: 0, value: 0 },
          { time: 0.5, value: 0.2 },
          { time: 1, value: 1 },
        ],
        0.75,
      ),
    ).toBeCloseTo(0.6);
    expect(
      frameAt(
        [
          { time: 0.2, value: 0.5 },
          { time: 1, value: 1 },
        ],
        0,
      ),
    ).toBe(0.5);
  });
});
describe("Resource ownership", () => {
  it("releases retired original buffers and materials", async () => {
    const r = new Resources(() => "/unused"),
      g = convertMesh({
        vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        submeshes: [{ triangles: [0, 1, 2] }],
      }),
      m = new BakedMaterial(null);
    r.meshes.set("retired", Promise.resolve(g));
    r.geometries.add(g);
    r.materials.set("retired", Promise.resolve(m));
    r.allMaterials.add(m);
    await r.trim(new Set(), new Set());
    expect(r.geometries.size).toBe(0);
    expect(r.meshes.size).toBe(0);
    expect(r.allMaterials.size).toBe(0);
    expect(r.bytes).toBe(0);
    r.dispose();
  });
});

describe("Camera framing contract", () => {
  it("returns individual world bounds before union and excludes helpers", async () => {
    const scene = new THREE.Scene(),
      cafe = new CafeScene(
        scene,
        { version: 1, gridUnit: 0.6, items: [] },
        () => "/unused",
      );
    await cafe.sync({
      version: 2,
      name: "empty",
      room: { width: 2, depth: 2, wallHeight: 2, grid: 0.6 },
      instances: [],
    });
    const a = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial(),
      ),
      b = a.clone(),
      helper = a.clone();
    a.position.set(-4, 0, 0);
    b.position.set(0, 0, -4);
    helper.position.set(100, 100, 100);
    helper.userData.noFrame = true;
    cafe.root.add(a, b, helper);
    const points = cafe.framingPoints();
    expect(points.length).toBe(24);
    expect(points.some((p) => p.x < -4 && p.z < -4)).toBe(false);
    expect(cafe.framingBounds().max.x).toBe(1);
    cafe.dispose();
    a.geometry.dispose();
    (a.material as THREE.Material).dispose();
  });
});
