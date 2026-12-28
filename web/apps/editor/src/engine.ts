import * as T from 'three'
import { CafeScene } from '@bluecafe/renderer'
import { extentEqual, type Catalog, type Layout } from '@bluecafe/core'
import { get, set, viewport, fileUrl, useEditor, type CameraControl } from './state'
import { frame, Rig } from './camera'
import { Outline } from './outline'

function renderer(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { alpha: false, antialias: true, stencil: true })
  if (!context)
    throw Error('WebGL 2 is unavailable. Check the graphics driver and WebView hardware acceleration.')
  if (!context.getContextAttributes()?.stencil || context.getParameter(context.STENCIL_BITS) < 1)
    throw Error(
      'The WebGL 2 context lacks a stencil buffer. Window and wall rendering requires stencil support.',
    )
  const gl = new T.WebGLRenderer({
    context,
    canvas,
    alpha: false,
    antialias: true,
    stencil: true,
    preserveDrawingBuffer: false,
  })
  gl.outputColorSpace = T.SRGBColorSpace
  gl.setClearColor(0xe0f2ff)
  return gl
}
export async function thumbnail(layout: Layout, catalog: Catalog, gl: T.WebGLRenderer) {
  const model = new CafeScene(new T.Scene(), catalog, fileUrl)
  try {
    await model.sync(layout)
    const camera = new T.OrthographicCamera()
    frame(camera, layout.room, 1.6, model.framingPoints())
    model.sampleAnimationsAt(0)
    model.render(gl, camera)
    if (model.diagnostics.some((msg) => !msg.includes('ANIMATION_PARTIAL')))
      throw Error(model.diagnostics.join(' '))
    return gl.domElement.toDataURL('image/webp', 0.94)
  } finally {
    model.dispose()
  }
}
export function thumbnailRenderer() {
  const gl = renderer(document.createElement('canvas'))
  gl.setSize(640, 400, false)
  return gl
}

export class Engine implements CameraControl {
  gl: T.WebGLRenderer
  model: CafeScene
  rig = new Rig()
  outline = new Outline()
  disposeWatch: () => void
  resizeObserver: ResizeObserver
  dirty = true
  disposed = false
  following = true
  loading = false
  next?: Layout
  last?: Layout
  currentDoc = ''
  lastClock = 0
  time = 0
  raf = 0
  previewUntil = 0
  previewFence: WebGLSync | null = null
  constructor(
    public canvas: HTMLCanvasElement,
    public update: () => void,
  ) {
    this.gl = renderer(canvas)
    this.gl.setPixelRatio(Math.min(devicePixelRatio, get().pixelRatio))
    this.model = new CafeScene(new T.Scene(), get().packs.catalog, fileUrl)
    this.resizeObserver = new ResizeObserver(() => {
      const w = canvas.clientWidth,
        h = canvas.clientHeight
      if (!w || !h) return
      this.gl.setSize(w, h, false)
      this.rig.resize(w, h)
      if (this.last && this.following) this.fit()
      this.invalidate()
    })
    this.resizeObserver.observe(canvas)
    this.disposeWatch = useEditor.subscribe((s, prev) => {
      if (s.pixelRatio !== prev.pixelRatio) {
        this.gl.setPixelRatio(Math.min(devicePixelRatio, s.pixelRatio))
        this.dirty = true
      }
      if (s.walk !== prev.walk) {
        if (s.walk) this.rig.enter(s.layout.room)
        else {
          this.rig.flying = false
          this.rig.keys.clear()
        }
      }
      if (s.layout !== prev.layout || s.preview !== prev.preview || s.documentId !== prev.documentId) {
        // Keep overlays at CSS resolution. Bound only the moving WebGL
        // buffer, then redraw at the configured resolution when motion stops.
        this.previewUntil = s.preview?.ids.length ? performance.now() + 750 : 0
        this.next = s.preview?.result.success ? s.preview.candidate : s.layout
        void this.sync()
      }
      if (s.mode !== prev.mode) this.model.setStudio(s.mode === 'Studio')
      if (
        s.mode !== prev.mode ||
        s.walk !== prev.walk ||
        s.selection !== prev.selection ||
        s.snapshot !== prev.snapshot ||
        s.blockers !== prev.blockers ||
        s.paused !== prev.paused
      )
        this.dirty = true
    })
    this.next = get().layout
    void this.sync()
    viewport.current = this
    this.raf = requestAnimationFrame(this.loop)
  }
  async sync() {
    if (this.loading || this.disposed) return
    this.loading = true
    try {
      while (this.next && !this.disposed) {
        const layout = this.next
        this.next = undefined
        const { documentId, preview, items } = get()
        const reset =
          documentId !== this.currentDoc ||
          !this.last ||
          (!preview && !extentEqual(this.last.room, layout.room))
        if (reset) set({ rendering: true })
        await this.model.sync(layout)
        if (this.disposed) return
        this.model.setStudio(get().mode === 'Studio')
        if (!preview) this.last = layout
        this.currentDoc = documentId
        if (reset && !preview) {
          this.rig.top = undefined
          this.fit()
        }
        const animated = layout.instances.some((i) => !!items.get(i.furnitureId)?.animationPath)
        this.animated = animated
        this.model.sampleAnimationsAt(this.time)
        this.invalidate()
        if (!this.next) {
          const diagnostics = [...new Set(this.model.diagnostics)]
          const current = get()
          if (
            current.rendering ||
            current.diagnostics.length !== diagnostics.length ||
            diagnostics.some((message, i) => message !== current.diagnostics[i])
          )
            set({ rendering: false, diagnostics })
        }
      }
    } catch (e) {
      if (!this.disposed) set({ rendering: false, diagnostics: [String(e)] })
    } finally {
      this.loading = false
      if (this.next && !this.disposed) void this.sync()
    }
  }
  animated = false
  invalidate = () => {
    this.dirty = true
    this.update()
  }
  fit = (wall?: string) => {
    if (wall) this.rig.top = undefined
    frame(
      this.rig.orbit,
      get().layout.room,
      this.rig.aspect,
      this.model.framingPoints(),
      wall,
      !!this.rig.top,
      1.18,
    )
    this.following = !wall
    this.invalidate()
  }
  zoom = (factor: number, x?: number, y?: number) => {
    this.following = false
    this.rig.zoom(factor, x, y)
    this.invalidate()
  }
  overhead = () => {
    if (this.rig.top) {
      this.rig.orbit.copy(this.rig.top)
      this.rig.top = undefined
      this.following = false
      this.invalidate()
    } else {
      this.rig.top = this.rig.orbit.clone()
      this.fit()
    }
  }
  state = () => ({
    position: this.rig.camera.position.toArray(),
    rotation: this.rig.camera.quaternion.toArray(),
    zoom: this.rig.camera.zoom,
    top: this.rig.orbit.top,
    aspect: this.rig.aspect,
    walk: this.rig.flying,
  })
  pick(x: number, y: number) {
    const ray = this.rig.ray(x, y)
    const hits: { id: string; distance: number }[] = []
    for (const [id, obj] of this.model.objects) {
      if (!obj.visible || obj.userData.noPick) continue
      const hit = ray.intersectObject(obj, true).find((h) => h.object.visible && !h.object.userData.noPick)
      if (hit) hits.push({ id, distance: hit.distance })
    }
    return hits.sort((a, b) => a.distance - b.distance).map((h) => h.id)
  }
  loop = (now: number) => {
    if (this.disposed) return
    const dt = Math.min(0.1, (now - this.lastClock) / 1000)
    this.lastClock = now
    const { paused, walk, view, snapshot, selection, blockers, preview } = get()
    if (walk && this.rig.tick(dt)) this.invalidate()
    if (!paused && this.animated && !this.loading) {
      this.time += dt
      this.model.sampleAnimationsAt(this.time)
      this.dirty = true
    }
    if (this.previewUntil && now >= this.previewUntil) {
      this.previewUntil = 0
      this.dirty = true
    }
    if (this.dirty && this.last && view !== '2D' && !this.loading) {
      // Don't queue stale previews behind a frame the GPU is still drawing.
      // Keep dirty set so the next frame presents the latest candidate.
      const context = this.gl.getContext() as WebGL2RenderingContext
      if (this.previewFence) {
        if (
          this.previewUntil &&
          context.clientWaitSync(this.previewFence, 0, 0) === context.TIMEOUT_EXPIRED
        ) {
          this.raf = requestAnimationFrame(this.loop)
          return
        }
        context.deleteSync(this.previewFence)
        this.previewFence = null
      }
      this.dirty = false
      const ratio = Math.min(devicePixelRatio, get().pixelRatio)
      const limit = this.previewUntil ? Math.sqrt((1024 * 640) / (this.rig.width * this.rig.height)) : ratio
      const target = Math.min(ratio, limit)
      if (this.gl.getPixelRatio() !== target) this.gl.setPixelRatio(target)
      const c = this.rig.camera
      this.model.render(this.gl, c)
      const ids = blockers.length ? blockers : (preview?.ids ?? selection)
      if (!snapshot && !walk && ids.length)
        this.outline.render(
          this.gl,
          c,
          ids.map((id) => this.model.objects.get(id)),
          blockers.length || (preview && !preview.result.success)
            ? '#ff665b'
            : preview
              ? '#68efaf'
              : '#e0e4ff',
        )
      if (this.previewUntil) this.previewFence = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0)
    }
    this.raf = requestAnimationFrame(this.loop)
  }
  capture = async (width: number, height: number, seconds?: number, fit = true, linear = false) => {
    if (
      ![width, height].every((v) => Number.isInteger(v) && v >= 32 && v <= 4096) ||
      (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 0))
    )
      throw Error('Invalid capture dimensions or time')
    if (get().preview) throw Error('Finish the active edit before capturing')
    const start = Date.now()
    while (this.loading || this.next) {
      if (Date.now() - start > 20000) throw Error('Scene is still loading')
      await new Promise((r) => setTimeout(r, 20))
    }
    if (this.disposed) throw Error('Editor is closed')
    const { model, rig, gl } = this
    const ratio = gl.getPixelRatio()
    try {
      // Sample before fitting so animated bounds depend only on the requested time.
      model.sampleAnimationsAt(seconds ?? this.time)
      const camera = fit ? new T.OrthographicCamera() : rig.camera.clone()
      if (fit)
        frame(camera as T.OrthographicCamera, get().layout.room, width / height, model.framingPoints())
      else if (camera instanceof T.PerspectiveCamera) camera.aspect = width / height
      else {
        camera.right = (camera.top * width) / height
        camera.left = -camera.right
      }
      camera.updateProjectionMatrix()
      if (linear) {
        gl.outputColorSpace = T.LinearSRGBColorSpace
        gl.setClearColor(new T.Color(0.75, 0.89, 1))
      }
      gl.setPixelRatio(1)
      gl.setSize(width, height, false)
      model.render(gl, camera)
      return this.canvas.toDataURL('image/png')
    } finally {
      gl.outputColorSpace = T.SRGBColorSpace
      gl.setClearColor(0xe0f2ff)
      gl.setSize(rig.width, rig.height, false)
      gl.setPixelRatio(ratio)
      model.sampleAnimationsAt(this.time)
      model.updateCamera(rig.camera)
      this.dirty = true
    }
  }
  dispose() {
    this.disposed = true
    this.disposeWatch()
    this.resizeObserver.disconnect()
    cancelAnimationFrame(this.raf)
    if (this.previewFence) (this.gl.getContext() as WebGL2RenderingContext).deleteSync(this.previewFence)
    this.model.dispose()
    this.gl.resetState()
    this.gl.dispose()
    this.outline.dispose()
    if (viewport.current === this) viewport.current = undefined
  }
}
