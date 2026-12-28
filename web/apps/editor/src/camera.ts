import * as T from 'three'
import { along, wallLength, wallIds, wallPosition, type Position, type Room } from '@bluecafe/core'
const up = new T.Vector3(0, 1, 0)
export const vector = (p: Position) => new T.Vector3(p.x, p.y, -p.z)
const fromWorld = (p: T.Vector3) => ({ x: p.x, y: p.y, z: -p.z })
export const center = (r: Room) => new T.Vector3(r.centerX ?? 0, r.wallHeight / 2, -(r.centerZ ?? 0))
export const bounds = (r: Room) =>
  new T.Box3().setFromCenterAndSize(center(r), new T.Vector3(r.width, r.wallHeight, r.depth))
export function frame(
  camera: T.OrthographicCamera,
  r: Room,
  aspect: number,
  points: T.Vector3[],
  wall?: string,
  top = false,
  padding = 1.09,
) {
  const c = center(r)
  const direction = wall
    ? c.clone().sub(vector(wallPosition(r, wall, wallLength(r, wall) / 2, r.wallHeight / 2)))
    : top
      ? up
      : new T.Vector3(1, 0.95, 1.4)
  const box = new T.Box3().setFromPoints(points)
  const radius = Math.max(50, box.getSize(new T.Vector3()).length() + 50)
  camera.up.set(0, top ? 0 : 1, top ? -1 : 0)
  camera.position.copy(c).addScaledVector(direction.clone().normalize(), radius)
  camera.lookAt(c)
  camera.updateMatrixWorld()
  const local = new T.Box3().setFromPoints(
    points.map((v) => v.clone().applyMatrix4(camera.matrixWorldInverse)),
  )
  const size = local.getSize(new T.Vector3()),
    mid = local.getCenter(new T.Vector3())
  camera.translateX(mid.x)
  camera.translateY(mid.y)
  const half = Math.max(0.25, (Math.max(size.y, size.x / aspect) * padding) / 2)
  camera.zoom = 1
  camera.left = -half * aspect
  camera.right = half * aspect
  camera.top = half
  camera.bottom = -half
  camera.near = 0.01
  camera.far = radius * 4
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}
export class Rig {
  orbit = new T.OrthographicCamera()
  fly = new T.PerspectiveCamera(55, 1, 0.01, 5000)
  top?: T.OrthographicCamera
  speed = 3
  flying = false
  width = 1
  height = 1
  keys = new Set<string>()
  get camera() {
    return this.flying ? this.fly : this.orbit
  }
  get aspect() {
    return this.width / this.height
  }
  resize(w: number, h: number) {
    this.width = w
    this.height = h
    this.fly.aspect = this.aspect
    this.fly.updateProjectionMatrix()
    for (const cam of [this.orbit, this.top])
      if (cam) {
        cam.right = cam.top * this.aspect
        cam.left = -cam.right
        cam.updateProjectionMatrix()
      }
  }
  enter(room: Room) {
    this.flying = true
    this.fly.rotation.order = 'YXZ'
    this.fly.position.copy(center(room))
    this.fly.position.y = Math.min(1.55, room.wallHeight * 0.6)
    this.fly.position.z += room.depth * 0.38
    this.fly.rotation.set(-0.08, 0.22, 0)
    this.fly.updateMatrixWorld()
  }
  tick(dt: number) {
    const k = (s: string) => Number(this.keys.has(s))
    const v = new T.Vector3(k('d') - k('a'), k('e') - k('q'), k('s') - k('w')).applyAxisAngle(
      up,
      this.fly.rotation.y,
    )
    if (v.lengthSq() === 0) return false
    this.fly.position.addScaledVector(v.normalize(), dt * this.speed * (k('shift') ? 3 : 1))
    this.fly.updateMatrixWorld()
    return true
  }
  ray(x: number, y: number) {
    const ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2((x / this.width) * 2 - 1, 1 - (y / this.height) * 2), this.camera)
    return ray
  }
  project = (p: Position) => {
    const v = vector(p).project(this.camera)
    return { x: ((1 + v.x) * this.width) / 2, y: ((1 - v.y) * this.height) / 2 }
  }
  floor(x: number, y: number, level = 0) {
    const ray = this.ray(x, y).ray
    const point = ray.intersectPlane(new T.Plane(up, -level), new T.Vector3())
    return fromWorld(point ?? ray.at(1, new T.Vector3()))
  }
  wall(x: number, y: number, r: Room) {
    const ray = this.ray(x, y).ray
    let best = Infinity,
      hit = { wallId: 'back', along: 0, elevation: 0 }
    for (const wallId of wallIds) {
      const mid = vector(wallPosition(r, wallId, wallLength(r, wallId) / 2, r.wallHeight / 2))
      const inward = center(r).sub(mid).normalize()
      if (ray.direction.dot(inward) >= -1e-5) continue
      const p = ray.intersectPlane(
        new T.Plane().setFromNormalAndCoplanarPoint(inward, mid),
        new T.Vector3(),
      )
      if (!p) continue
      const a = along(r, wallId, fromWorld(p))
      const score =
        Math.max(0, -a, a - wallLength(r, wallId)) * 5 +
        Math.max(0, -p.y, p.y - r.wallHeight) +
        Math.abs(p.y - r.wallHeight / 2) * 0.001
      if (score < best) {
        hit = { wallId, along: a, elevation: p.y }
        best = score
      }
    }
    return hit
  }
  drag(dx: number, dy: number, rotate: boolean, room: Room) {
    const cam = this.orbit
    if (this.flying) {
      this.fly.rotation.y -= dx * 0.0035
      this.fly.rotation.x = T.MathUtils.clamp(this.fly.rotation.x - dy * 0.0035, -1.55, 1.55)
    } else if (rotate) {
      this.top = undefined
      const c = center(room),
        back = cam.getWorldDirection(new T.Vector3()).negate()
      const yaw = Math.atan2(back.x, back.z) - dx * 0.006
      const pitch = T.MathUtils.clamp(Math.asin(back.y) + dy * 0.006, 0.0873, 1.4835)
      const old = cam.quaternion.clone()
      cam.quaternion.setFromEuler(new T.Euler(-pitch, yaw, 0, 'YXZ'))
      cam.position.sub(c).applyQuaternion(old.invert()).applyQuaternion(cam.quaternion).add(c)
    } else {
      const step = (cam.top * 2) / this.height / cam.zoom
      cam.translateX(-dx * step)
      cam.translateY(dy * step)
    }
    this.camera.updateMatrixWorld()
  }
  zoom(factor: number, x = this.width / 2, y = this.height / 2) {
    if (this.flying) {
      this.speed = T.MathUtils.clamp(this.speed * factor, 0.25, 25)
      return
    }
    const cam = this.orbit,
      prev = this.floor(x, y)
    cam.zoom = T.MathUtils.clamp(cam.zoom * factor, 0.15, Math.max(cam.top * 4, 1))
    cam.updateProjectionMatrix()
    const next = this.floor(x, y)
    if (Math.abs(cam.getWorldDirection(new T.Vector3()).y) > 0.001)
      cam.position.add(vector(prev).sub(vector(next)))
    cam.updateMatrixWorld()
  }
}
