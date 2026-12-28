import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import type { Catalog, Layout, Position } from "@bluecafe/core";
import { convertMesh, Resources } from "./resources.js";
import { floorRelation } from "./floor-blocks.js";
import { RoomAssembler } from "./room.js";
const root = resolve(import.meta.dirname, "../../../..");
const path = resolve(root, "Assets/BlueCafe/Content/catalog.json");
const real = !process.env.BLUECAFE_PORTABLE && existsSync(path);
const catalog = (real ? JSON.parse(readFileSync(path, "utf8")) : null) as Catalog;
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
function relation(
  polygon: Position[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
) {
  return floorRelation(
    new THREE.Vector3(x0, 0, z0),
    new THREE.Vector3(x1, 0, z1),
    polygon,
  );
}
async function floor(
  width: number,
  depth: number,
  areas: Layout["areas"] = [],
) {
  const item = catalog.items.find((i) => i.id === "12209")!,
    part = item.parts![0],
    source = convertMesh(
      JSON.parse(readFileSync(resolve(root, part.meshJsonPath), "utf8")),
    ),
    resources = new Resources(() => "/unused"),
    group = new THREE.Group(),
    owned = new Set<THREE.BufferGeometry>(),
    material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  resources.mesh = async () => source;
  const assembler = new RoomAssembler(
    catalog,
    resources,
    async (_item, _part, g, parent) => {
      const mesh = new THREE.Mesh(g, material);
      parent.add(mesh);
      return mesh;
    },
    (g) => owned.add(g),
  );
  await assembler.build(item, group, {
    version: 2,
    name: "Floor reuse",
    room: { width, depth, wallHeight: 4.8, grid: 0.6 },
    instances: [],
    areas,
  });
  group.updateMatrixWorld(true);
  const meshes = group.children.filter(
    (o) => o instanceof THREE.Mesh,
  ) as THREE.Mesh[];
  return {
    group,
    owned,
    meshes,
    blocks: meshes.filter((m) => m.geometry.name.includes("floor block")),
    clipped: meshes.filter((m) =>
      m.geometry.name.includes("clipped floor boundary"),
    ),
    dispose() {
      for (const g of owned) g.dispose();
      source.dispose();
      material.dispose();
      resources.dispose();
    },
  };
}
describe("Conservative floor block classification", () => {
  it("detects a concave notch even when all four block corners are inside", () => {
    const polygon = [
      ...rectangle(-10, -10, 10, 10).slice(0, 3),
      { x: 1, y: 0, z: 10 },
      { x: 1, y: 0, z: -1 },
      { x: -1, y: 0, z: -1 },
      { x: -1, y: 0, z: 10 },
      { x: -10, y: 0, z: 10 },
    ];
    expect(relation(polygon, -3, -3, 3, 3)).toBe(0);
    expect(relation(polygon, -9, -9, -4, -4)).toBe(1);
    expect(relation(polygon, -0.5, 0, 0.5, 4)).toBe(-1);
  });
  it("detects diagonal intersections and polygons wholly inside a block", () => {
    const triangle = [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 0, y: 0, z: 10 },
    ];
    expect(relation(triangle, 4, 4, 8, 8)).toBe(0);
    expect(relation(triangle, 9, 9, 11, 11)).toBe(-1);
    expect(relation(triangle, 1, 1, 2, 2)).toBe(1);
    expect(relation(rectangle(2, 2, 3, 3), 0, 0, 10, 10)).toBe(0);
  });
  it("keeps degenerate projected strips and near-coplanar edges conservative", () => {
    expect(relation(rectangle(0, 0, 10, 10), 5, -2, 5, 12)).toBe(0);
    expect(
      relation(rectangle(0, 0, 10, 10), 0, -0.000001, 10, 0.000001),
    ).not.toBe(-1);
    expect(relation(rectangle(0, 0, 10, 10), -2, 0, -2, 10)).toBe(-1);
  });
});
describe.skipIf(!real)("Shared original floor blocks", () => {
  it("reuses one indexed 32 by 32 prototype for repeated intact blocks", async () => {
    const f = await floor(153.6, 153.6);
    try {
      expect(f.blocks.length).toBe(16);
      expect(new Set(f.blocks.map((m) => m.geometry)).size).toBe(1);
      expect(
        f.blocks[0].geometry.getAttribute("position").count,
      ).toBeLessThanOrEqual(65536);
      expect(f.clipped.length).toBe(0);
      expect(
        f.meshes.some((m) => m.geometry.name === "Original perimeter skirt"),
      ).toBe(true);
      expect(f.owned.size).toBe(2);
    } finally {
      f.dispose();
    }
  });
  it("clips a small exclusion inside one block without losing reuse elsewhere", async () => {
    const f = await floor(153.6, 153.6, [
      {
        id: "hole",
        name: "Other style",
        flooringId: "12209",
        vertices: rectangle(-70, -70, -68, -68),
      },
    ]);
    try {
      expect(f.blocks.length).toBe(15);
      expect(new Set(f.blocks.map((m) => m.geometry)).size).toBe(1);
      expect(f.clipped.length).toBe(1);
      const ray = new THREE.Raycaster(
        new THREE.Vector3(-69, 10, 69),
        new THREE.Vector3(0, -1, 0),
      );
      expect(ray.intersectObject(f.group, true)).toHaveLength(0);
      ray.set(new THREE.Vector3(-67, 10, 69), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObject(f.group, true).length).toBeGreaterThan(0);
    } finally {
      f.dispose();
    }
  });
  it("handles a 1000 m valid enclosure with bounded shared prototypes and only edge clipping", async () => {
    const f = await floor(1000, 1000);
    try {
      expect(f.blocks.length).toBeGreaterThan(600);
      expect(new Set(f.blocks.map((m) => m.geometry)).size).toBe(1);
      expect(f.clipped.length).toBeLessThan(60);
      expect(f.owned.size).toBeLessThan(60);
      for (const block of f.blocks)
        expect(
          block.geometry.getAttribute("position").count,
        ).toBeLessThanOrEqual(65536);
      const bounds = new THREE.Box3().setFromObject(f.group);
      expect(bounds.min.x).toBeCloseTo(-500, 3);
      expect(bounds.max.x).toBeCloseTo(500, 3);
      expect(bounds.min.z).toBeCloseTo(-500, 3);
      expect(bounds.max.z).toBeCloseTo(500, 3);
    } finally {
      f.dispose();
    }
  }, 20000);
});

describe.skipIf(!real)("Diagonal exclusions", () => {
  it("removes only the triangle, retaining floor within its rectangular bounds", async () => {
    const f = await floor(153.6, 153.6, [
      {
        id: "diagonal",
        name: "Diagonal style",
        flooringId: "12209",
        vertices: [
          { x: -30, y: 0, z: -30 },
          { x: 20, y: 0, z: -30 },
          { x: -30, y: 0, z: 20 },
        ],
      },
    ]);
    try {
      expect(f.clipped.length).toBeGreaterThan(0);
      expect(new Set(f.blocks.map((m) => m.geometry)).size).toBe(1);
      const ray = new THREE.Raycaster(
        new THREE.Vector3(-20, 10, 20),
        new THREE.Vector3(0, -1, 0),
      );
      expect(ray.intersectObject(f.group, true)).toHaveLength(0);
      ray.set(new THREE.Vector3(10, 10, -10), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObject(f.group, true).length).toBeGreaterThan(0);
    } finally {
      f.dispose();
    }
  });
});
