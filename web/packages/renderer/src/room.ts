import * as THREE from "three";
import {
  contains,
  extent,
  wallIds,
  wallTurns,
  wallLength,
  wallPosition,
  along,
} from "@bluecafe/core";
import type { Catalog, Layout, Item, Area, Part } from "@bluecafe/core";
import { Resources } from "./resources.js";
import {
  GeometryBuilder,
  nativeMatrix,
  readTriangles,
  polygonTriangles,
  clipTriangle,
  extractSkirt,
  buildSkirt,
  copyVertex,
  fitWall,
} from "./geometry.js";
import type { Perimeter } from "./geometry.js";
import { floorRelation, repeatFloorBlock } from "./floor-blocks.js";
export type Attach = (
  item: Item,
  part: Part,
  g: THREE.BufferGeometry,
  parent: THREE.Object3D,
  transformed: boolean,
) => Promise<THREE.Object3D>;
export class RoomAssembler {
  constructor(
    private catalog: Catalog,
    private resources: Resources,
    private attach: Attach,
    private own: (g: THREE.BufferGeometry) => void,
  ) {}
  async build(item: Item, parent: THREE.Object3D, layout: Layout, area?: Area) {
    if (item.placement === "flooring")
      await this.floor(item, parent, layout, area);
    else if (layout.version === 2) await this.walls(item, parent, layout, area);
    else await this.legacyWalls(item, parent, layout);
  }
  private floorEdges(layout: Layout, scope?: Area): Perimeter[] {
    const result: Perimeter[] = [],
      styled = (layout.areas ?? []).filter((a) => a.flooringId);
    for (const id of wallIds) {
      const length = wallLength(layout.room, id),
        start = wallPosition(layout.room, id, 0, 0),
        cuts = [0, length];
      for (const a of styled)
        for (const v of a.vertices) {
          const distance = along(layout.room, id, v),
            p = wallPosition(layout.room, id, distance, 0);
          if (
            distance > 0 &&
            distance < length &&
            Math.abs(p.x - v.x) + Math.abs(p.z - v.z) < 0.0001
          )
            cuts.push(distance);
        }
      cuts.sort((a, b) => a - b);
      for (let n = 1; n < cuts.length; n++) {
        const from = cuts[n - 1],
          to = cuts[n];
        if (to - from < 0.00001) continue;
        const sample = wallPosition(layout.room, id, (from + to) * 0.5, 0),
          owner = styled.find((a) => contains(a.vertices, sample));
        if (owner?.id === scope?.id)
          result.push({
            side: wallTurns(id),
            origin: new THREE.Vector3(start.x, 0, start.z),
            from,
            to,
          });
      }
    }
    return result;
  }
  private async floor(
    item: Item,
    parent: THREE.Object3D,
    layout: Layout,
    area?: Area,
  ) {
    if (!item.parts?.length) throw new Error(`MODEL_UNAVAILABLE: ${item.id}`);
    const unit = this.catalog.gridUnit,
      b = item.bounds,
      polygon = area?.vertices ?? extent(layout.room);
    let sx = Math.max(
        unit,
        Math.round((b ? b.max[2] - b.min[2] : unit) / unit) * unit,
      ),
      sz = Math.max(
        unit,
        Math.round((b ? b.max[0] - b.min[0] : unit) / unit) * unit,
      ),
      ox = b ? -b.min[2] : unit / 2,
      oz = b ? b.max[0] : unit / 2;
    const sources = await Promise.all(
      item.parts.map((p) => this.resources.mesh(item, p.meshJsonPath)),
    );
    const rotated = item.parts.map((p) =>
      new THREE.Matrix4().makeRotationY(Math.PI / 2).multiply(nativeMatrix(p)),
    );
    const triangles = sources.map((g, i) => readTriangles(g, rotated[i]));
    if (
      layout.version === 2 &&
      item.parts.length === 1 &&
      b &&
      (Math.abs(b.max[2] - b.min[2] - sx) > 0.0001 ||
        Math.abs(b.max[0] - b.min[0] - sz) > 0.0001)
    ) {
      const floorPoints = triangles[0]
        .flatMap((t) => t.v)
        .filter((v) => Math.abs(v.p.y) < 0.0001);
      if (floorPoints.length) {
        const box = new THREE.Box3().setFromPoints(floorPoints.map((v) => v.p)),
          x = Math.round((box.max.x - box.min.x) / unit) * unit,
          z = Math.round((box.max.z - box.min.z) / unit) * unit;
        if (
          x >= unit &&
          z >= unit &&
          Math.abs(box.max.x - box.min.x - x) < 0.0001 &&
          Math.abs(box.max.z - box.min.z - z) < 0.0001
        ) {
          sx = x;
          sz = z;
          ox = -box.min.x;
          oz = -box.min.z;
        }
      }
    }
    const minX = Math.min(...polygon.map((v) => v.x)),
      maxX = Math.max(...polygon.map((v) => v.x)),
      minZ = Math.min(...polygon.map((v) => v.z)),
      maxZ = Math.max(...polygon.map((v) => v.z)),
      nx = Math.ceil((maxX - minX) / sx),
      nz = Math.ceil((maxZ - minZ) / sz),
      includes = polygonTriangles(polygon),
      exclusions = area
        ? []
        : (layout.areas ?? [])
            .filter((a) => a.flooringId)
            .map((a) => ({
              polygon: a.vertices,
              triangles: polygonTriangles(a.vertices),
            }));
    const edges = layout.version === 2 ? this.floorEdges(layout, area) : null;
    let blocks = 0;
    for (let pi = 0; pi < item.parts.length; pi++) {
      const source = sources[pi],
        part = item.parts[pi];
      let tris = triangles[pi];
      if (edges) {
        const skirt = extractSkirt(
          tris,
          new THREE.Vector3(-ox, 0, -oz),
          sx,
          sz,
          item.parts.length === 1,
        );
        if (skirt) {
          tris = skirt.interior;
          const g = buildSkirt(
            skirt.strips,
            edges,
            sx,
            sz,
            source.groups.length,
            item.parts.length === 1,
          );
          if (g) {
            this.own(g);
            await this.attach(item, part, g, parent, true);
          }
        }
      }
      if (!tris.length) continue;
      const side = Math.max(
        1,
        Math.min(
          32,
          Math.floor(
            Math.sqrt(
              65536 / Math.max(1, source.getAttribute("position").count),
            ),
          ),
        ),
      );
      const required = Math.ceil(nx / side) * Math.ceil(nz / side);
      if (required > 8192 - blocks)
        throw new Error("SURFACE_BUDGET: too many floor blocks");
      blocks += required;
      const nativeBounds = new THREE.Box3().setFromPoints(
          tris.flatMap((t) => t.v.map((v) => v.p)),
        ),
        variants = new Map<string, THREE.BufferGeometry>();
      for (let bx = 0; bx < nx; bx += side)
        for (let bz = 0; bz < nz; bz += side) {
          const width = Math.min(side, nx - bx),
            depth = Math.min(side, nz - bz),
            offset = new THREE.Vector3(
              minX + ox + bx * sx,
              0,
              minZ + oz + bz * sz,
            );
          const minimum = nativeBounds.min.clone().add(offset),
            maximum = nativeBounds.max
              .clone()
              .add(offset)
              .add(new THREE.Vector3((width - 1) * sx, 0, (depth - 1) * sz));
          const relation =
            layout.version === 2 ? floorRelation(minimum, maximum, polygon) : 1;
          if (relation === -1) continue;
          const overlapping =
            layout.version === 2
              ? exclusions
                  .map((h) => ({
                    ...h,
                    relation: floorRelation(minimum, maximum, h.polygon),
                  }))
                  .filter((h) => h.relation !== -1)
              : [];
          if (overlapping.some((h) => h.relation === 1)) continue;
          if (relation === 1 && !overlapping.length) {
            const key = width + ":" + depth;
            let g = variants.get(key);
            if (!g) {
              g = repeatFloorBlock(
                tris,
                width,
                depth,
                sx,
                sz,
                source.groups.length,
              );
              g.name = source.name + " [shared floor block]";
              this.own(g);
              variants.set(key, g);
            }
            const child = await this.attach(item, part, g, parent, true);
            child.position.set(offset.x, offset.y, -offset.z);
            continue;
          }
          const output = new GeometryBuilder(source.groups.length),
            holes = overlapping.flatMap((h) => h.triangles);
          for (let x = 0; x < width; x++)
            for (let z = 0; z < depth; z++) {
              const tileOffset = offset
                .clone()
                .add(new THREE.Vector3(x * sx, 0, z * sz));
              for (const t of tris) {
                const vertices = t.v.map((v) => {
                  const c = copyVertex(v);
                  c.p.add(tileOffset);
                  return c;
                });
                for (const piece of clipTriangle(vertices, includes, holes))
                  output.add(t.sub, piece);
              }
            }
          const g = output.build(source.name + " [clipped floor boundary]");
          if (g) {
            this.own(g);
            await this.attach(item, part, g, parent, true);
          }
        }
    }
  }
  private async legacyWalls(
    item: Item,
    parent: THREE.Object3D,
    layout: Layout,
  ) {
    const room = layout.room,
      unit = this.catalog.gridUnit,
      b = item.bounds,
      span = Math.max(
        unit,
        Math.round((b ? b.max[2] - b.min[2] : unit * 2) / unit) * unit,
      ),
      start = b ? -b.min[2] : unit / 2;
    if (Math.ceil(room.width / span) + Math.ceil(room.depth / span) > 8192)
      throw new Error("SURFACE_BUDGET: too many wall modules");
    for (let side = 0; side < 2; side++)
      for (
        let n = 0;
        n < Math.ceil((side === 0 ? room.depth : room.width) / span);
        n++
      ) {
        const wall = new THREE.Group();
        wall.name = item.name;
        wall.position.set(
          side === 0 ? -room.width / 2 : -room.width / 2 + start + n * span,
          0,
          -(side === 0 ? -room.depth / 2 + start + n * span : room.depth / 2),
        );
        wall.rotation.y = (-side * Math.PI) / 2;
        parent.add(wall);
        for (const part of item.parts ?? [])
          await this.attach(
            item,
            part,
            await this.resources.mesh(item, part.meshJsonPath),
            wall,
            false,
          );
      }
  }
  private async walls(
    defaultItem: Item,
    parent: THREE.Object3D,
    layout: Layout,
    scope?: Area,
  ) {
    const room = layout.room;
    let modules = 0;
    for (const id of wallIds) {
      const length = wallLength(room, id),
        cuts = [0, length];
      for (const a of layout.areas ?? [])
        for (const v of a.vertices) {
          const d = along(room, id, v);
          if (d > 0 && d < length) cuts.push(d);
        }
      for (const o of layout.openings ?? [])
        if (o.wallId === id)
          cuts.push(o.along - o.width / 2, o.along + o.width / 2);
      const sorted = [...new Set(cuts)].sort((a, b) => a - b);
      for (let n = 0; n < sorted.length - 1; n++) {
        const from = sorted[n],
          to = sorted[n + 1];
        if (to - from < 0.0001) continue;
        const sample = wallPosition(room, id, (from + to) / 2, 0),
          turns = wallTurns(id);
        sample.x += turns === 0 ? 0.001 : turns === 2 ? -0.001 : 0;
        sample.z += turns === 1 ? -0.001 : turns === 3 ? 0.001 : 0;
        const adjacent = (layout.areas ?? []).find((a) =>
          contains(a.vertices, sample),
        );
        if (scope && adjacent?.id !== scope.id) continue;
        const item = adjacent?.wallpaperId
          ? this.catalog.items.find((i) => i.id === adjacent.wallpaperId)
          : defaultItem;
        if (!item?.available)
          throw new Error(
            `WALLPAPER_UNAVAILABLE: ${adjacent?.wallpaperId ?? defaultItem.id}`,
          );
        const openings = (layout.openings ?? [])
            .filter(
              (o) =>
                o.wallId === id &&
                o.along - o.width / 2 < to - 0.0001 &&
                o.along + o.width / 2 > from + 0.0001,
            )
            .sort((a, b) => a.bottom - b.bottom),
          minY = item.bounds?.min[1] ?? -0.285,
          maxY = item.bounds?.max[1] ?? 4.515,
          minZ = item.bounds?.min[2] ?? -this.catalog.gridUnit / 2,
          span = Math.max(
            this.catalog.gridUnit,
            Math.round(
              (item.bounds
                ? item.bounds.max[2] - minZ
                : this.catalog.gridUnit * 2) / this.catalog.gridUnit,
            ) * this.catalog.gridUnit,
          ),
          intervals: [number, number][] = [];
        let bottom = minY;
        for (const o of openings) {
          if (o.bottom > bottom) intervals.push([bottom, o.bottom]);
          bottom = Math.max(bottom, o.bottom + o.height);
        }
        if (bottom < room.wallHeight) intervals.push([bottom, room.wallHeight]);
        if (!item.parts?.length)
          throw new Error(`MODEL_UNAVAILABLE: ${item.id}`);
        const full = new Map<Part, THREE.BufferGeometry | null>();
        for (let m = Math.floor(from / span); m * span < to - 0.0001; m++) {
          if (++modules > 8192)
            throw new Error("SURFACE_BUDGET: too many wall modules");
          const at = m * span,
            lo = Math.max(0, from - at),
            hi = Math.min(span, to - at);
          if (hi - lo < 0.0001) continue;
          const wall = new THREE.Group(),
            p = wallPosition(room, id, at - minZ, 0);
          wall.name = item.name;
          wall.userData.wallId = id;
          wall.position.set(p.x, 0, -p.z);
          wall.rotation.y = (-turns * Math.PI) / 2;
          parent.add(wall);
          for (const part of item.parts) {
            const intact = lo < 0.00001 && hi >= span - 0.00001;
            let g = full.get(part);
            if (!intact || g === undefined) {
              g = fitWall(
                await this.resources.mesh(item, part.meshJsonPath),
                part,
                minY,
                maxY,
                room.wallHeight,
                minZ + lo,
                minZ + hi,
                intervals,
              );
              if (g) this.own(g);
              if (intact) full.set(part, g);
            }
            if (g) await this.attach(item, part, g, wall, true);
          }
        }
      }
    }
  }
}
