/**
 * Renders the broken machine two ways: `ArSession` places it on a real surface with WebXR
 * immersive-ar hit-testing (ARCore on Android Chrome), and `MachinePreview` shows it on an
 * orbitable turntable for devices without WebXR AR (and for checking the model on desktop).
 * Adapted from `apps/ar/src/lib/arWorld.ts`.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MachineScene, type MachineState } from './machineScene';
import type { FaultModel } from './faultModels';

const RETICLE_COLOR = 0x7dd3fc;

/** True AR requires WebXR immersive-ar, i.e. Chrome on an ARCore-capable Android phone. */
export async function isWebXrArSupported(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.xr) return false;
  try {
    return await navigator.xr.isSessionSupported('immersive-ar');
  } catch {
    return false;
  }
}

function addLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.1));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(1.5, 3, 2);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x8b7bff, 0.8);
  fill.position.set(-2, 1.5, -1.5);
  scene.add(fill);
}

function createRenderer(container: HTMLElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || 1, container.clientHeight || 1, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  return renderer;
}

function removeCanvas(renderer: THREE.WebGLRenderer): void {
  renderer.dispose();
  renderer.domElement.parentElement?.removeChild(renderer.domElement);
}

export interface MachineCallbacks {
  onLoaded?: () => void;
  onError?: (message: string) => void;
}

/** Orbitable 3D view of the machine on a transparent canvas (no camera, no WebXR). */
export class MachinePreview {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 0.01, 10);
  private readonly controls: OrbitControls;
  private readonly clock = new THREE.Clock();
  private readonly machine: MachineScene;
  private readonly resizeObserver: ResizeObserver | null = null;

  constructor(
    private readonly container: HTMLElement,
    model: FaultModel,
    label: string,
    callbacks: MachineCallbacks = {},
  ) {
    this.renderer = createRenderer(container);
    addLights(this.scene);
    this.machine = new MachineScene(model, label, callbacks.onLoaded, callbacks.onError);
    this.scene.add(this.machine.root);

    this.camera.position.set(0.5, 0.5, 1.2);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.2, 0);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.8;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 2;
    this.controls.update();

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
    }
    this.renderer.setAnimationLoop(this.onFrame);
  }

  public setState(state: MachineState): void {
    this.machine.setState(state);
  }

  public dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.machine.dispose();
    removeCanvas(this.renderer);
  }

  private resize(): void {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private readonly onFrame = (): void => {
    const delta = Math.min(this.clock.getDelta(), 0.1);
    this.machine.update(delta, this.clock.elapsedTime);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };
}

export interface ArSessionCallbacks extends MachineCallbacks {
  onHitChange: (valid: boolean) => void;
  onPlace: () => void;
  onSessionEnd: () => void;
}

/**
 * WebXR immersive-ar session. The XR runtime composites the camera passthrough; the machine is
 * anchored to a horizontal plane found by hit-testing when the technician taps.
 */
export class ArSession {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(70, 1, 0.01, 20);
  private readonly reticle = new THREE.Group();
  private readonly anchor = new THREE.Group();
  private readonly stage = new THREE.Group();
  private readonly clock = new THREE.Clock();
  private readonly hitMatrix = new THREE.Matrix4();
  private readonly probeMatrix = new THREE.Matrix4();
  private readonly probeUp = new THREE.Vector3();
  private readonly reticleMaterial: THREE.MeshBasicMaterial;
  private readonly machine: MachineScene;

  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private hitValid = false;
  private placed = false;
  private torndown = false;

  constructor(
    container: HTMLElement,
    private readonly overlay: HTMLElement,
    model: FaultModel,
    label: string,
    private readonly callbacks: ArSessionCallbacks,
  ) {
    this.renderer = createRenderer(container);
    this.renderer.xr.enabled = true;
    addLights(this.scene);

    this.anchor.matrixAutoUpdate = false;
    this.anchor.visible = false;
    this.anchor.add(this.stage);
    this.scene.add(this.anchor);

    this.machine = new MachineScene(model, label, callbacks.onLoaded, callbacks.onError);
    this.stage.add(this.machine.root);

    this.reticleMaterial = new THREE.MeshBasicMaterial({
      color: RETICLE_COLOR,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.095, 56), this.reticleMaterial);
    ring.rotation.x = -Math.PI / 2;
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.008, 24), this.reticleMaterial);
    dot.rotation.x = -Math.PI / 2;
    this.reticle.add(ring, dot);
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    this.scene.add(this.reticle);
  }

  public async start(): Promise<void> {
    if (this.session) return;
    if (!navigator.xr) throw new Error('WebXR is not available in this browser.');
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'light-estimation'],
      domOverlay: { root: this.overlay },
    });
    this.session = session;
    session.addEventListener('select', this.onSelect);
    session.addEventListener('end', this.onSessionEnd);

    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);
    const viewerSpace = await session.requestReferenceSpace('viewer');
    if (!session.requestHitTestSource) {
      throw new Error('Surface hit-testing is not available in this AR session.');
    }
    this.hitTestSource = (await session.requestHitTestSource({ space: viewerSpace })) ?? null;
    this.renderer.setAnimationLoop(this.onFrame);
  }

  public setState(state: MachineState): void {
    this.machine.setState(state);
  }

  public setScale(scale: number): void {
    this.stage.scale.setScalar(scale);
  }

  public clearPlacement(): void {
    this.placed = false;
    this.anchor.visible = false;
    this.hitValid = false;
    this.callbacks.onHitChange(false);
  }

  public async stop(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session) {
      session.removeEventListener('select', this.onSelect);
      session.removeEventListener('end', this.onSessionEnd);
      try {
        await session.end();
      } catch {
        // The session may already be ending.
      }
    }
    this.teardown();
    this.callbacks.onSessionEnd();
  }

  private readonly onFrame = (_time: number, frame: XRFrame): void => {
    const delta = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;
    this.machine.update(delta, elapsed);
    this.reticleMaterial.opacity = 0.62 + Math.sin(elapsed * 4) * 0.22;

    const referenceSpace = this.renderer.xr.getReferenceSpace();
    if (this.hitTestSource && referenceSpace) {
      // Only near-horizontal planes (desk, floor) so the machine always stands upright.
      let found = false;
      for (const result of frame.getHitTestResults(this.hitTestSource)) {
        const pose = result.getPose(referenceSpace);
        if (!pose) continue;
        this.probeMatrix.fromArray(pose.transform.matrix);
        this.probeUp.set(0, 1, 0).transformDirection(this.probeMatrix);
        if (this.probeUp.y > 0.6) {
          this.hitMatrix.copy(this.probeMatrix);
          found = true;
          break;
        }
      }
      const valid = found && !this.placed;
      this.reticle.visible = valid;
      if (valid) {
        this.reticle.matrix.copy(this.hitMatrix);
        this.reticle.matrixWorldNeedsUpdate = true;
      }
      if (valid !== this.hitValid) {
        this.hitValid = valid;
        this.callbacks.onHitChange(valid);
      }
    }
    this.renderer.render(this.scene, this.camera);
  };

  private readonly onSelect = (): void => {
    if (!this.hitValid) return;
    this.anchor.matrix.copy(this.hitMatrix);
    this.anchor.matrixWorldNeedsUpdate = true;
    this.anchor.visible = true;
    this.placed = true;
    this.hitValid = false;
    this.reticle.visible = false;
    this.callbacks.onHitChange(false);
    this.callbacks.onPlace();
  };

  private readonly onSessionEnd = (): void => {
    this.session = null;
    this.teardown();
    this.callbacks.onSessionEnd();
  };

  private teardown(): void {
    if (this.torndown) return;
    this.torndown = true;
    this.renderer.setAnimationLoop(null);
    try {
      this.hitTestSource?.cancel();
    } catch {
      // Already cancelled with the session.
    }
    this.hitTestSource = null;
    this.machine.dispose();
    removeCanvas(this.renderer);
  }
}
