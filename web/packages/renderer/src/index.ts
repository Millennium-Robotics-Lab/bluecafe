import * as THREE from "three";
import type { Catalog, Layout, Item, Part, Instance } from "@bluecafe/core";
import { Resources, BakedMaterial, partMatrix } from "./resources.js";
import { isFramingHelper, profile } from "./surfaces.js";
import { AnimationPlayer } from "./animation.js";
import { RoomAssembler } from "./room.js";
import { StudioRenderer } from "./studio.js";
export { reflectPosition, reflectRotation, convertMesh } from "./resources.js";
function geometryBytes(g: THREE.BufferGeometry) {
  return (
    Object.values(g.attributes).reduce(
      (n, a) => n + a.array.byteLength * 2,
      0,
    ) +
    (g.index?.array.byteLength ?? 0) * 2
  );
}
export class CafeScene {
  readonly objects = new Map<string, THREE.Object3D>();
  readonly diagnostics: string[] = [];
  readonly root = new THREE.Group();
  animationsPaused = false;
  private resources: Resources;
  private items: Map<string, Item>;
  private records = new Map<
    string,
    {
      item: Item;
      object: THREE.Group;
      animation?: AnimationPlayer;
      error?: string;
      signature: string;
      owned: Set<THREE.BufferGeometry>;
    }
  >();
  private layout?: Layout;
  private studio = false;
  private rawHdr = false;
  private effects?: StudioRenderer;
  private effectsRenderer?: THREE.WebGLRenderer;
  private effectsCameraType?: string;
  private gradient: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  private time = 0;
  constructor(
    private scene: THREE.Scene,
    catalog: Catalog,
    fileUrl: (item: Item, path: string) => string,
  ) {
    this.catalog = catalog;
    this.items = new Map(catalog.items.map((i) => [i.id, i]));
    this.resources = new Resources(fileUrl);
    this.root.name = "BlueCafe original assets";
    scene.add(this.root);
    this.gradient = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
        uniforms: {
          top: { value: new THREE.Color("#ccd9e4") },
          bottom: { value: new THREE.Color("#edf0f2") },
        },
        vertexShader:
          "varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,1.,1.);}",
        fragmentShader:
          "uniform vec3 top;uniform vec3 bottom;varying vec2 vUv;void main(){gl_FragColor=vec4(mix(bottom,top,smoothstep(0.,1.,vUv.y)),1.);\n#include <colorspace_fragment>\n}",
      }),
    );
    this.gradient.name = "Studio gradient";
    this.gradient.userData.noPick = true;
    this.gradient.userData.noFrame = true;
    this.gradient.renderOrder = -10000;
    this.gradient.frustumCulled = false;
    this.gradient.visible = false;
    this.root.add(this.gradient);
  }
  private catalog: Catalog;
  sync(layout: Layout): Promise<void> {
    const copy = structuredClone(layout);
    this.queue = this.queue.catch(() => {}).then(() => this.project(copy));
    return this.queue;
  }
  private async project(layout: Layout) {
    if (this.disposed) return;
    this.diagnostics.length = 0;
    const styleKey = JSON.stringify({
      version: layout.version,
      room: layout.room,
      areas: layout.areas,
      openings: layout.openings,
    });
    const hasWallpaper = layout.instances.some(
      (i) => this.items.get(i.furnitureId)?.placement === "wallpaper",
    );
    const instances: Instance[] = [...layout.instances];
    for (const a of layout.areas ?? []) {
      if (a.flooringId)
        instances.push({
          instanceId: "area-floor:" + a.id,
          furnitureId: a.flooringId,
          position: { x: 0, y: 0, z: 0 },
          quarterTurns: 0,
        });
      if (!hasWallpaper && a.wallpaperId)
        instances.push({
          instanceId: "area-wall:" + a.id,
          furnitureId: a.wallpaperId,
          position: { x: 0, y: 0, z: 0 },
          quarterTurns: 0,
        });
    }
    const wanted = new Set(instances.map((i) => i.instanceId));
    for (const id of this.records.keys()) if (!wanted.has(id)) this.remove(id);
    for (const instance of instances) {
      if (this.disposed) return;
      const item = this.items.get(instance.furnitureId);
      if (!item?.available) {
        this.remove(instance.instanceId);
        this.diagnostics.push(
          `${instance.instanceId}: ${item ? "RESOURCE_UNAVAILABLE" : "UNKNOWN_ITEM"}: ${instance.furnitureId}`,
        );
        continue;
      }
      const style = ["flooring", "wallpaper"].includes(item.placement),
        signature = item.id + (style ? styleKey : "");
      let record = this.records.get(instance.instanceId);
      if (record?.signature !== signature) {
        this.remove(instance.instanceId);
        record = undefined;
      }
      if (!record) {
        const object = new THREE.Group(),
          owned = new Set<THREE.BufferGeometry>();
        object.name = `${item.name} [${instance.instanceId}]`;
        object.userData.instanceId = instance.instanceId;
        object.userData.furnitureId = item.id;
        object.userData.noPick = style || item.placement === "background";
        const own = (g: THREE.BufferGeometry) => {
          owned.add(g);
          let bytes = this.resources.bytes;
          for (const record of this.records.values())
            for (const mesh of record.owned)
              if (!mesh.userData.original) bytes += geometryBytes(mesh);
          for (const mesh of owned)
            if (!mesh.userData.original) bytes += geometryBytes(mesh);
          if (bytes > 512 * 1024 * 1024)
            throw new Error("RESOURCE_BUDGET: scene exceeds 512 MiB");
        };
        const attach = (
          i: Item,
          p: Part,
          g: THREE.BufferGeometry,
          parent: THREE.Object3D,
          baked: boolean,
        ) => this.attach(i, p, g, parent, baked, own, object.userData.noPick);
        let animation: AnimationPlayer | undefined, error: string | undefined;
        try {
          if (style) {
            const room = new RoomAssembler(
                this.catalog,
                this.resources,
                attach,
                own,
              ),
              area = (layout.areas ?? []).find(
                (a) =>
                  "area-floor:" + a.id === instance.instanceId ||
                  "area-wall:" + a.id === instance.instanceId,
              );
            await room.build(item, object, layout, area);
          } else {
            if (!item.parts?.length)
              throw new Error("MODEL_UNAVAILABLE: no original parts");
            const anchor = new THREE.Group();
            anchor.name = "Native pivot offset";
            object.add(anchor);
            const parts: THREE.Object3D[] = [];
            for (const part of item.parts)
              parts.push(
                await attach(
                  item,
                  part,
                  await this.resources.mesh(item, part.meshJsonPath),
                  anchor,
                  false,
                ),
              );
            if (item.placement === "wall" && item.bounds) {
              let centerY = (item.bounds.min[1] + item.bounds.max[1]) / 2;
              const frame = profile(item)?.frame;
              if (frame) {
                object.updateMatrixWorld(true);
                const architectural = parts.find((p) => p.name === frame);
                if (architectural)
                  centerY = new THREE.Box3()
                    .setFromObject(architectural)
                    .getCenter(new THREE.Vector3()).y;
              }
              anchor.position.y = -centerY;
            }
            if (item.animationPath) {
              try {
                animation = await AnimationPlayer.create(
                  item,
                  anchor,
                  parts,
                  this.resources,
                );
                animation.sample(this.time);
                if (animation.data.status === "partial")
                  error = `ANIMATION_PARTIAL: ${(animation.data.unsupportedReasons ?? []).join("; ")}`;
              } catch (e) {
                error = `ANIMATION_UNAVAILABLE: ${String(e)}`;
              }
            }
          }
          if (this.disposed) {
            animation?.dispose();
            for (const g of owned) g.dispose();
            return;
          }
          this.root.add(object);
          record = { item, object, animation, error, signature, owned };
          this.records.set(instance.instanceId, record);
          this.objects.set(instance.instanceId, object);
        } catch (e) {
          animation?.dispose();
          for (const g of owned) g.dispose();
          this.diagnostics.push(`${instance.instanceId}: ${String(e)}`);
          continue;
        }
      }
      if (record.error)
        this.diagnostics.push(`${instance.instanceId}: ${record.error}`);
      record.object.position.set(
        instance.position.x,
        instance.position.y,
        -instance.position.z,
      );
      record.object.rotation.y = (-instance.quarterTurns * Math.PI) / 2;
    }
    this.layout = layout;
    this.root.updateMatrixWorld(true);
    this.setStudio(this.studio);
    await this.trimResources();
  }
  private async attach(
    item: Item,
    part: Part,
    g: THREE.BufferGeometry,
    parent: THREE.Object3D,
    baked: boolean,
    own: (g: THREE.BufferGeometry) => void,
    noPick: boolean,
  ) {
    if (!part.materials?.length)
      throw new Error("MATERIAL_UNAVAILABLE: original material array missing");
    const materials = await Promise.all(
      part.materials.map((s) => this.resources.material(item, s)),
    );
    const group = new THREE.Group();
    group.name =
      part.meshJsonPath
        .split("/")
        .pop()
        ?.replace(/\.json$/, "") ?? part.name;
    if (!baked) group.applyMatrix4(partMatrix(part));
    parent.add(group);
    const helper = isFramingHelper(item, part);
    for (let index = 0; index < g.groups.length; index++) {
      const range = g.groups[index];
      if (!range.count) continue;
      const material =
          materials[
            Math.min(range.materialIndex ?? index, materials.length - 1)
          ],
        view = baked && g.groups.length === 1 ? g : new THREE.BufferGeometry();
      if (view !== g) {
        view.name = g.name;
        view.userData.original = g;
        view.setIndex(g.getIndex());
        for (const [name, attribute] of Object.entries(g.attributes))
          view.setAttribute(name, attribute);
        view.setDrawRange(range.start, range.count);
        view.boundingBox = g.boundingBox;
        view.boundingSphere = g.boundingSphere;
      }
      own(view);
      const mesh = new THREE.Mesh(view, material);
      mesh.name = group.name;
      mesh.renderOrder = material.queue;
      mesh.userData.noPick = noPick || helper;
      mesh.userData.noFrame = helper || item.placement === "background";
      mesh.frustumCulled = true;
      group.add(mesh);
    }
    return group;
  }
  private remove(id: string) {
    const r = this.records.get(id);
    if (!r) return;
    r.animation?.dispose();
    r.object.removeFromParent();
    for (const g of r.owned) g.dispose();
    this.records.delete(id);
    this.objects.delete(id);
  }
  private async trimResources() {
    const geometries = new Set<THREE.BufferGeometry>(),
      materials = new Set<BakedMaterial>();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        geometries.add(o.geometry.userData.original ?? o.geometry);
        for (const m of Array.isArray(o.material) ? o.material : [o.material])
          if (m instanceof BakedMaterial) materials.add(m);
      }
    });
    await this.resources.trim(geometries, materials);
  }
  resourceStats() {
    let derivedBytes = 0,
      derivedMeshes = 0;
    for (const record of this.records.values())
      for (const mesh of record.owned)
        if (!mesh.userData.original) {
          derivedBytes += geometryBytes(mesh);
          derivedMeshes++;
        }
    return {
      bytes: this.resources.bytes + derivedBytes,
      meshes: this.resources.geometries.size + derivedMeshes,
      textures: this.resources.allTextures.size,
      materials: this.resources.allMaterials.size,
      objects: this.objects.size,
    };
  }
  sampleAnimationsAt(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0)
      throw new RangeError("Animation time must be finite and nonnegative");
    this.time = seconds;
    for (const r of this.records.values()) r.animation?.sample(seconds);
    this.root.updateMatrixWorld(true);
  }
  tickAnimations(delta: number) {
    if (!Number.isFinite(delta) || delta < 0)
      throw new RangeError("Animation delta must be finite and nonnegative");
    if (!this.animationsPaused && delta)
      this.sampleAnimationsAt(this.time + delta);
  }
  setStudio(on: boolean) {
    this.studio = on;
    this.gradient.visible =
      on &&
      ![...this.records.values()].some(
        (r) => r.item.placement === "background",
      );
    for (const m of this.resources.allMaterials) {
      m.uniforms.studio.value = on ? 1 : 0;
      if (!m.userData.isScreen) m.setRawTint(this.rawHdr);
    }
    if (!on && this.effects) {
      this.effects.dispose();
      this.effects = undefined;
    }
  }
  setRawHdrTint(on: boolean) {
    this.rawHdr = on;
    this.setStudio(this.studio);
  }
  updateCamera(camera: THREE.Camera) {
    camera.updateMatrixWorld(true);
    const direction = camera.getWorldDirection(new THREE.Vector3()),
      top = Math.abs(direction.y) > 0.9999;
    this.root.traverse((o) => {
      if (o.userData.wallId) {
        const inward = (
          {
            left: new THREE.Vector3(1, 0, 0),
            back: new THREE.Vector3(0, 0, 1),
            right: new THREE.Vector3(-1, 0, 0),
            front: new THREE.Vector3(0, 0, -1),
          } as Record<string, THREE.Vector3>
        )[o.userData.wallId];
        o.visible = top || inward.dot(direction) < -0.0001;
      }
    });
    // Only the camera-facing backdrop needs a fresh world-space depth bound.
    if (
      !Array.from(this.records.values()).some(
        (r) => r.item.placement === "background",
      )
    )
      return;
    const bounds = this.framingBounds(),
      center = bounds.getCenter(new THREE.Vector3()),
      radius = bounds.getSize(new THREE.Vector3()).length() / 2,
      depth = Math.max(
        2,
        center.sub(camera.position).dot(direction) + radius + 5,
      );
    for (const r of this.records.values())
      if (r.item.placement === "background") {
        r.object.position
          .copy(camera.position)
          .addScaledVector(direction, depth);
        r.object.quaternion.copy(camera.quaternion);
        const c = camera as THREE.OrthographicCamera & THREE.PerspectiveCamera,
          span = c.isOrthographicCamera
            ? (c.top - c.bottom) / c.zoom
            : 2 * depth * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2),
          aspect = c.isOrthographicCamera
            ? (c.right - c.left) / (c.top - c.bottom)
            : c.aspect;
        r.object.scale.set(span * aspect, span, 1);
      }
  }
  framingPoints(): THREE.Vector3[] {
    const points: THREE.Vector3[] = [];
    const include = (box: THREE.Box3) => {
      if (box.isEmpty()) return;
      for (let x = 0; x < 2; x++)
        for (let y = 0; y < 2; y++)
          for (let z = 0; z < 2; z++)
            points.push(
              new THREE.Vector3(
                x ? box.max.x : box.min.x,
                y ? box.max.y : box.min.y,
                z ? box.max.z : box.min.z,
              ),
            );
    };
    if (this.layout) {
      const r = this.layout.room,
        x = r.centerX ?? 0,
        z = -(r.centerZ ?? 0);
      include(
        new THREE.Box3(
          new THREE.Vector3(x - r.width / 2, 0, z - r.depth / 2),
          new THREE.Vector3(x + r.width / 2, r.wallHeight, z + r.depth / 2),
        ),
      );
    }
    this.root.updateMatrixWorld(true);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.userData.noFrame) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        if (o.geometry.boundingBox)
          include(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
      }
    });
    return points;
  }
  framingBounds() {
    return new THREE.Box3().setFromPoints(this.framingPoints());
  }
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    this.updateCamera(camera);
    if (this.studio) {
      if (
        !this.effects ||
        this.effectsRenderer !== renderer ||
        this.effectsCameraType !== camera.type
      ) {
        this.effects?.dispose();
        this.effects = new StudioRenderer(renderer, this.scene, camera);
        this.effectsRenderer = renderer;
        this.effectsCameraType = camera.type;
      }
      this.effects.render(camera);
    } else renderer.render(this.scene, camera);
  }
  dispose() {
    this.disposed = true;
    this.effects?.dispose();
    for (const id of [...this.records.keys()]) this.remove(id);
    this.resources.dispose();
    this.gradient.geometry.dispose();
    this.gradient.material.dispose();
    this.root.removeFromParent();
    this.objects.clear();
  }
}
