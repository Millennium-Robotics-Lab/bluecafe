import * as THREE from "three";
import { contains } from "@bluecafe/core";
import type { Position } from "@bluecafe/core";
import type { Triangle, Vertex } from "./geometry.js";

export type FloorRelation = -1 | 0 | 1;
// A concave notch can cross a rectangle with all four corners inside.
// Only rectangles with no polygon edge in their open interior are intact.
export function floorRelation(
  minimum: THREE.Vector3,
  maximum: THREE.Vector3,
  polygon: Position[],
): FloorRelation {
  const epsilon = 0.00001,
    left = minimum.x,
    right = maximum.x,
    bottom = minimum.z,
    top = maximum.z;
  if (
    Math.max(...polygon.map((p) => p.x)) < left - epsilon ||
    Math.min(...polygon.map((p) => p.x)) > right + epsilon ||
    Math.max(...polygon.map((p) => p.z)) < bottom - epsilon ||
    Math.min(...polygon.map((p) => p.z)) > top + epsilon
  )
    return -1;
  function crosses(a: Position, b: Position, inset: number) {
    let from = 0,
      to = 1;
    const dx = b.x - a.x,
      dz = b.z - a.z;
    function cut(p: number, q: number) {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const t = q / p;
      if (p < 0) {
        if (t > to) return false;
        from = Math.max(from, t);
      } else {
        if (t < from) return false;
        to = Math.min(to, t);
      }
      return true;
    }
    return (
      left + inset <= right - inset &&
      bottom + inset <= top - inset &&
      cut(-dx, a.x - left - inset) &&
      cut(dx, right - inset - a.x) &&
      cut(-dz, a.z - bottom - inset) &&
      cut(dz, top - inset - a.z)
    );
  }
  for (let i = 0; i < polygon.length; i++)
    if (crosses(polygon[i], polygon[(i + 1) % polygon.length], epsilon))
      return 0;
  const corners = [
      { x: left, y: 0, z: bottom },
      { x: right, y: 0, z: bottom },
      { x: right, y: 0, z: top },
      { x: left, y: 0, z: top },
    ],
    inside = corners.filter((p) => contains(polygon, p)).length;
  if (inside === 4) return 1;
  if (inside > 0) return 0;
  for (let i = 0; i < polygon.length; i++)
    if (crosses(polygon[i], polygon[(i + 1) % polygon.length], -epsilon))
      return 0;
  return -1;
}

// Retain indexed vertices within each tile. The same prototype is attached at
// multiple block origins; no transform or source array is changed afterward.
export function repeatFloorBlock(
  triangles: Triangle[],
  nx: number,
  nz: number,
  spanX: number,
  spanZ: number,
  submeshes: number,
): THREE.BufferGeometry {
  const originals: Vertex[] = [],
    lookup = new Map<Vertex, number>();
  for (const t of triangles)
    for (const v of t.v)
      if (!lookup.has(v)) {
        lookup.set(v, originals.length);
        originals.push(v);
      }
  const count = originals.length * nx * nz;
  if (count > 65536)
    throw new Error("SURFACE_BUDGET: floor block exceeds 65,536 vertices");
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3),
    uv = new Float32Array(count * 2),
    colors = new Float32Array(count * 4),
    indices: number[][] = Array.from({ length: submeshes }, () => []);
  for (let x = 0; x < nx; x++)
    for (let z = 0; z < nz; z++) {
      const start = (x * nz + z) * originals.length;
      for (let i = 0; i < originals.length; i++) {
        const v = originals[i],
          n = start + i;
        positions.set([v.p.x + x * spanX, v.p.y, -v.p.z - z * spanZ], n * 3);
        normals.set([v.n.x, v.n.y, -v.n.z], n * 3);
        uv.set([v.uv.x, v.uv.y], n * 2);
        colors.set(v.color.toArray(), n * 4);
      }
      for (const t of triangles)
        for (const v of [t.v[0], t.v[2], t.v[1]])
          indices[t.sub].push(start + lookup.get(v)!);
    }
  const g = new THREE.BufferGeometry();
  g.name = "Repeated original floor block";
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.BufferAttribute(colors, 4));
  const all: number[] = [];
  for (let sub = 0; sub < submeshes; sub++) {
    g.addGroup(all.length, indices[sub].length, sub);
    for (const i of indices[sub]) all.push(i);
  }
  g.setIndex(all);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
