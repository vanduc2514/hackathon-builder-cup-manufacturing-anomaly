/**
 * Anchors the broken machine on a real desk or floor inside Fix Live with WebXR `immersive-ar`
 * (Chrome on ARCore Android). A reticle follows the surfaces ARCore finds; a tap places the same
 * animated `MachineScene` the camera overlay draws (fault marker, sparks, card), and it then stays
 * put as the technician walks around it. The Fix Live HUD stays on screen as the WebXR DOM overlay,
 * so the Copilot keeps working; `capture` hands it the camera image with the machine drawn in,
 * including the fault card, which is not shown on screen.
 */
import * as THREE from 'three';
import { MachineScene, type MachineState } from './machineScene';
import { clampOverlayScale } from './machineOverlay';
import type { FaultCard, FaultModel } from './faultModels';

/** Starting turn so the faulty spindle shows in a 3/4 view, as in the camera overlay. */
const BASE_YAW = -0.45;
/** Hit poses whose up vector is below this are walls, not desks or floors. */
const MIN_UP = 0.6;
const RETICLE_COLOR = 0x8b7bff;
/** Width of the frame `capture` returns, matching the camera frames sent to the Copilot. */
export const SURFACE_CAPTURE_WIDTH = 1024;
/** Backdrop of the captured frame when the browser does not share the camera image. */
const NO_CAMERA_BACKDROP = 0x2b2f3a;

/** WebXR Raw Camera Access (`camera-access`), not yet in @types/webxr. */
interface XRCameraImage {
  readonly width: number;
  readonly height: number;
}
type CameraView = XRView & { readonly camera?: XRCameraImage };
type CameraBinding = XRWebGLBinding & { getCameraImage?: (camera: XRCameraImage) => WebGLTexture | null };

export interface SurfaceSessionCallbacks {
  /** True while the reticle sits on a surface the machine can be placed on. */
  onHitChange?: (onSurface: boolean) => void;
  onPlaced?: () => void;
  onLoaded?: () => void;
  onError?: (message: string) => void;
  /** The session ended (Exit AR, the system back gesture, or an error). */
  onEnd?: () => void;
}

/** True when this browser can run WebXR `immersive-ar`, i.e. Chrome on an ARCore phone. */
export async function isSurfaceSessionSupported(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.xr) return false;
  try {
    return await navigator.xr.isSessionSupported('immersive-ar');
  } catch {
    return false;
  }
}

/** Yaw that turns an object at `at` so its front (+z) faces `viewer`, both in world space. */
export function yawToward(at: { x: number; z: number }, viewer: { x: number; z: number }): number {
  return Math.atan2(viewer.x - at.x, viewer.z - at.z);
}

/** Size of the captured frame: `width` wide at most, keeping the source aspect ratio. */
export function captureSize(sourceWidth: number, sourceHeight: number, width = SURFACE_CAPTURE_WIDTH): {
  width: number;
  height: number;
} {
  const scale = Math.min(1, width / Math.max(sourceWidth, 1));
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  };
}

const CAMERA_QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// The camera image holds sRGB values; decode them so the sRGB render target re-encodes them.
const CAMERA_QUAD_FRAGMENT = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(map, vUv).rgb;
  vec3 linear = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  gl_FragColor = vec4(linear, 1.0);
}`;

export class SurfaceSession {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 20);
  private readonly clock = new THREE.Clock();
  private readonly machine: MachineScene;
  /** Placed on the surface, turned to face the technician. */
  private readonly anchor = new THREE.Group();
  /** The technician's turn and pinch scale on top of the anchor. */
  private readonly spin = new THREE.Group();
  private readonly reticle = new THREE.Group();
  private readonly reticleMat = new THREE.MeshBasicMaterial({ color: RETICLE_COLOR, transparent: true });
  private readonly hitMatrix = new THREE.Matrix4();
  private readonly probeMatrix = new THREE.Matrix4();
  private readonly probeUp = new THREE.Vector3();
  private readonly hitPosition = new THREE.Vector3();
  private readonly viewerPosition = new THREE.Vector3();

  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private binding: CameraBinding | null = null;
  private hitValid = false;
  private placed = false;
  private ended = false;
  private pendingCaptures: Array<(canvas: HTMLCanvasElement | null) => void> = [];

  constructor(
    model: FaultModel,
    card: FaultCard,
    private readonly callbacks: SurfaceSessionCallbacks = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.xr.enabled = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(1.5, 3, 2);
    const fill = new THREE.DirectionalLight(0x8b7bff, 0.8);
    fill.position.set(-2, 1.5, -1.5);
    this.scene.add(key, fill);

    this.machine = new MachineScene(model, card, callbacks.onLoaded, callbacks.onError);
    this.spin.rotation.y = BASE_YAW;
    this.spin.add(this.machine.root);
    this.anchor.add(this.spin);
    this.anchor.visible = false;
    this.scene.add(this.anchor);

    const ring = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.09, 56), this.reticleMat);
    ring.rotation.x = -Math.PI / 2;
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.008, 24), this.reticleMat);
    dot.rotation.x = -Math.PI / 2;
    this.reticle.add(ring, dot);
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    this.scene.add(this.reticle);
  }

  /**
   * Starts the AR session with `overlayRoot` as the DOM overlay. Call it straight from a tap:
   * `requestSession` needs the user activation and is the first thing it does.
   */
  public async start(overlayRoot: HTMLElement): Promise<void> {
    if (!navigator.xr) throw new Error('WebXR is not available in this browser.');
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'camera-access'],
      domOverlay: { root: overlayRoot },
    });
    if (this.ended) {
      await session.end().catch(() => undefined);
      return;
    }
    this.session = session;
    session.addEventListener('select', this.onSelect);
    session.addEventListener('end', this.onSessionEnd);

    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);
    const viewerSpace = await session.requestReferenceSpace('viewer');
    if (!session.requestHitTestSource) throw new Error('Surface tracking is not available on this phone.');
    this.hitTestSource = (await session.requestHitTestSource({ space: viewerSpace })) ?? null;
    if (typeof XRWebGLBinding !== 'undefined') {
      this.binding = new XRWebGLBinding(session, this.renderer.getContext()) as CameraBinding;
    }
    this.renderer.setAnimationLoop(this.onFrame);
  }

  public setState(state: MachineState): void {
    this.machine.setState(state);
  }

  public rotateBy(radians: number): void {
    this.spin.rotation.y += radians;
  }

  public setScale(scale: number): void {
    this.spin.scale.setScalar(clampOverlayScale(scale));
  }

  /** Picks the machine up again so the next tap places it somewhere else. */
  public replace(): void {
    this.placed = false;
    this.anchor.visible = false;
  }

  /**
   * The camera image with the machine drawn where the technician sees it, read on the next AR
   * frame. Without camera access the machine is drawn over a plain backdrop instead.
   */
  public capture(): Promise<HTMLCanvasElement | null> {
    if (!this.session) return Promise.resolve(null);
    return new Promise((resolve) => this.pendingCaptures.push(resolve));
  }

  /** Ends the session; `onEnd` fires once it has closed. */
  public async stop(): Promise<void> {
    const session = this.session;
    if (!session) {
      this.finish();
      return;
    }
    await session.end().catch(() => this.finish());
  }

  public dispose(): void {
    void this.stop();
    this.finish();
    this.machine.dispose();
    this.reticle.traverse((obj) => (obj as THREE.Mesh).geometry?.dispose());
    this.reticleMat.dispose();
    this.renderer.dispose();
  }

  private finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.renderer.setAnimationLoop(null);
    this.hitTestSource?.cancel();
    this.hitTestSource = null;
    if (this.session) {
      this.session.removeEventListener('select', this.onSelect);
      this.session.removeEventListener('end', this.onSessionEnd);
    }
    this.session = null;
    this.binding = null;
    this.pendingCaptures.forEach((resolve) => resolve(null));
    this.pendingCaptures = [];
    this.callbacks.onEnd?.();
  }

  private readonly onSessionEnd = (): void => this.finish();

  private readonly onSelect = (): void => {
    if (this.placed || !this.hitValid) return;
    this.hitPosition.setFromMatrixPosition(this.hitMatrix);
    this.renderer.xr.getCamera().getWorldPosition(this.viewerPosition);
    this.anchor.position.copy(this.hitPosition);
    this.anchor.rotation.set(0, yawToward(this.hitPosition, this.viewerPosition), 0);
    this.anchor.visible = true;
    this.placed = true;
    this.setHit(false);
    this.callbacks.onPlaced?.();
  };

  private setHit(valid: boolean): void {
    this.reticle.visible = valid;
    if (valid !== this.hitValid) {
      this.hitValid = valid;
      this.callbacks.onHitChange?.(valid);
    }
  }

  private readonly onFrame = (_time: number, frame?: XRFrame): void => {
    const delta = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;
    this.machine.update(delta, elapsed);
    this.reticleMat.opacity = 0.62 + Math.sin(elapsed * 4) * 0.22;

    const space = this.renderer.xr.getReferenceSpace();
    if (frame && space && this.hitTestSource && !this.placed) {
      let found = false;
      for (const result of frame.getHitTestResults(this.hitTestSource)) {
        const pose = result.getPose(space);
        if (!pose) continue;
        this.probeMatrix.fromArray(pose.transform.matrix);
        this.probeUp.set(0, 1, 0).transformDirection(this.probeMatrix);
        if (this.probeUp.y > MIN_UP) {
          this.hitMatrix.copy(this.probeMatrix);
          found = true;
          break;
        }
      }
      if (found) {
        this.reticle.matrix.copy(this.hitMatrix);
        this.reticle.matrixWorldNeedsUpdate = true;
      }
      this.setHit(found);
    }

    this.renderer.render(this.scene, this.camera);
    if (frame && space && this.pendingCaptures.length > 0) this.flushCaptures(frame, space);
  };

  private flushCaptures(frame: XRFrame, space: XRReferenceSpace): void {
    const resolvers = this.pendingCaptures;
    this.pendingCaptures = [];
    let canvas: HTMLCanvasElement | null = null;
    try {
      canvas = this.renderCapture(frame, space);
    } catch {
      canvas = null;
    }
    resolvers.forEach((resolve) => resolve(canvas));
  }

  /**
   * Draws the camera image (when shared) and then the machine, seen from the phone, into an sRGB
   * render target and reads it back. The camera texture is only valid inside this XR frame.
   */
  private renderCapture(frame: XRFrame, space: XRReferenceSpace): HTMLCanvasElement | null {
    const view = frame.getViewerPose(space)?.views[0] as CameraView | undefined;
    const xrView = this.renderer.xr.getCamera().cameras[0];
    if (!view || !xrView) return null;

    const cameraImage = view.camera && this.binding?.getCameraImage ? view.camera : null;
    const cameraTexture = cameraImage ? (this.binding?.getCameraImage?.(cameraImage) ?? null) : null;
    const layer = this.session?.renderState.baseLayer;
    const source = cameraImage ?? { width: layer?.framebufferWidth ?? 1, height: layer?.framebufferHeight ?? 1 };
    const { width, height } = captureSize(source.width, source.height);

    const target = new THREE.WebGLRenderTarget(width, height, { colorSpace: THREE.SRGBColorSpace });
    const viewCamera = new THREE.PerspectiveCamera();
    viewCamera.matrixAutoUpdate = false;
    viewCamera.matrix.copy(xrView.matrixWorld);
    viewCamera.matrixWorldNeedsUpdate = true;
    viewCamera.projectionMatrix.copy(xrView.projectionMatrix);
    viewCamera.projectionMatrixInverse.copy(xrView.projectionMatrixInverse);

    const quadMap = new THREE.Texture();
    const quadMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: quadMap } },
      vertexShader: CAMERA_QUAD_VERTEX,
      fragmentShader: CAMERA_QUAD_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMat);
    quad.frustumCulled = false;
    const quadScene = new THREE.Scene();
    quadScene.add(quad);

    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousClear = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    const reticleShown = this.reticle.visible;
    renderer.xr.enabled = false;
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(NO_CAMERA_BACKDROP, 1);
      renderer.clear();
      if (cameraTexture) {
        // Hand three.js the browser's camera texture as an already-uploaded texture.
        const props = renderer.properties.get(quadMap) as { __webglTexture?: WebGLTexture; __webglInit?: boolean };
        props.__webglTexture = cameraTexture;
        props.__webglInit = true;
        renderer.render(quadScene, viewCamera);
      }
      renderer.autoClear = false;
      renderer.clearDepth();
      this.reticle.visible = false;
      this.machine.setCardVisible(true);
      renderer.render(this.scene, viewCamera);

      const pixels = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      return pixelsToCanvas(pixels, width, height);
    } finally {
      this.reticle.visible = reticleShown;
      this.machine.setCardVisible(false);
      renderer.xr.enabled = true;
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClear, previousAlpha);
      renderer.setRenderTarget(previousTarget);
      const props = renderer.properties.get(quadMap) as { __webglTexture?: WebGLTexture };
      delete props.__webglTexture;
      renderer.properties.remove(quadMap);
      quad.geometry.dispose();
      quadMat.dispose();
      target.dispose();
    }
  }
}

/** Copies bottom-up RGBA pixels (as WebGL reads them) into a top-down canvas. */
function pixelsToCanvas(pixels: Uint8Array, width: number, height: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(width, height);
  const row = width * 4;
  for (let y = 0; y < height; y += 1) {
    const from = (height - 1 - y) * row;
    image.data.set(pixels.subarray(from, from + row), y * row);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
