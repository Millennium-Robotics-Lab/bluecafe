declare module "n8ao" {
  import type {
    Scene,
    Camera,
    Color,
    WebGLRenderer,
    WebGLRenderTarget,
  } from "three";
  import { Pass } from "three-stdlib";
  export class N8AOPass extends Pass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    camera: Camera;
    depthDownsampleTarget: WebGLRenderTarget;
    scene: Scene;
    configuration: Record<string, number | boolean | Color>;
    setQualityMode(mode: string): void;
    setSize(width: number, height: number): void;
    dispose(): void;
    render(
      renderer: WebGLRenderer,
      writeBuffer: WebGLRenderTarget,
      readBuffer: WebGLRenderTarget,
      deltaTime: number,
      maskActive: boolean,
    ): void;
  }
}
