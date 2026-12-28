import * as THREE from "three";
import type { Item, Part, MaterialSpec } from "@bluecafe/core";
import { applySurface } from "./surfaces.js";

export type MeshData = {
  name?: string;
  vertices: number[];
  normals?: number[];
  uv?: number[];
  colors?: number[];
  submeshes: { triangles: number[] }[];
};
export const reflectPosition = (v: readonly number[] = [0, 0, 0]) =>
  new THREE.Vector3(v[0], v[1], -v[2]);
export const reflectRotation = (q: readonly number[] = [0, 0, 0, 1]) =>
  new THREE.Quaternion(-q[0], -q[1], q[2], q[3]);
export function partMatrix(p: Part) {
  return new THREE.Matrix4().compose(
    reflectPosition(p.position),
    reflectRotation(p.rotation),
    new THREE.Vector3(...((p.scale ?? [1, 1, 1]) as [number, number, number])),
  );
}
export function convertMesh(data: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const p = new Float32Array(data.vertices);
  for (let i = 2; i < p.length; i += 3) p[i] *= -1;
  g.setAttribute("position", new THREE.BufferAttribute(p, 3));
  if (data.normals?.length) {
    const n = new Float32Array(data.normals);
    for (let i = 2; i < n.length; i += 3) n[i] *= -1;
    g.setAttribute("normal", new THREE.BufferAttribute(n, 3));
  }
  g.setAttribute(
    "uv",
    new THREE.Float32BufferAttribute(
      data.uv?.length ? data.uv : new Array((p.length / 3) * 2).fill(0),
      2,
    ),
  );
  if (data.colors?.length)
    g.setAttribute(
      "color",
      new THREE.Float32BufferAttribute(
        data.colors,
        data.colors.length / (p.length / 3),
      ),
    );
  const indices: number[] = [];
  for (let s = 0; s < data.submeshes.length; s++) {
    const t = data.submeshes[s].triangles,
      start = indices.length;
    for (let i = 0; i < t.length; i += 3)
      indices.push(t[i], t[i + 2], t[i + 1]);
    g.addGroup(start, t.length, s);
  }
  g.setIndex(indices);
  if (!g.hasAttribute("normal")) g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.name = data.name ?? "Original mesh";
  return g;
}
export class BakedMaterial extends THREE.ShaderMaterial {
  queue = 2000;
  constructor(
    texture: THREE.Texture | null,
    s: Partial<MaterialSpec> = {},
    screen = false,
  ) {
    const c = s.color ?? [1, 1, 1, 1],
      peak = Math.max(1, ...c.slice(0, 3));
    const opacity = screen || s.transparent || (c[3] ?? 1) < 0.999;
    const image = texture?.image as
      { width?: number; height?: number } | undefined;
    super({
      name: s.name ?? "Original baked material",
      transparent: true,
      blending: opacity ? THREE.NormalBlending : THREE.NoBlending,
      depthWrite: !opacity,
      side:
        s.cull === 2
          ? THREE.FrontSide
          : s.cull === 1
            ? THREE.BackSide
            : THREE.DoubleSide,
      uniforms: {
        map: { value: texture },
        hasMap: { value: !!texture },
        tint: {
          value: new THREE.Vector4(
            c[0] / peak,
            c[1] / peak,
            c[2] / peak,
            c[3] ?? 1,
          ),
        },
        uvTransform: {
          value: new THREE.Vector4(
            ...((s.textureScale ?? [1, 1]) as [number, number]),
            ...((s.textureOffset ?? [0, 0]) as [number, number]),
          ),
        },
        sheetScroll: { value: new THREE.Vector3() },
        texelSize: {
          value: new THREE.Vector2(
            1 / (image?.width ?? 1),
            1 / (image?.height ?? 1),
          ),
        },
        useAlpha: { value: opacity ? 1 : 0 },
        cutoff: {
          value: screen
            ? 0
            : opacity
              ? 0.005
              : s.cutoff && s.cutoff > 0
                ? s.cutoff
                : 0.08,
        },
        studio: { value: 0 },
      },
      vertexShader: `varying vec2 cafeUv; varying vec3 cafeNormal;
void main(){cafeUv=uv; cafeNormal=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `uniform sampler2D map; uniform bool hasMap; uniform vec4 tint; uniform vec4 uvTransform; uniform vec3 sheetScroll; uniform vec2 texelSize; uniform float useAlpha; uniform float cutoff; uniform float studio; varying vec2 cafeUv; varying vec3 cafeNormal;
void main(){vec2 coord=cafeUv*uvTransform.xy+uvTransform.zw;if(sheetScroll.z>.5){vec2 inset=.5*texelSize;coord=uvTransform.zw+clamp(fract(cafeUv+sheetScroll.xy)*uvTransform.xy,inset,uvTransform.xy-inset);}vec4 col=(hasMap?texture2D(map,coord):vec4(1.))*tint;col.a=mix(1.,col.a,useAlpha);if(col.a<cutoff)discard;if (studio > .5) {
  float height = clamp(.5 + .5 * cafeNormal.y / max(length(cafeNormal), .0001), 0., 1.);
  vec3 hemisphere = mix(vec3(.91, .94, 1.03), vec3(1.48, 1.51, 1.53), height);
  col.rgb = mix(col.rgb, col.rgb * hemisphere, .15);
}
gl_FragColor=col;
#include <tonemapping_fragment>
#include <colorspace_fragment>
}`,
    });
    // Keep all queues in a single sorted list, while using the same
    // single draw for opaque, double-sided materials as the Unity shader.
    this.forceSinglePass = !opacity;
    this.userData.rawTint = c.slice();
    this.userData.isScreen = screen;
    this.toneMapped = false;
  }
  setRawTint(raw: boolean) {
    const c = this.userData.rawTint as number[];
    const p = raw ? 1 : Math.max(1, ...c.slice(0, 3));
    this.uniforms.tint.value.set(c[0] / p, c[1] / p, c[2] / p, c[3] ?? 1);
  }
}
export class Resources {
  meshes = new Map<string, Promise<THREE.BufferGeometry>>();
  textures = new Map<string, Promise<THREE.Texture>>();
  materials = new Map<string, Promise<BakedMaterial>>();
  geometries = new Set<THREE.BufferGeometry>();
  allMaterials = new Set<BakedMaterial>();
  allTextures = new Set<THREE.Texture>();
  disposed = false;
  constructor(public fileUrl: (item: Item, path: string) => string) {}
  async json<T>(item: Item, path: string): Promise<T> {
    const response = await fetch(this.fileUrl(item, path));
    if (!response.ok)
      throw new Error(
        `RESOURCE_UNAVAILABLE: ${item.id}: ${path} (${response.status})`,
      );
    return response.json() as Promise<T>;
  }
  mesh(item: Item, path: string) {
    const key = this.fileUrl(item, path);
    let promise = this.meshes.get(key);
    if (!promise) {
      promise = this.json<MeshData>(item, path).then((d) => {
        const g = convertMesh(d);
        if (this.disposed) {
          g.dispose();
          throw new Error("Renderer disposed");
        }
        this.geometries.add(g);
        return g;
      });
      this.meshes.set(key, promise);
    }
    return promise;
  }
  texture(item: Item, path: string, atlas = false) {
    const key = this.fileUrl(item, path) + (atlas ? "#atlas" : "");
    let promise = this.textures.get(key);
    if (!promise) {
      promise = new THREE.TextureLoader()
        .loadAsync(this.fileUrl(item, path))
        .then((t) => {
          if (this.disposed) {
            t.dispose();
            throw new Error("Renderer disposed");
          }
          t.colorSpace = THREE.SRGBColorSpace;
          t.wrapS = t.wrapT = atlas
            ? THREE.ClampToEdgeWrapping
            : THREE.RepeatWrapping;
          t.magFilter = atlas ? THREE.NearestFilter : THREE.LinearFilter;
          t.minFilter = atlas
            ? THREE.NearestFilter
            : THREE.LinearMipmapLinearFilter;
          t.generateMipmaps = !atlas;
          t.anisotropy = atlas ? 1 : 4;
          this.allTextures.add(t);
          return t;
        });
      this.textures.set(key, promise);
    }
    return promise;
  }
  material(item: Item, s: MaterialSpec) {
    const key = (item.ownerSourceId ?? "") + ":" + item.id + JSON.stringify(s);
    let promise = this.materials.get(key);
    if (!promise) {
      promise = (async () => {
        const t = s.texturePath
          ? await this.texture(item, s.texturePath)
          : null;
        const m = new BakedMaterial(t, s);
        m.queue = applySurface(item, s, m);
        if (m.blending !== THREE.NoBlending) {
          m.uniforms.useAlpha.value = 1;
          m.uniforms.cutoff.value = 0.005;
        }
        if (this.disposed) {
          m.dispose();
          throw new Error("Renderer disposed");
        }
        this.allMaterials.add(m);
        return m;
      })();
      this.materials.set(key, promise);
    }
    return promise;
  }
  async trim(
    usedGeometry: Set<THREE.BufferGeometry>,
    usedMaterials: Set<BakedMaterial>,
  ) {
    for (const [key, promise] of this.meshes) {
      try {
        const g = await promise;
        if (!usedGeometry.has(g)) {
          g.dispose();
          this.geometries.delete(g);
          this.meshes.delete(key);
        }
      } catch {
        this.meshes.delete(key);
      }
    }
    for (const [key, promise] of this.materials) {
      try {
        const m = await promise;
        if (!usedMaterials.has(m)) this.materials.delete(key);
      } catch {
        this.materials.delete(key);
      }
    }
    for (const m of this.allMaterials)
      if (!usedMaterials.has(m)) {
        m.dispose();
        this.allMaterials.delete(m);
      }
    const usedTextures = new Set(
      [...usedMaterials].map((m) => m.uniforms.map.value).filter(Boolean),
    );
    for (const [key, promise] of this.textures) {
      try {
        const t = await promise;
        if (!usedTextures.has(t)) {
          t.dispose();
          this.allTextures.delete(t);
          this.textures.delete(key);
        }
      } catch {
        this.textures.delete(key);
      }
    }
  }
  get bytes() {
    let bytes = 0;
    for (const g of this.geometries) {
      for (const a of Object.values(g.attributes))
        bytes += a.array.byteLength * 2;
      bytes += (g.index?.array.byteLength ?? 0) * 2;
    }
    for (const t of this.allTextures) {
      const i = t.image as { width?: number; height?: number };
      bytes +=
        (i.width ?? 0) * (i.height ?? 0) * 4 * (t.generateMipmaps ? 4 / 3 : 1);
    }
    return bytes + this.allMaterials.size * 1024;
  }
  dispose() {
    this.disposed = true;
    for (const g of this.geometries) g.dispose();
    for (const m of this.allMaterials) m.dispose();
    for (const t of this.allTextures) t.dispose();
    this.meshes.clear();
    this.textures.clear();
    this.materials.clear();
    this.geometries.clear();
    this.allMaterials.clear();
    this.allTextures.clear();
  }
}
