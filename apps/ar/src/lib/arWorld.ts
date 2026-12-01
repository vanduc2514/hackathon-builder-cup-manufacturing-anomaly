import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  ROBOT_MODEL_URL,
  createContactShadow,
  createCube,
  createFallbackRobot,
  createSpindle,
  normalizeToHeight,
} from './arModels';
import type { ArObjectType } from '../types/ar';

const RETICLE_COLOR = 0x7dd3fc;

export interface ArWorldCallbacks {
  onHitChange: (valid: boolean) => void;
  onPlace: () => void;
  onSessionEnd: () => void;
}

/** True AR requires WebXR immersive-ar, i.e. Chrome on ARCore-capable Android. */
export async function isWebXrArSupported(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.xr) return false;
  try {
    return await navigator.xr.isSessionSupported('immersive-ar');
  } catch {
    return false;
  }
}

/**
 * WebXR immersive-ar scene with real surface hit-testing. The device camera
 * passthrough is composited by the XR runtime, and the object is anchored to
 * planes detected by the platform (ARCore), so it stays put in the real world.
 */
export class ArWorldEngine {
  private readonly container: HTMLElement;
  private readonly overlay: HTMLElement;
  private readonly callbacks: ArWorldCallbacks;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(70, 1, 0.01, 20);
  private readonly reticle = new THREE.Group();
  private readonly anchor = new THREE.Group();
  private readonly objectStage = new THREE.Group();
  private readonly clock = new THREE.Clock();
  private readonly hitMatrix = new THREE.Matrix4();
  private readonly probeMatrix = new THREE.Matrix4();
  private readonly probeUp = new THREE.Vector3();
  private readonly reticleMaterial: THREE.MeshBasicMaterial;

  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private viewerSpace: XRReferenceSpace | null = null;

  private hitValid = false;
  private placed = false;
  private disposed = false;

  private activeType: ArObjectType = 'robot';
  private userScale = 1;
  private modelBaseY = 0;

  private readonly robotFallback: THREE.Group;
  private robotLoaded: THREE.Group | null = null;
  private robotMixer: THREE.AnimationMixer | null = null;
  private spindleRotor: THREE.Group | null = null;
  private cubeCore: THREE.Mesh | null = null;
  private cubeRing: THREE.Mesh | null = null;
  private modelRoot: THREE.Object3D | null = null;

  constructor(container: HTMLElement, overlay: HTMLElement, callbacks: ArWorldCallbacks) {
    this.container = container;
    this.overlay = overlay;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight,
      false,
    );
    this.renderer.xr.enabled = true;
    this.renderer.domElement.className = 'ar-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.1));

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(1.5, 3, 2);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x8b7bff, 0.9);
    fillLight.position.set(-2, 1.5, -1.5);
    this.scene.add(fillLight);

    this.anchor.matrixAutoUpdate = false;
    this.anchor.visible = false;
    this.anchor.add(this.objectStage);
    this.scene.add(this.anchor);

    this.reticleMaterial = new THREE.MeshBasicMaterial({
      color: RETICLE_COLOR,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.095, 56), this.reticleMaterial);
    ring.rotation.x = -Math.PI / 2;
    this.reticle.add(ring);

    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.008, 24), this.reticleMaterial);
    dot.rotation.x = -Math.PI / 2;
    this.reticle.add(dot);

    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    this.scene.add(this.reticle);

    this.robotFallback = createFallbackRobot();
    normalizeToHeight(this.robotFallback);
    this.loadRobot();
    this.rebuildObject();

    window.addEventListener('resize', this.onResize);
  }

  public async start(): Promise<void> {
    if (this.session) return;
    if (!navigator.xr) throw new Error('WebXR is not available in this browser.');

    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'local-floor', 'light-estimation'],
      domOverlay: { root: this.overlay },
    });

    this.session = session;
    session.addEventListener('select', this.onSelect);
    session.addEventListener('end', this.onSessionEnd);

    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);

    this.viewerSpace = await session.requestReferenceSpace('viewer');
    if (!session.requestHitTestSource) {
      throw new Error('Surface hit-testing is not available in this AR session.');
    }
    this.hitTestSource = (await session.requestHitTestSource({ space: this.viewerSpace })) ?? null;
    this.renderer.setAnimationLoop(this.onFrame);
  }

  public setObjectType(type: ArObjectType): void {
    if (this.activeType === type) return;
    this.activeType = type;
    this.rebuildObject();
  }

  public setScale(scale: number): void {
    this.userScale = Math.min(3, Math.max(0.4, scale));
    this.objectStage.scale.setScalar(this.userScale);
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
        // Session may already be ending.
      }
    }
    this.teardown();
    this.callbacks.onSessionEnd();
  }

  public dispose(): void {
    this.teardown();
  }

  private loadRobot(): void {
    const loader = new GLTFLoader();
    loader.load(
      ROBOT_MODEL_URL,
      (gltf) => {
        if (this.disposed) return;
        const root = gltf.scene;
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          const material = mesh.material as THREE.MeshStandardMaterial;
          if (material && 'metalness' in material) {
            material.metalness = 0.15;
            if (material.name === 'White_Glossy') {
              material.emissive.set('#ffffff').multiplyScalar(0.25);
            }
            if (material.name === 'Blue_Light') {
              material.emissiveIntensity = 2.5;
            }
          }
        });
        normalizeToHeight(root);
        this.robotLoaded = root;
        if (gltf.animations.length > 0) {
          this.robotMixer = new THREE.AnimationMixer(root);
          this.robotMixer.clipAction(gltf.animations[0]).play();
        }
        if (this.activeType === 'robot') {
          this.rebuildObject();
        }
      },
      undefined,
      () => {
        // Fallback procedural robot stays in use.
      },
    );
  }

  private rebuildObject(): void {
    while (this.objectStage.children.length > 0) {
      this.objectStage.remove(this.objectStage.children[0]);
    }

    this.spindleRotor = null;
    this.cubeCore = null;
    this.cubeRing = null;

    let root: THREE.Object3D;
    if (this.activeType === 'robot') {
      root = this.robotLoaded ?? this.robotFallback;
    } else if (this.activeType === 'spindle') {
      const spindle = createSpindle();
      this.spindleRotor = spindle.rotor;
      root = spindle.group;
      normalizeToHeight(root);
    } else {
      const cube = createCube();
      this.cubeCore = cube.core;
      this.cubeRing = cube.ring;
      root = cube.group;
      normalizeToHeight(root);
    }

    this.modelBaseY = root.position.y;
    this.modelRoot = root;

    this.objectStage.add(createContactShadow());
    this.objectStage.add(root);
    this.objectStage.scale.setScalar(this.userScale);
  }

  private readonly onFrame = (_time: number, frame: XRFrame): void => {
    const delta = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;

    if (this.robotMixer) this.robotMixer.update(delta);
    if (this.spindleRotor) this.spindleRotor.rotation.y += delta * 6;
    if (this.cubeCore) {
      this.cubeCore.rotation.y += delta * 1.1;
      this.cubeCore.rotation.x += delta * 0.5;
    }
    if (this.cubeRing) this.cubeRing.rotation.z += delta * 1.4;
    if (this.modelRoot && this.activeType === 'robot') {
      this.modelRoot.position.y = this.modelBaseY + Math.sin(elapsed * 2) * 0.003;
    }

    this.reticleMaterial.opacity = 0.62 + Math.sin(elapsed * 4) * 0.22;

    const referenceSpace = this.renderer.xr.getReferenceSpace();
    if (this.hitTestSource && referenceSpace) {
      const results = frame.getHitTestResults(this.hitTestSource);
      // Only accept near-horizontal planes (desks, floors) so the object always
      // rests upright instead of lying against a wall.
      let foundHorizontal = false;
      for (const result of results) {
        const pose = result.getPose(referenceSpace);
        if (!pose) continue;
        this.probeMatrix.fromArray(pose.transform.matrix);
        this.probeUp.set(0, 1, 0).transformDirection(this.probeMatrix);
        if (this.probeUp.y > 0.6) {
          this.hitMatrix.copy(this.probeMatrix);
          foundHorizontal = true;
          break;
        }
      }

      const valid = foundHorizontal && !this.placed;
      if (valid) {
        this.reticle.matrix.copy(this.hitMatrix);
        this.reticle.matrixWorldNeedsUpdate = true;
        this.reticle.visible = true;
      } else {
        this.reticle.visible = false;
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

  private readonly onResize = (): void => {
    if (this.session) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
  };

  private teardown(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    try {
      this.hitTestSource?.cancel();
    } catch {
      // Source may already be cancelled with the session.
    }
    this.hitTestSource = null;
    this.viewerSpace = null;
    window.removeEventListener('resize', this.onResize);
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }
}
