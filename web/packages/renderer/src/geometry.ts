import * as THREE from "three";
import earcut from "earcut";
import type { Part, Position } from "@bluecafe/core";
export type Vertex = {
  p: THREE.Vector3;
  n: THREE.Vector3;
  uv: THREE.Vector2;
  color: THREE.Vector4;
};
export type Triangle = { sub: number; v: Vertex[] };
export function nativeMatrix(part: Part) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(
      ...((part.position ?? [0, 0, 0]) as [number, number, number]),
    ),
    new THREE.Quaternion(
      ...((part.rotation ?? [0, 0, 0, 1]) as [number, number, number, number]),
    ),
    new THREE.Vector3(
      ...((part.scale ?? [1, 1, 1]) as [number, number, number]),
    ),
  );
}
export function readTriangles(
  g: THREE.BufferGeometry,
  matrix = new THREE.Matrix4(),
): Triangle[] {
  const p = g.getAttribute("position"),
    n = g.getAttribute("normal"),
    uv = g.getAttribute("uv"),
    color = g.getAttribute("color"),
    normal = new THREE.Matrix3().getNormalMatrix(matrix);
  const vertices: Vertex[] = [];
  for (let i = 0; i < p.count; i++)
    vertices.push({
      p: new THREE.Vector3(p.getX(i), p.getY(i), -p.getZ(i)).applyMatrix4(
        matrix,
      ),
      n: new THREE.Vector3(n?.getX(i) ?? 0, n?.getY(i) ?? 1, -(n?.getZ(i) ?? 0))
        .applyMatrix3(normal)
        .normalize(),
      uv: new THREE.Vector2(uv?.getX(i) ?? 0, uv?.getY(i) ?? 0),
      color: new THREE.Vector4(
        color?.getX(i) ?? 1,
        color?.getY(i) ?? 1,
        color?.getZ(i) ?? 1,
        color?.itemSize === 4 ? color.getW(i) : 1,
      ),
    });
  const index = g.getIndex(),
    triangles: Triangle[] = [];
  for (const group of g.groups) {
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const at = (j: number) => vertices[index?.getX(j) ?? j];
      triangles.push({
        sub: group.materialIndex ?? 0,
        v: [at(i), at(i + 2), at(i + 1)],
      });
    }
  }
  return triangles;
}
export function copyVertex(v: Vertex): Vertex {
  return {
    p: v.p.clone(),
    n: v.n.clone(),
    uv: v.uv.clone(),
    color: v.color.clone(),
  };
}
function mix(a: Vertex, b: Vertex, t: number): Vertex {
  return {
    p: a.p.clone().lerp(b.p, t),
    n: a.n.clone().lerp(b.n, t).normalize(),
    uv: a.uv.clone().lerp(b.uv, t),
    color: a.color.clone().lerp(b.color, t),
  };
}
export function cut(
  input: Vertex[],
  distance: (v: Vertex) => number,
): Vertex[] {
  if (!input.length) return [];
  const output: Vertex[] = [];
  let prior = input[input.length - 1];
  const d = (v: Vertex) => {
    const n = distance(v);
    return Math.abs(n) < 0.00001 ? 0 : n;
  };
  let pd = d(prior);
  for (const current of input) {
    const cd = d(current);
    if (pd < 0 !== cd < 0)
      output.push(
        mix(prior, current, Math.max(0, Math.min(1, pd / (pd - cd)))),
      );
    if (cd >= 0) output.push(current);
    prior = current;
    pd = cd;
  }
  return output;
}
export function cutAxis(
  input: Vertex[],
  axis: "x" | "y" | "z",
  bound: number,
  sign: number,
) {
  return cut(input, (v) => (v.p[axis] - bound) * sign);
}
export class GeometryBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uv: number[] = [];
  private colors: number[] = [];
  private indices: number[][];
  constructor(count: number) {
    this.indices = Array.from({ length: count }, () => []);
  }
  add(sub: number, poly: Vertex[]) {
    for (let i = 2; i < poly.length; i++) {
      const a = poly[0],
        b = poly[i - 1],
        c = poly[i];
      if (
        new THREE.Vector3()
          .subVectors(b.p, a.p)
          .cross(new THREE.Vector3().subVectors(c.p, a.p))
          .lengthSq() < 1e-18
      )
        continue;
      if (this.positions.length / 3 + 3 > 2000000)
        throw new Error(
          "SURFACE_BUDGET: derived surface exceeds 2,000,000 vertices",
        );
      for (const v of [a, c, b]) {
        this.indices[sub].push(this.positions.length / 3);
        this.positions.push(v.p.x, v.p.y, -v.p.z);
        const n = v.n.clone().normalize();
        this.normals.push(n.x, n.y, -n.z);
        this.uv.push(v.uv.x, v.uv.y);
        this.colors.push(v.color.x, v.color.y, v.color.z, v.color.w);
      }
    }
  }
  build(name = "Derived original surface") {
    if (!this.positions.length) return null;
    const g = new THREE.BufferGeometry();
    g.name = name;
    g.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(this.positions, 3),
    );
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 4));
    const idx: number[] = [];
    for (let s = 0; s < this.indices.length; s++) {
      g.addGroup(idx.length, this.indices[s].length, s);
      for (const value of this.indices[s]) idx.push(value);
    }
    g.setIndex(idx);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}
export function polygonTriangles(p: Position[]): Position[][] {
  const ids = earcut(p.flatMap((v) => [v.x, v.z]));
  const out: Position[][] = [];
  for (let i = 0; i < ids.length; i += 3) {
    const t = [p[ids[i]], p[ids[i + 1]], p[ids[i + 2]]];
    if (
      (t[1].x - t[0].x) * (t[2].z - t[0].z) -
        (t[1].z - t[0].z) * (t[2].x - t[0].x) <
      0
    )
      t.reverse();
    out.push(t);
  }
  return out;
}
function half(poly: Vertex[], a: Position, b: Position, inside = true) {
  const dx = b.x - a.x,
    dz = b.z - a.z,
    length = Math.hypot(dx, dz);
  return cut(
    poly,
    (v) =>
      ((dx * (v.p.z - a.z) - dz * (v.p.x - a.x)) / length) * (inside ? 1 : -1),
  );
}
export function clipTriangle(
  v: Vertex[],
  include: Position[][],
  exclude: Position[][],
): Vertex[][] {
  const result: Vertex[][] = [];
  for (const bound of include) {
    let poly = v;
    for (let e = 0; e < 3; e++) poly = half(poly, bound[e], bound[(e + 1) % 3]);
    let pieces = poly.length >= 3 ? [poly] : [];
    for (const hole of exclude) {
      const remaining: Vertex[][] = [];
      for (const piece of pieces) {
        let inside = piece;
        for (let e = 0; e < 3; e++) {
          const outside = half(inside, hole[e], hole[(e + 1) % 3], false);
          if (outside.length >= 3) remaining.push(outside);
          inside = half(inside, hole[e], hole[(e + 1) % 3]);
          if (inside.length < 3) break;
        }
      }
      pieces = remaining;
    }
    result.push(...pieces);
  }
  return result;
}
export function fitWall(
  source: THREE.BufferGeometry,
  part: Part,
  minY: number,
  maxY: number,
  top: number,
  from: number,
  to: number,
  intervals: [number, number][],
) {
  const triangles = readTriangles(source, nativeMatrix(part)),
    out = new GeometryBuilder(source.groups.length);
  const split = top > maxY ? maxY * 0.75 : top * 0.5,
    extra = top - maxY;
  const bands: [number, number, number][] = [[minY, split, 0]];
  if (extra > 0.00001) {
    const repeat = Math.max(0.001, maxY * 0.5);
    if (extra / repeat > 4096)
      throw new Error("SURFACE_BUDGET: too many wallpaper repeats");
    for (let i = 0; i * repeat < extra - 0.00001; i++) {
      const length = Math.min(repeat, extra - i * repeat);
      bands.push([
        split + i * repeat,
        split + i * repeat + length,
        i * repeat + length,
      ]);
    }
  }
  bands.push([split + Math.max(0, extra), top, extra]);
  for (const [bottom, ceiling] of intervals)
    for (const [lo, hi, offset] of bands) {
      const low = Math.max(bottom, lo),
        high = Math.min(ceiling, hi);
      if (high - low < 0.00001) continue;
      for (const t of triangles) {
        let poly = t.v.map((v) => {
          const n = copyVertex(v);
          n.p.y += offset;
          return n;
        });
        poly = cutAxis(cutAxis(poly, "y", low, 1), "y", high, -1);
        poly = cutAxis(cutAxis(poly, "z", from, 1), "z", to, -1);
        out.add(t.sub, poly);
      }
    }
  return out.build(source.name + " [fitted wall]");
}
export type Perimeter = {
  side: number;
  origin: THREE.Vector3;
  from: number;
  to: number;
};
export function extractSkirt(
  triangles: Triangle[],
  origin: THREE.Vector3,
  width: number,
  depth: number,
  singlePart: boolean,
): { interior: Triangle[]; strips: Triangle[][] } | null {
  const strips: Triangle[][] = Array.from({ length: 4 }, () => []),
    interior: Triangle[] = [];
  let hasTop = false;
  for (const t of triangles) {
    const v = t.v.map((v) => {
      const c = copyVertex(v);
      c.p.sub(origin);
      return c;
    });
    const on = (axis: "x" | "z", plane: number) =>
      v.every((a) => Math.abs(a.p[axis] - plane) < 0.0001);
    const side = on("x", 0)
      ? 0
      : on("z", depth)
        ? 1
        : on("x", width)
          ? 2
          : on("z", 0)
            ? 3
            : -1;
    if (side >= 0) strips[side].push({ sub: t.sub, v });
    else {
      hasTop ||=
        Math.abs(
          new THREE.Vector3()
            .subVectors(v[1].p, v[0].p)
            .cross(new THREE.Vector3().subVectors(v[2].p, v[0].p)).y,
        ) > 0.000001;
      interior.push(t);
    }
  }
  return (singlePart && !hasTop) || strips.every((s) => !s.length)
    ? null
    : { interior, strips };
}
export function buildSkirt(
  strips: Triangle[][],
  edges: Perimeter[],
  width: number,
  depth: number,
  submeshes: number,
  singlePart: boolean,
) {
  const out = new GeometryBuilder(submeshes);
  for (const edge of edges) {
    let side = edge.side;
    if (!strips[side].length) side = (side + 2) % 4;
    if (!strips[side].length) {
      if (!singlePart) continue;
      side = strips.findIndex((g) => g.length > 0);
    }
    const span = side % 2 === 0 ? depth : width,
      rotation = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        (Math.PI / 2) * (edge.side - side),
      );
    const direction = [
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(-1, 0, 0),
    ][edge.side];
    for (
      let n = Math.floor(edge.from / span);
      n * span < edge.to - 0.00001;
      n++
    ) {
      const start = n * span;
      for (const t of strips[side]) {
        let poly = t.v.map((v) => {
          const c = copyVertex(v),
            along =
              side === 0
                ? v.p.z
                : side === 1
                  ? v.p.x
                  : side === 2
                    ? depth - v.p.z
                    : width - v.p.x;
          c.p.set(Math.max(0, Math.min(span, along)), v.p.y, 0);
          c.n.applyQuaternion(rotation);
          return c;
        });
        poly = cutAxis(
          cutAxis(poly, "x", edge.from - start, 1),
          "x",
          edge.to - start,
          -1,
        );
        for (const v of poly) {
          const along = v.p.x,
            y = v.p.y;
          v.p
            .copy(edge.origin)
            .addScaledVector(direction, start + along)
            .add(new THREE.Vector3(0, y, 0));
        }
        out.add(t.sub, poly);
      }
    }
  }
  return out.build("Original perimeter skirt");
}
