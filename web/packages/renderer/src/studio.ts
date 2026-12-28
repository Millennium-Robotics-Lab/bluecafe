import * as THREE from "three";
import {
  EffectComposer,
  RenderPass,
  ShaderPass,
  UnrealBloomPass,
} from "three-stdlib";
import { N8AOPass } from "n8ao";
import { BakedMaterial } from "./resources.js";
export class StudioRenderer {
  private composer: EffectComposer;
  private bloomComposer: EffectComposer;
  private ao: N8AOPass;
  private bloomRender: RenderPass;
  private bloom: UnrealBloomPass;
  private combine: ShaderPass;
  private copy: ShaderPass;
  private width = 0;
  private height = 0;
  private black = new Map<BakedMaterial, BakedMaterial>();
  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      stencilBuffer: true,
      depthBuffer: true,
    });
    this.composer = new EffectComposer(renderer, target);
    this.ao = new N8AOPass(scene, camera, 1, 1);
    this.ao.configuration.stencil = true;
    this.ao.configuration.aoRadius = 0.35;
    this.ao.configuration.distanceFalloff = 1;
    this.ao.configuration.intensity = 1.4;
    this.ao.configuration.color = new THREE.Color(0x24304a);
    this.ao.configuration.gammaCorrection = true;
    this.ao.configuration.halfRes = true;
    this.ao.configuration.transparencyAware = false;
    // N8AO 1.10's compatibility target exposes texture as an array. Three
    // r187 reads texture.mipmaps during setup and expects the first texture.
    // Keep N8AO's depth/normal attachments on a native multiple render target.
    const legacy = this.ao.depthDownsampleTarget;
    if (Array.isArray(legacy.texture)) {
      const downsample = new THREE.WebGLRenderTarget(1, 1, {
        count: 2,
        depthBuffer: false,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      });
      downsample.textures[0].format = THREE.RedFormat;
      downsample.textures[0].type = THREE.FloatType;
      downsample.textures[1].type = THREE.HalfFloatType;
      legacy.dispose();
      this.ao.depthDownsampleTarget = downsample;
    }
    this.composer.addPass(this.ao);
    this.bloomComposer = new EffectComposer(
      renderer,
      new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        stencilBuffer: true,
      }),
    );
    this.bloomComposer.renderToScreen = false;
    this.bloomRender = new RenderPass(scene, camera);
    this.bloomComposer.addPass(this.bloomRender);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.55, 0.35);
    this.bloomComposer.addPass(this.bloom);
    this.combine = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, bloom: { value: null } },
      vertexShader:
        "varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader:
        "uniform sampler2D tDiffuse;uniform sampler2D bloom;varying vec2 vUv;void main(){vec4 base=texture2D(tDiffuse,vUv);gl_FragColor=vec4(base.rgb+texture2D(bloom,vUv).rgb*.16,base.a);}",
    });
    this.composer.addPass(this.combine);
    this.copy = new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader:
        "varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader:
        "uniform sampler2D tDiffuse;varying vec2 vUv;void main(){gl_FragColor=texture2D(tDiffuse,vUv);}",
    });
  }
  render(camera: THREE.Camera) {
    const previousTarget = this.renderer.getRenderTarget(),
      viewport = this.renderer.getViewport(new THREE.Vector4()),
      scissor = this.renderer.getScissor(new THREE.Vector4()),
      scissorTest = this.renderer.getScissorTest(),
      autoClear = this.renderer.autoClear;
    try {
      this.renderer.setScissorTest(false);
      this.renderer.autoClear = true;
      const size = previousTarget
        ? new THREE.Vector2(previousTarget.width, previousTarget.height)
        : this.renderer.getDrawingBufferSize(new THREE.Vector2());
      if (size.x !== this.width || size.y !== this.height) {
        this.width = size.x;
        this.height = size.y;
        this.composer.setPixelRatio(1);
        this.composer.setSize(size.x, size.y);
        this.bloomComposer.setPixelRatio(1);
        this.bloomComposer.setSize(
          Math.max(1, Math.round(size.x / 2)),
          Math.max(1, Math.round(size.y / 2)),
        );
      }
      this.ao.configuration.gammaCorrection =
        this.renderer.outputColorSpace === THREE.SRGBColorSpace;
      this.ao.camera = camera;
      this.bloomRender.camera = camera;
      const swapped: {
          mesh: THREE.Mesh;
          material: THREE.Material | THREE.Material[];
        }[] = [],
        hidden: THREE.Object3D[] = [];
      const background = this.scene.background;
      const used = new Set<BakedMaterial>();
      this.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const m = o.material;
        if (!(m instanceof BakedMaterial)) {
          if (o.visible) {
            o.visible = false;
            hidden.push(o);
          }
          return;
        }
        if (m.userData.isScreen || /emission|_emissive|_light/i.test(m.name))
          return;
        used.add(m);
        let black = this.black.get(m);
        if (!black) {
          black = m.clone();
          black.uniforms.tint.value = new THREE.Vector4(
            0,
            0,
            0,
            m.uniforms.tint.value.w,
          );
          black.uniforms.studio.value = 0;
          this.black.set(m, black);
        }
        swapped.push({ mesh: o, material: m });
        o.material = black;
      });
      try {
        this.scene.background = new THREE.Color(0);
        this.bloomComposer.render();
      } finally {
        this.scene.background = background;
        for (const { mesh, material } of swapped) mesh.material = material;
        for (const o of hidden) o.visible = true;
      }
      for (const [source, black] of this.black)
        if (!used.has(source)) {
          black.dispose();
          this.black.delete(source);
        }
      this.combine.uniforms.bloom.value = this.bloomComposer.readBuffer.texture;
      this.composer.renderToScreen = !previousTarget;
      this.composer.render();
      if (previousTarget)
        this.copy.render(
          this.renderer,
          previousTarget,
          this.composer.readBuffer,
        );
    } finally {
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.setViewport(viewport);
      this.renderer.setScissor(scissor);
      this.renderer.setScissorTest(scissorTest);
      this.renderer.autoClear = autoClear;
    }
  }
  dispose() {
    this.composer.dispose();
    this.bloomComposer.dispose();
    this.ao.dispose();
    this.bloom.dispose();
    this.combine.dispose();
    this.copy.dispose();
    for (const m of this.black.values()) m.dispose();
    this.black.clear();
  }
}
