/**
 * The broken machine as a three.js group: the loaded model scaled to real-world size plus a
 * fault rig (pulsing marker, shock ring, smoke, label and vibration) that can switch to a
 * "fixed" look. Shared by the AR session and the non-AR preview.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { FaultModel } from './faultModels';

const FAULT_RED = 0xff3b30;
const FIXED_GREEN = 0x34c759;
const SMOKE_PUFFS = 14;
const SHAKE_M = 0.0016;

export type MachineState = 'fault' | 'fixed';

interface SmokePuff {
  sprite: THREE.Sprite;
  age: number;
  life: number;
  drift: THREE.Vector3;
}

function radialTexture(inner: string, outer: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, inner);
    grad.addColorStop(1, outer);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(canvas);
}

function labelTexture(text: string, color: string): { texture: THREE.CanvasTexture; aspect: number } {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '600 44px Inter, system-ui, sans-serif';
  const padX = 34;
  const height = 92;
  let width = 520;
  if (ctx) {
    ctx.font = font;
    width = Math.ceil(ctx.measureText(text).width) + padX * 2 + 40;
  }
  canvas.width = width;
  canvas.height = height;
  if (ctx) {
    ctx.fillStyle = 'rgba(15, 18, 32, 0.82)';
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, height / 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(padX + 8, height / 2, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = font;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, padX + 34, height / 2 + 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: width / height };
}

/** Soft blob under the machine so it reads as resting on the real surface. */
function createContactShadow(width: number, depth: number): THREE.Mesh {
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 1.25, depth * 1.5),
    new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(8, 12, 24, 0.55)', 'rgba(8, 12, 24, 0)'),
      transparent: true,
      depthWrite: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.001;
  return shadow;
}

/**
 * Scales `object` so its longest horizontal side is `footprint` metres, centres it on x/z and
 * rests it on y = 0. Returns the resulting bounding box.
 */
export function fitToFootprint(object: THREE.Object3D, footprint: number): THREE.Box3 {
  object.position.set(0, 0, 0);
  object.scale.setScalar(1);
  object.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.z);
  if (longest > 1e-6) object.scale.multiplyScalar(footprint / longest);
  object.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object);
  const center = box.getCenter(new THREE.Vector3());
  object.position.set(-center.x, -box.min.y, -center.z);
  object.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(object);
}

/** Point inside `box` at per-axis fractions `f`. */
export function anchorInBox(box: THREE.Box3, f: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(
    THREE.MathUtils.lerp(box.min.x, box.max.x, f[0]),
    THREE.MathUtils.lerp(box.min.y, box.max.y, f[1]),
    THREE.MathUtils.lerp(box.min.z, box.max.z, f[2]),
  );
}

export class MachineScene {
  /** Add this to the scene; its origin is the centre of the machine's footprint on the floor. */
  public readonly root = new THREE.Group();
  public loaded = false;

  private readonly body = new THREE.Group();
  private readonly rig = new THREE.Group();
  private readonly markerMat = new THREE.MeshBasicMaterial({ color: FAULT_RED });
  private readonly ringMat = new THREE.MeshBasicMaterial({
    color: FAULT_RED,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly marker = new THREE.Mesh(new THREE.SphereGeometry(0.009, 20, 20), this.markerMat);
  private readonly ring = new THREE.Mesh(new THREE.RingGeometry(0.014, 0.018, 48), this.ringMat);
  private readonly faultLight = new THREE.PointLight(FAULT_RED, 0.6, 0.25, 2);
  private readonly smokeTexture = radialTexture('rgba(190, 190, 196, 0.85)', 'rgba(190, 190, 196, 0)');
  private readonly puffs: SmokePuff[] = [];
  private label: THREE.Sprite | null = null;
  private leader: THREE.Line | null = null;
  private anchor = new THREE.Vector3();
  private top = 0;
  private state: MachineState = 'fault';
  private labelText: string;

  constructor(
    private readonly model: FaultModel,
    labelText: string,
    onLoaded?: () => void,
    onError?: (message: string) => void,
  ) {
    this.labelText = labelText;
    this.root.add(this.body, this.rig);
    this.ring.rotation.x = -Math.PI / 2;
    this.rig.add(this.marker, this.ring, this.faultLight);
    for (let i = 0; i < SMOKE_PUFFS; i += 1) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.smokeTexture, transparent: true, depthWrite: false }),
      );
      const puff: SmokePuff = { sprite, age: 0, life: 1, drift: new THREE.Vector3() };
      this.respawn(puff, (i / SMOKE_PUFFS) * 2.4);
      this.puffs.push(puff);
      this.rig.add(sprite);
    }
    this.load(onLoaded, onError);
  }

  public setState(state: MachineState): void {
    this.state = state;
    const color = state === 'fault' ? FAULT_RED : FIXED_GREEN;
    this.markerMat.color.setHex(color);
    this.ringMat.color.setHex(color);
    this.faultLight.color.setHex(color);
    for (const puff of this.puffs) puff.sprite.visible = state === 'fault';
    this.buildLabel();
  }

  public setLabel(text: string): void {
    this.labelText = text;
    this.buildLabel();
  }

  /** Advances the fault animation; call once per rendered frame. */
  public update(delta: number, elapsed: number): void {
    const fault = this.state === 'fault';
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * (fault ? 7 : 2.5));
    this.marker.scale.setScalar(1 + pulse * (fault ? 0.45 : 0.15));
    this.faultLight.intensity = fault ? 0.3 + pulse * 0.9 : 0.25;

    const ringT = (elapsed * (fault ? 0.9 : 0.5)) % 1;
    this.ring.scale.setScalar(1 + ringT * 3);
    this.ringMat.opacity = (1 - ringT) * 0.85;

    if (fault) {
      this.body.position.set(
        Math.sin(elapsed * 61) * SHAKE_M,
        Math.sin(elapsed * 47 + 1) * SHAKE_M * 0.4,
        Math.cos(elapsed * 53) * SHAKE_M,
      );
      for (const puff of this.puffs) {
        puff.age += delta;
        if (puff.age >= puff.life) this.respawn(puff, 0);
        const t = puff.age / puff.life;
        puff.sprite.position.copy(this.anchor).addScaledVector(puff.drift, puff.age);
        puff.sprite.scale.setScalar(0.012 + t * 0.05);
        (puff.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(Math.PI * t) * 0.55;
      }
    } else {
      this.body.position.set(0, 0, 0);
    }
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((m) => m.dispose());
    });
    this.smokeTexture.dispose();
  }

  private load(onLoaded?: () => void, onError?: (message: string) => void): void {
    new GLTFLoader().load(
      this.model.url,
      (gltf) => {
        const machine = gltf.scene;
        machine.rotation.y = this.model.yaw;
        const holder = new THREE.Group();
        holder.add(machine);
        const box = fitToFootprint(holder, this.model.footprintM);
        const size = box.getSize(new THREE.Vector3());
        this.body.add(createContactShadow(size.x, size.z), holder);
        this.anchor = anchorInBox(box, this.model.faultAnchor);
        this.top = box.max.y;
        this.marker.position.copy(this.anchor);
        this.ring.position.copy(this.anchor);
        this.faultLight.position.copy(this.anchor);
        this.loaded = true;
        this.setState(this.state);
        onLoaded?.();
      },
      undefined,
      () => onError?.(`Could not load the 3D model (${this.model.url}).`),
    );
  }

  private buildLabel(): void {
    if (!this.loaded) return;
    if (this.label) {
      this.rig.remove(this.label);
      this.label.material.map?.dispose();
      this.label.material.dispose();
    }
    if (this.leader) {
      this.rig.remove(this.leader);
      this.leader.geometry.dispose();
    }
    const fault = this.state === 'fault';
    const text = fault ? this.labelText : `${this.labelText.split(' · ')[0]} · Fixed`;
    const { texture, aspect } = labelTexture(text, fault ? '#ff3b30' : '#34c759');
    const height = 0.03;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
    label.scale.set(height * aspect, height, 1);
    label.renderOrder = 10;
    const labelY = this.top + 0.05;
    label.position.set(this.anchor.x, labelY, this.anchor.z);
    this.label = label;

    const leader = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        this.anchor.clone(),
        new THREE.Vector3(this.anchor.x, labelY - height / 2, this.anchor.z),
      ]),
      new THREE.LineBasicMaterial({ color: fault ? FAULT_RED : FIXED_GREEN, transparent: true, opacity: 0.8 }),
    );
    this.leader = leader;
    this.rig.add(label, leader);
  }

  private respawn(puff: SmokePuff, age: number): void {
    puff.age = age;
    puff.life = 2 + Math.random() * 0.8;
    puff.drift.set((Math.random() - 0.5) * 0.02, 0.035 + Math.random() * 0.02, (Math.random() - 0.5) * 0.02);
  }
}
