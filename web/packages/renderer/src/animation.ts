import * as THREE from "three";
import type { Item } from "@bluecafe/core";
import {
  BakedMaterial,
  Resources,
  reflectPosition,
  reflectRotation,
} from "./resources.js";
export type TransformKey = { time: number; value: number[] };
export type FrameKey = { time: number; value: number };
export type ScreenTrack = {
  name: string;
  nodePath: string;
  localPosition: number[];
  localRotation: number[];
  localScale: number[];
  tilesX: number;
  tilesY: number;
  duration: number;
  startDelay: number;
  lifetime: number;
  loop: boolean;
  burstTimes: number[];
  cycles: number;
  frameCurve: FrameKey[];
  size: number[];
  color: number[];
  sortingOrder: number;
  texturePath: string;
  blendMode: string;
  stepScroll: boolean;
  scrollSpeedU: number;
  scrollSpeedV: number;
};
export type AnimationData = {
  itemId: string;
  sourcePrefab: string;
  status: string;
  duration: number;
  fps: number;
  loop: boolean;
  screenTracks: ScreenTrack[];
  transformTracks: {
    partIndex: number;
    positionKeys: TransformKey[];
    rotationKeys: TransformKey[];
    scaleKeys: TransformKey[];
  }[];
  unsupportedReasons?: string[];
  missingDependencies?: string[];
};
export function keyPair(
  keys: TransformKey[],
  time: number,
): [TransformKey, TransformKey, number] {
  let left = 0,
    right = keys.length - 1;
  while (left + 1 < right) {
    const mid = (left + right) >> 1;
    if (keys[mid].time <= time) left = mid;
    else right = mid;
  }
  const b = keys[Math.min(left + 1, keys.length - 1)];
  return [
    keys[left],
    b,
    b.time === keys[left].time
      ? 0
      : Math.max(
          0,
          Math.min(1, (time - keys[left].time) / (b.time - keys[left].time)),
        ),
  ];
}
export function frameAt(keys: FrameKey[], time: number) {
  if (!keys.length) return time;
  for (let i = 1; i < keys.length; i++)
    if (time <= keys[i].time) {
      const a = keys[i - 1],
        b = keys[i],
        t = Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time)));
      return a.value + (b.value - a.value) * t;
    }
  return keys[keys.length - 1].value;
}
export function concurrentBursts(t: ScreenTrack) {
  const n = Math.max(1, t.burstTimes.length),
    periods = t.loop ? Math.floor(t.lifetime / t.duration) : 0,
    remainder = t.lifetime - periods * t.duration;
  const at = (i: number) =>
    (t.burstTimes[i % n] ?? 0) + (i >= n ? t.duration : 0);
  let maximum = 0,
    left = 0;
  for (let i = 0; i < (t.loop ? 2 * n : n); i++) {
    while (left <= i && at(i) - at(left) >= remainder) left++;
    maximum = Math.max(maximum, i - left + 1);
  }
  const total = periods * n + maximum;
  if (total > 8192)
    throw new Error("SURFACE_BUDGET: too many screen particles");
  return Math.max(1, total);
}
export function particleAges(t: ScreenTrack, seconds: number) {
  const elapsed = seconds - t.startDelay,
    out: number[] = [];
  if (elapsed < 0) return out;
  for (const burst of t.burstTimes.length ? t.burstTimes : [0]) {
    const since = elapsed - burst;
    if (since < 0) break;
    let age = t.loop ? since % t.duration : since;
    while (age < t.lifetime && age <= since) {
      out.push(age);
      if (!t.loop) break;
      age += t.duration;
      if (out.length > 8192)
        throw new Error("SURFACE_BUDGET: too many screen particles");
    }
  }
  return out;
}
export class AnimationPlayer {
  screens: THREE.Mesh<THREE.BufferGeometry, BakedMaterial>[][] = [];
  time = 0;
  owned: THREE.BufferGeometry[] = [];
  constructor(
    public data: AnimationData,
    public parts: THREE.Object3D[],
  ) {}
  static async create(
    item: Item,
    parent: THREE.Object3D,
    parts: THREE.Object3D[],
    resources: Resources,
  ) {
    const data = await resources.json<AnimationData>(item, item.animationPath!);
    if (data.itemId !== item.id || data.sourcePrefab !== item.sourcePrefab)
      throw new Error("Animation source does not match item");
    const player = new AnimationPlayer(data, parts);
    const pending: THREE.Object3D[] = [];
    try {
      for (const t of data.transformTracks)
        if (!parts[t.partIndex])
          throw new Error("Animation part index unavailable");
      // At equal depth and sortingOrder the Unity captures composite newer
      // screen materials first. Keep that tie-break local to coincident planes.
      const planeLayers = new Map<string, number>();
      for (const t of data.screenTracks) {
        const plane = [t.sortingOrder, ...t.localPosition].join(":");
        const layer = planeLayers.get(plane) ?? 0;
        planeLayers.set(plane, layer + 1);
        const order =
          3000 + (t.sortingOrder - layer / data.screenTracks.length) * 0.001;
        const texture = await resources.texture(item, t.texturePath, true),
          screens: THREE.Mesh<THREE.BufferGeometry, BakedMaterial>[] = [];
        const quad = new THREE.PlaneGeometry(1, 1);
        player.owned.push(quad);
        for (let slot = 0; slot < concurrentBursts(t); slot++) {
          const m = new BakedMaterial(
            texture,
            { name: t.name, color: t.color },
            true,
          );
          m.side = THREE.DoubleSide;
          m.depthWrite = false;
          if (["add", "additive"].includes(t.blendMode)) {
            m.blending = THREE.CustomBlending;
            m.blendSrc = THREE.SrcAlphaFactor;
            m.blendDst = THREE.OneFactor;
          } else if (t.blendMode === "premultiplied") {
            m.blending = THREE.CustomBlending;
            m.blendSrc = THREE.OneFactor;
            m.blendDst = THREE.OneMinusSrcAlphaFactor;
          } else if (t.blendMode === "multiply") {
            m.blending = THREE.CustomBlending;
            m.blendSrc = THREE.DstColorFactor;
            m.blendDst = THREE.ZeroFactor;
          } else if (t.blendMode === "opaque") m.blending = THREE.NoBlending;
          resources.allMaterials.add(m);
          const mesh = new THREE.Mesh(quad, m);
          mesh.name = t.nodePath + " [screen]";
          mesh.position.copy(reflectPosition(t.localPosition));
          mesh.quaternion.copy(reflectRotation(t.localRotation));
          mesh.scale.set(
            t.localScale[0] * t.size[0],
            t.localScale[1] * t.size[1],
            t.localScale[2],
          );
          mesh.renderOrder = order;
          mesh.userData.noPick = true;
          mesh.userData.noFrame = true;
          screens.push(mesh);
          pending.push(mesh);
        }
        player.screens.push(screens);
      }
      for (const mesh of pending) parent.add(mesh);
      player.sample(0);
      return player;
    } catch (error) {
      player.dispose();
      throw error;
    }
  }
  sample(seconds: number) {
    this.time = seconds;
    const d = this.data,
      time = d.loop ? seconds % d.duration : Math.min(seconds, d.duration);
    for (const t of d.transformTracks) {
      const part = this.parts[t.partIndex];
      for (const [keys, property] of [
        [t.positionKeys, "position"],
        [t.scaleKeys, "scale"],
      ] as const)
        if (keys.length) {
          const [a, b, m] = keyPair(keys, time);
          const v = new THREE.Vector3(
            ...(a.value as [number, number, number]),
          ).lerp(
            new THREE.Vector3(...(b.value as [number, number, number])),
            m,
          );
          if (property === "position") v.z *= -1;
          part[property].copy(v);
        }
      if (t.rotationKeys.length) {
        const [a, b, m] = keyPair(t.rotationKeys, time);
        part.quaternion
          .copy(reflectRotation(a.value))
          .slerp(reflectRotation(b.value), m);
      }
    }
    d.screenTracks.forEach((t, i) => {
      const ages = particleAges(t, seconds);
      this.screens[i].forEach((mesh, slot) => {
        mesh.visible = slot < ages.length;
        if (!mesh.visible) return;
        const age = ages[slot];
        let progress = frameAt(t.frameCurve, age / t.lifetime) * t.cycles;
        if (progress > 1 || t.cycles > 1) progress = ((progress % 1) + 1) % 1;
        const count = t.tilesX * t.tilesY,
          frame = Math.max(
            0,
            Math.min(count - 1, Math.floor(progress * count)),
          ),
          u = 1 / t.tilesX,
          v = 1 / t.tilesY,
          scroll = t.stepScroll ? Math.floor(age * d.fps) / d.fps : age;
        mesh.material.uniforms.uvTransform.value.set(
          u,
          v,
          (frame % t.tilesX) * u,
          (t.tilesY - 1 - Math.floor(frame / t.tilesX)) * v,
        );
        mesh.material.uniforms.sheetScroll.value.set(
          scroll * t.scrollSpeedU,
          scroll * t.scrollSpeedV,
          1,
        );
        mesh.material.uniforms.tint.value.fromArray(t.color);
      });
    });
  }
  dispose() {
    for (const screens of this.screens)
      for (const screen of screens) {
        screen.removeFromParent();
        screen.material.dispose();
      }
    for (const g of this.owned) g.dispose();
  }
}
