import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ArObjectType } from '../types/ar';

const ROBOT_MODEL_URL = '/models/agent-robot.glb';

export interface ArPose {
  yaw: number;
  pitch: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

/** Camera sits at typical handheld height above the surface being viewed. */
const CAMERA_EYE_HEIGHT_M = 0.45;
const GROUND_Y = 0;
/** Real-world height the AR object is normalised to (metres). */
const TARGET_OBJECT_HEIGHT_M = 0.34;
const MAX_PLACEMENT_DISTANCE_M = 8;

export const DEFAULT_AR_POSE: ArPose = {
  yaw: 0,
  pitch: -0.34,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

function buildFallbackRobot(): THREE.Group {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xf4f7ff,
    roughness: 0.25,
    metalness: 0.15,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x5b5bf0,
    emissive: 0x3b3be0,
    emissiveIntensity: 0.7,
    roughness: 0.3,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    roughness: 0.15,
    metalness: 0.4,
  });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.34, 8, 18), bodyMat);
  torso.position.y = 0.72;
  group.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 24, 24), bodyMat);
  head.position.y = 1.24;
  group.add(head);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.12), visorMat);
  visor.position.set(0, 1.25, 0.22);
  group.add(visor);

  const eyeGeo = new THREE.SphereGeometry(0.036, 12, 12);
  const leftEye = new THREE.Mesh(eyeGeo, accentMat);
  leftEye.position.set(-0.08, 1.25, 0.27);
  const rightEye = new THREE.Mesh(eyeGeo, accentMat);
  rightEye.position.set(0.08, 1.25, 0.27);
  group.add(leftEye, rightEye);

  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.02, 12, 48), accentMat);
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 0.24;
  group.add(halo);

  return group;
}

function buildSpindleAssembly(): { group: THREE.Group; rotor: THREE.Group } {
  const group = new THREE.Group();
  const rotor = new THREE.Group();

  const housingMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3f5,
    metalness: 0.65,
    roughness: 0.28,
  });
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x1e2638,
    metalness: 0.8,
    roughness: 0.22,
  });
  const copperMat = new THREE.MeshStandardMaterial({
    color: 0xf5a524,
    emissive: 0xb4710a,
    emissiveIntensity: 0.4,
    metalness: 0.55,
    roughness: 0.25,
  });
  const glowMat = new THREE.MeshStandardMaterial({
    color: 0x5b5bf0,
    emissive: 0x5b5bf0,
    emissiveIntensity: 0.9,
  });

  const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.52, 0.14, 32), darkSteelMat);
  flange.position.y = 1.35;
  group.add(flange);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.55, 32), housingMat);
  collar.position.y = 1.02;
  group.add(collar);

  const sensorRing = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.025, 16, 48), glowMat);
  sensorRing.rotation.x = Math.PI / 2;
  sensorRing.position.y = 0.86;
  group.add(sensorRing);

  const chuck = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.16, 0.28, 24), darkSteelMat);
  chuck.position.y = 0.62;
  rotor.add(chuck);

  const fluteRing = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.08, 24), copperMat);
  fluteRing.position.y = 0.52;
  rotor.add(fluteRing);

  const bit = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.045, 0.42, 16), housingMat);
  bit.position.y = 0.28;
  rotor.add(bit);

  // Helical flute blades for visible rotation in AR video
  for (let i = 0; i < 4; i += 1) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.36, 0.14), copperMat);
    blade.position.y = 0.28;
    blade.rotation.y = (i * Math.PI) / 2;
    rotor.add(blade);
  }

  group.add(rotor);
  return { group, rotor };
}

function buildCalibratedCube(): { group: THREE.Group; core: THREE.Mesh; ring: THREE.Mesh } {
  const group = new THREE.Group();

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x5b5bf0,
    emissive: 0x2f2fb0,
    emissiveIntensity: 0.45,
    metalness: 0.35,
    roughness: 0.2,
  });
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x7dd3fc,
    wireframe: true,
  });
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x12a150,
    emissive: 0x12a150,
    emissiveIntensity: 0.6,
    roughness: 0.3,
  });

  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 0), coreMat);
  core.position.y = 0.85;
  group.add(core);

  const cage = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.76, 0.76), wireMat);
  cage.position.y = 0.85;
  group.add(cage);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.022, 16, 56), ringMat);
  ring.rotation.x = Math.PI / 2.6;
  ring.position.y = 0.85;
  group.add(ring);

  const axes = new THREE.AxesHelper(0.75);
  axes.position.y = 0.2;
  group.add(axes);

  return { group, core, ring };
}

function buildArReticle(): THREE.Group {
  const reticle = new THREE.Group();
  const outerMat = new THREE.MeshBasicMaterial({
    color: 0x5b5bf0,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
  });
  const innerMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
  });

  const outerRing = new THREE.Mesh(new THREE.RingGeometry(0.68, 0.73, 64), outerMat);
  outerRing.rotation.x = -Math.PI / 2;
  reticle.add(outerRing);

  const innerRing = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.36, 48), innerMat);
  innerRing.rotation.x = -Math.PI / 2;
  reticle.add(innerRing);

  const grid = new THREE.GridHelper(1.6, 8, 0x5b5bf0, 0x94a3b8);
  grid.position.y = -0.01;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.25;
  reticle.add(grid);

  reticle.scale.setScalar(0.55);
  return reticle;
}

/**
 * Soft radial blob drawn flat on the placement plane so the object reads as
 * resting on the real surface instead of floating in mid-air.
 */
function buildContactShadow(): THREE.Mesh {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(8, 12, 24, 0.55)');
    grad.addColorStop(0.55, 'rgba(8, 12, 24, 0.22)');
    grad.addColorStop(1, 'rgba(8, 12, 24, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.62, 0.62),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.002;
  shadow.renderOrder = 1;
  return shadow;
}

export class ArCompositorEngine {
  private readonly glRenderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly anchorGroup: THREE.Group;
  private readonly objectStage: THREE.Group;
  private readonly reticle: THREE.Group;
  private readonly contactShadow: THREE.Mesh;
  private readonly clock = new THREE.Clock();

  private robotModel: THREE.Group | null = null;
  private robotMixer: THREE.AnimationMixer | null = null;
  private robotBaseY = 0;
  private spindleData: { group: THREE.Group; rotor: THREE.Group } | null = null;
  private cubeData: { group: THREE.Group; core: THREE.Mesh; ring: THREE.Mesh } | null = null;

  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -GROUND_Y);
  private readonly hitPoint = new THREE.Vector3();

  private activeType: ArObjectType = 'robot';
  private pose: ArPose = { ...DEFAULT_AR_POSE };
  private gyroOffset = { yaw: 0, pitch: 0 };
  private width = 720;
  private height = 1280;

  constructor(width = 720, height = 1280) {
    this.width = width;
    this.height = height;

    this.glRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.glRenderer.setPixelRatio(1);
    this.glRenderer.setSize(width, height, false);
    this.glRenderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.05, 40);
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(0, CAMERA_EYE_HEIGHT_M, 0);

    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x64748b, 1.45);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(2.5, 4.5, 3.5);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7c6cff, 1.1);
    rimLight.position.set(-3, 2, -2);
    this.scene.add(rimLight);

    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, GROUND_Y, -1.5);
    this.scene.add(this.anchorGroup);

    this.contactShadow = buildContactShadow();
    this.anchorGroup.add(this.contactShadow);

    this.reticle = buildArReticle();
    this.anchorGroup.add(this.reticle);

    this.objectStage = new THREE.Group();
    this.anchorGroup.add(this.objectStage);

    this.initObjects();
    this.setObjectType('robot');
    this.applyCameraOrientation();
    this.placeDefault();
  }

  private applyCameraOrientation(): void {
    this.camera.rotation.y = this.pose.yaw + this.gyroOffset.yaw;
    this.camera.rotation.x = this.pose.pitch + this.gyroOffset.pitch;
  }

  /**
   * Projects a normalised device coordinate onto the surface plane and moves the
   * AR object there. Returns false when the tap points above the horizon.
   */
  public placeAtNdc(ndcX: number, ndcY: number): boolean {
    this.applyCameraOrientation();
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, this.hitPoint);
    if (!hit) return false;

    const distance = hit.distanceTo(this.camera.position);
    if (distance > MAX_PLACEMENT_DISTANCE_M) {
      const dir = hit.clone().sub(this.camera.position).normalize();
      hit.copy(this.camera.position).addScaledVector(dir, MAX_PLACEMENT_DISTANCE_M);
      hit.y = GROUND_Y;
    }

    this.anchorGroup.position.copy(hit);
    return true;
  }

  public placeDefault(): void {
    this.placeAtNdc(0, -0.22);
  }

  public isPlaced(): boolean {
    return this.anchorGroup.position.lengthSq() > 0;
  }

  private initObjects(): void {
    this.robotModel = buildFallbackRobot();
    this.spindleData = buildSpindleAssembly();
    this.cubeData = buildCalibratedCube();

    const loader = new GLTFLoader();
    loader.load(
      ROBOT_MODEL_URL,
      (gltf) => {
        const loaded = gltf.scene;
        loaded.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (mat && 'metalness' in mat) {
            mat.metalness = 0.15;
            if (mat.name === 'White_Glossy') {
              mat.emissive.set('#ffffff').multiplyScalar(0.28);
            }
            if (mat.name === 'Blue_Light') {
              mat.emissiveIntensity = 2.5;
            }
          }
        });

        this.robotModel = loaded;
        if (gltf.animations.length > 0) {
          this.robotMixer = new THREE.AnimationMixer(loaded);
          const action = this.robotMixer.clipAction(gltf.animations[0]);
          action.play();
        }
        if (this.activeType === 'robot') {
          this.mountActiveObject();
        }
      },
      undefined,
      () => {
        // Fallback procedural robot already initialized
      },
    );
  }

  private mountActiveObject(): void {
    while (this.objectStage.children.length > 0) {
      this.objectStage.remove(this.objectStage.children[0]);
    }

    let target: THREE.Object3D | null = null;
    if (this.activeType === 'robot' && this.robotModel) {
      target = this.robotModel;
    } else if (this.activeType === 'spindle' && this.spindleData) {
      target = this.spindleData.group;
    } else if (this.activeType === 'cube' && this.cubeData) {
      target = this.cubeData.group;
    }
    if (!target) return;

    // Normalise to a real-world height and rest the bounding box on the surface
    // plane so the object sits on the desk instead of hovering at its origin.
    target.position.set(0, 0, 0);
    target.scale.setScalar(1);
    target.updateMatrixWorld(true);

    const bounds = new THREE.Box3().setFromObject(target);
    const size = bounds.getSize(new THREE.Vector3());
    if (size.y > 0.0001) {
      target.scale.multiplyScalar(TARGET_OBJECT_HEIGHT_M / size.y);
    }

    target.updateMatrixWorld(true);
    const scaledBounds = new THREE.Box3().setFromObject(target);
    const baseY = GROUND_Y - scaledBounds.min.y;
    target.position.y = baseY;
    if (target === this.robotModel) {
      this.robotBaseY = baseY;
    }

    this.objectStage.add(target);
  }

  public setObjectType(type: ArObjectType): void {
    this.activeType = type;
    this.mountActiveObject();
  }

  public setSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.glRenderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  public updatePose(patch: Partial<ArPose>): void {
    this.pose = {
      ...this.pose,
      ...patch,
      scale: Math.min(2.4, Math.max(0.45, patch.scale ?? this.pose.scale)),
      pitch: Math.min(0.45, Math.max(-1.25, patch.pitch ?? this.pose.pitch)),
    };
  }

  public resetPose(): void {
    this.pose = { ...DEFAULT_AR_POSE };
    this.gyroOffset = { yaw: 0, pitch: 0 };
    this.applyCameraOrientation();
    this.placeDefault();
  }

  public setGyroOffset(yaw: number, pitch: number): void {
    this.gyroOffset = { yaw, pitch };
  }

  public getPose(): ArPose {
    return { ...this.pose };
  }

  public compositeFrame(
    videoEl: HTMLVideoElement | null,
    compositeCanvas: HTMLCanvasElement,
    mirrorVideo: boolean,
  ): void {
    const ctx = compositeCanvas.getContext('2d');
    if (!ctx) return;

    const w = compositeCanvas.width;
    const h = compositeCanvas.height;
    this.setSize(w, h);

    ctx.clearRect(0, 0, w, h);

    // Layer 1: Live camera video frame (aspect-fill cover crop)
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const targetRatio = w / h;
      const videoRatio = vw / vh;

      let sx = 0;
      let sy = 0;
      let sw = vw;
      let sh = vh;

      if (videoRatio > targetRatio) {
        sw = vh * targetRatio;
        sx = (vw - sw) / 2;
      } else {
        sh = vw / targetRatio;
        sy = (vh - sh) / 2;
      }

      ctx.save();
      if (mirrorVideo) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, w, h);
      ctx.restore();
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#eef1fb');
      grad.addColorStop(1, '#dce3f7');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Layer 2: Update and render Three.js 3D AR object
    const delta = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;

    if (this.robotMixer) {
      this.robotMixer.update(delta);
    }
    if (this.activeType === 'robot' && this.robotModel) {
      this.robotModel.position.y = this.robotBaseY + Math.sin(elapsed * 2.2) * 0.008;
    }
    if (this.activeType === 'spindle' && this.spindleData) {
      this.spindleData.rotor.rotation.y += delta * 6.5;
    }
    if (this.activeType === 'cube' && this.cubeData) {
      this.cubeData.core.rotation.y += delta * 1.2;
      this.cubeData.core.rotation.x += delta * 0.6;
      this.cubeData.ring.rotation.z += delta * 1.6;
    }

    this.reticle.rotation.y += delta * 0.35;

    this.objectStage.scale.setScalar(this.pose.scale);
    this.applyCameraOrientation();

    this.glRenderer.render(this.scene, this.camera);
    ctx.drawImage(this.glRenderer.domElement, 0, 0, w, h);
  }

  public dispose(): void {
    this.glRenderer.dispose();
  }
}

export function captureCompressedScreenshot(sourceCanvas: HTMLCanvasElement, maxWidth = 480): string {
  const ratio = sourceCanvas.height / Math.max(1, sourceCanvas.width);
  const targetWidth = Math.min(maxWidth, sourceCanvas.width);
  const targetHeight = Math.max(1, Math.round(targetWidth * ratio));

  const thumb = document.createElement('canvas');
  thumb.width = targetWidth;
  thumb.height = targetHeight;

  const ctx = thumb.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(sourceCanvas, 0, 0, targetWidth, targetHeight);
  return thumb.toDataURL('image/jpeg', 0.62);
}
