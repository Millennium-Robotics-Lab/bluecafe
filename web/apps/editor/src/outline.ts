import * as T from 'three'
// Draw the union of selected meshes into a separate mask, leaving the room's
// stencil buffer and all source materials untouched.
export class Outline {
  target = new T.WebGLRenderTarget(1, 1)
  mask = new T.Scene()
  solid = new T.MeshBasicMaterial({ side: T.DoubleSide })
  overlay = new T.Scene()
  ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  ink = new T.ShaderMaterial({
    uniforms: {
      mask: { value: this.target.texture },
      stepSize: { value: new T.Vector2() },
      tint: { value: new T.Color() },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: 'varying vec2 v; void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `varying vec2 v; uniform sampler2D mask;uniform vec2 stepSize;uniform vec3 tint;
 void main(){
 float inner=texture2D(mask,v).a;
 float outer=0.;
 for(int i=0;i<12;i++){
 float a=float(i)*.5235987756;
 outer=max(outer,texture2D(mask,v+vec2(cos(a),sin(a))*stepSize).a);
 }
 gl_FragColor=vec4(tint, max(outer-inner,inner*.08));
 #include <colorspace_fragment>
 }`,
  })
  quad = new T.Mesh(new T.PlaneGeometry(2, 2), this.ink)
  constructor() {
    this.overlay.add(this.quad)
  }
  render(gl: T.WebGLRenderer, camera: T.Camera, objects: (T.Object3D | undefined)[], color: string) {
    this.mask.clear()
    for (const obj of objects)
      obj?.traverseVisible((o) => {
        if (!(o instanceof T.Mesh) || o.userData.noPick) return
        const m = new T.Mesh(o.geometry, this.solid)
        m.matrixAutoUpdate = false
        m.matrix.copy(o.matrixWorld)
        this.mask.add(m)
      })
    if (!this.mask.children.length) return
    const { width, height } = gl.domElement
    this.target.setSize(width, height)
    // Limit the 12-tap silhouette shader to the visible selection.
    const dpr = gl.getPixelRatio()
    const size = 2 * dpr
    const clip = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const bounds = new T.Box3().setFromObject(this.mask).applyMatrix4(clip)
    const left = Math.max(0, Math.floor(((bounds.min.x + 1) * width) / (2 * dpr)) - 4)
    const bottom = Math.max(0, Math.floor(((bounds.min.y + 1) * height) / (2 * dpr)) - 4)
    const right = Math.min(width / dpr, Math.ceil(((bounds.max.x + 1) * width) / (2 * dpr)) + 4)
    const top = Math.min(height / dpr, Math.ceil(((bounds.max.y + 1) * height) / (2 * dpr)) + 4)
    if (right <= left || top <= bottom) return
    this.ink.uniforms.stepSize.value.set(size / width, size / height)
    this.ink.uniforms.tint.value.set(color)
    const clear = gl.getClearColor(new T.Color()),
      alpha = gl.getClearAlpha(),
      auto = gl.autoClear
    const scissor = gl.getScissor(new T.Vector4()),
      test = gl.getScissorTest()
    try {
      gl.setClearColor(0, 0)
      gl.setRenderTarget(this.target)
      gl.render(this.mask, camera)
      gl.setRenderTarget(null)
      gl.autoClear = false
      gl.setScissor(left, bottom, right - left, top - bottom)
      gl.setScissorTest(true)
      gl.render(this.overlay, this.ortho)
    } finally {
      gl.setRenderTarget(null)
      gl.setClearColor(clear, alpha)
      gl.autoClear = auto
      gl.setScissor(scissor)
      gl.setScissorTest(test)
      this.mask.clear()
    }
  }
  dispose() {
    this.quad.geometry.dispose()
    this.solid.dispose()
    this.ink.dispose()
    this.target.dispose()
  }
}
