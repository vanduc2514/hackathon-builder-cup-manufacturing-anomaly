/**
 * The broken machine as a three.js group: the loaded model scaled to real-world size plus a
 * fault rig that shows the demo failure (tool insert flank wear) the way the incident describes
 * it: a spinning cutter with one glowing worn insert, sparks and aluminium chips thrown off the
 * cut, a scratched workpiece on the table, chatter vibration and a card with the readings. The card is hidden
 * on screen and only drawn into the frames sent to the Copilot (`setCardVisible`). It can switch
 * to a "fixed" look. Shared by the AR overlay and the non-AR preview.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { FaultCard, FaultCardText, FaultModel } from './faultModels';

const FAULT_RED = 0xff3b30;
const FIXED_GREEN = 0x34c759;
const HOT_EDGE = 0xff6a00;
const PARTICLES = 40;
const SPARK_SHARE = 0.55;
const GRAVITY = 0.9;
const SHAKE_M = 0.0014;
const CUTTER_TEETH = 10;
const CUTTER_TURNS_PER_S_FAULT = 0.9;
const CUTTER_TURNS_PER_S_FIXED = 1.6;
/** Card size in metres per canvas pixel. */
const CARD_M_PER_PX = 0.00044;

export type MachineState = 'fault' | 'fixed';

interface Particle {
  sprite: THREE.Sprite;
  spark: boolean;
  age: number;
  life: number;
  velocity: THREE.Vector3;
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

/** A curled aluminium chip: a bright silver crescent with a dark outline. */
function chipTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(70, 74, 84, 0.9)';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 18, 0.3, Math.PI * 1.6);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 236, 242, 1)';
    ctx.lineWidth = 7;
    ctx.stroke();
  }
  return new THREE.CanvasTexture(canvas);
}

/**
 * Machined aluminium with fine horizontal tool marks. A worn insert adds deep vertical scratches,
 * a burr along the top edge and chatter waves: the defect the quality station reports.
 */
function workpieceTexture(scratched: boolean): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#e4e7ec');
    base.addColorStop(1, '#b9bec7');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(120, 126, 138, 0.25)';
    ctx.lineWidth = 1;
    for (let y = 2; y < h; y += 3) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    if (scratched) {
      ctx.strokeStyle = 'rgba(70, 60, 55, 0.55)';
      ctx.lineWidth = 2;
      for (let x = 6; x < w; x += 9) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        for (let y = 0; y <= h; y += 8) ctx.lineTo(x + Math.sin(y * 0.35 + x) * 2.5, y);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(40, 32, 30, 0.85)';
      ctx.lineWidth = 3;
      for (const x of [38, 101, 162, 214]) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 4, h);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(80, 64, 56, 0.6)';
      ctx.fillRect(0, 0, w, 6);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Dark rounded card: status dot and title, then one reading per line. */
function cardTexture(
  text: FaultCardText,
  color: string,
): { texture: THREE.CanvasTexture; width: number; height: number } {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const titleFont = '700 44px Inter, system-ui, sans-serif';
  const lineFont = '500 36px Inter, system-ui, sans-serif';
  const padX = 34;
  const titleH = 92;
  const lineH = 52;
  const height = titleH + text.lines.length * lineH + (text.lines.length ? 22 : 0);
  let width = 560;
  if (ctx) {
    ctx.font = titleFont;
    width = Math.max(width, ctx.measureText(text.title).width + padX * 2 + 40);
    ctx.font = lineFont;
    for (const line of text.lines) width = Math.max(width, ctx.measureText(line).width + padX * 2 + 40);
    width = Math.ceil(width);
  }
  canvas.width = width;
  canvas.height = height;
  if (ctx) {
    ctx.fillStyle = 'rgba(15, 18, 32, 0.86)';
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, 40);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillRect(0, titleH - 4, width, 4);
    ctx.beginPath();
    ctx.arc(padX + 8, titleH / 2, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.textBaseline = 'middle';
    ctx.font = titleFont;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text.title, padX + 34, titleH / 2 + 2);
    ctx.font = lineFont;
    ctx.fillStyle = '#e6e8f0';
    text.lines.forEach((line, i) => ctx.fillText(line, padX + 34, titleH + 18 + lineH * i + lineH / 2));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, width, height };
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
  private readonly cutter = new THREE.Group();
  private readonly markerMat = new THREE.MeshBasicMaterial({ color: FAULT_RED });
  private readonly ringMat = new THREE.MeshBasicMaterial({
    color: FAULT_RED,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly insertMat = new THREE.MeshStandardMaterial({ color: 0x3a3d44, metalness: 0.6, roughness: 0.4 });
  private readonly wornInsertMat = new THREE.MeshStandardMaterial({
    color: 0x5a3020,
    emissive: HOT_EDGE,
    emissiveIntensity: 1.2,
    metalness: 0.4,
    roughness: 0.5,
  });
  private readonly workpieceMat = new THREE.MeshStandardMaterial({ metalness: 0.2, roughness: 0.45 });
  private readonly scratchedMap = workpieceTexture(true);
  private readonly cleanMap = workpieceTexture(false);
  private readonly marker = new THREE.Mesh(new THREE.SphereGeometry(0.005, 20, 20), this.markerMat);
  private readonly ring = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.015, 48), this.ringMat);
  private readonly faultLight = new THREE.PointLight(HOT_EDGE, 0.05, 0.07, 2);
  private readonly sparkTexture = radialTexture('rgba(255, 214, 90, 1)', 'rgba(255, 90, 0, 0)');
  private readonly chipTex = chipTexture();
  private readonly particles: Particle[] = [];
  private wornInsert: THREE.Mesh | null = null;
  private card: THREE.Sprite | null = null;
  private leader: THREE.Line | null = null;
  private anchor = new THREE.Vector3();
  private tableY = 0;
  private top = 0;
  private state: MachineState = 'fault';
  private cardText: FaultCard;
  private cardVisible = false;

  constructor(
    private readonly model: FaultModel,
    card: FaultCard,
    onLoaded?: () => void,
    onError?: (message: string) => void,
  ) {
    this.cardText = card;
    this.root.add(this.body, this.rig);
    this.ring.rotation.x = -Math.PI / 2;
    this.rig.add(this.marker, this.ring, this.faultLight);
    for (let i = 0; i < PARTICLES; i += 1) {
      const spark = i < PARTICLES * SPARK_SHARE;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: spark ? this.sparkTexture : this.chipTex,
          transparent: true,
          depthWrite: false,
        }),
      );
      sprite.visible = false;
      this.particles.push({ sprite, spark, age: 0, life: 1, velocity: new THREE.Vector3() });
      this.rig.add(sprite);
    }
    this.load(onLoaded, onError);
  }

  public setState(state: MachineState): void {
    this.state = state;
    const fault = state === 'fault';
    const color = fault ? FAULT_RED : FIXED_GREEN;
    this.markerMat.color.setHex(color);
    this.ringMat.color.setHex(color);
    this.faultLight.color.setHex(fault ? HOT_EDGE : FIXED_GREEN);
    if (this.wornInsert) this.wornInsert.material = fault ? this.wornInsertMat : this.insertMat;
    this.workpieceMat.map = fault ? this.scratchedMap : this.cleanMap;
    this.workpieceMat.needsUpdate = true;
    for (const p of this.particles) p.sprite.visible = fault && this.loaded;
    this.buildCard();
  }

  /** Shows the card and its leader line; only for renders that go to the Copilot. */
  public setCardVisible(visible: boolean): void {
    this.cardVisible = visible;
    if (this.card) this.card.visible = visible;
    if (this.leader) this.leader.visible = visible;
  }

  public setCard(card: FaultCard): void {
    this.cardText = card;
    this.buildCard();
  }

  /** Advances the fault animation; call once per rendered frame. */
  public update(delta: number, elapsed: number): void {
    const fault = this.state === 'fault';
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * (fault ? 7 : 2.5));
    this.marker.scale.setScalar(1 + pulse * (fault ? 0.45 : 0.15));
    this.faultLight.intensity = fault ? 0.03 + pulse * 0.06 : 0.02;
    this.wornInsertMat.emissiveIntensity = 0.8 + pulse * 0.9;

    const ringT = (elapsed * (fault ? 0.9 : 0.5)) % 1;
    this.ring.scale.setScalar(1 + ringT * 3);
    this.ringMat.opacity = (1 - ringT) * 0.85;

    const turn = delta * Math.PI * 2 * (fault ? CUTTER_TURNS_PER_S_FAULT : CUTTER_TURNS_PER_S_FIXED);
    if (this.model.spindleAxis === 'z') this.cutter.rotation.z -= turn;
    else this.cutter.rotation.x -= turn;

    if (fault) {
      this.body.position.set(
        Math.sin(elapsed * 61) * SHAKE_M,
        Math.sin(elapsed * 47 + 1) * SHAKE_M * 0.4,
        Math.cos(elapsed * 53) * SHAKE_M,
      );
      if (this.loaded) for (const p of this.particles) this.advance(p, delta);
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
    this.insertMat.dispose();
    this.wornInsertMat.dispose();
    this.scratchedMap.dispose();
    this.cleanMap.dispose();
    this.sparkTexture.dispose();
    this.chipTex.dispose();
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
        this.buildCutter(anchorInBox(box, this.model.spindleAnchor));
        this.buildWorkpiece(anchorInBox(box, this.model.tableAnchor));
        this.marker.position.copy(this.anchor);
        this.ring.position.copy(this.anchor);
        this.faultLight.position.copy(this.anchor);
        this.particles.forEach((p) => this.respawn(p, Math.random() * p.life));
        this.loaded = true;
        this.setState(this.state);
        onLoaded?.();
      },
      undefined,
      () => onError?.(`Could not load the 3D model (${this.model.url}).`),
    );
  }

  /** Cutter disc on the spindle with a ring of inserts; one of them is the worn insert. */
  private buildCutter(spindle: THREE.Vector3): void {
    const alongZ = this.model.spindleAxis === 'z';
    const radius = Math.max(spindle.y - this.anchor.y, 0.004);
    const thickness = radius * 0.45;
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 0.86, radius * 0.86, thickness, 40),
      new THREE.MeshStandardMaterial({ color: 0x7b828e, metalness: 0.45, roughness: 0.4 }),
    );
    // Cylinders stand on y: lay the disc so its axis is the spindle axis.
    if (alongZ) disc.rotation.x = Math.PI / 2;
    else disc.rotation.z = Math.PI / 2;
    this.cutter.add(disc);
    const insertSize = radius * 0.28;
    for (let i = 0; i < CUTTER_TEETH; i += 1) {
      const a = (i / CUTTER_TEETH) * Math.PI * 2 - Math.PI / 2;
      const insert = new THREE.Mesh(
        new THREE.BoxGeometry(insertSize, insertSize, thickness * 1.1),
        i === 0 ? this.wornInsertMat : this.insertMat,
      );
      const u = Math.cos(a) * radius * 0.9;
      const v = Math.sin(a) * radius * 0.9;
      if (alongZ) {
        insert.position.set(u, v, 0);
        insert.rotation.z = a;
      } else {
        insert.position.set(0, v, u);
        insert.rotation.set(a, Math.PI / 2, 0);
      }
      if (i === 0) this.wornInsert = insert;
      this.cutter.add(insert);
    }
    this.cutter.position.copy(spindle);
    this.body.add(this.cutter);
  }

  /** Aluminium housing clamped on the table, its top face just under the cut. */
  private buildWorkpiece(table: THREE.Vector3): void {
    this.tableY = table.y;
    const height = Math.max(this.anchor.y - table.y, 0.006);
    const workpiece = new THREE.Mesh(new THREE.BoxGeometry(0.09, height, 0.06), this.workpieceMat);
    workpiece.position.set(table.x, table.y + height / 2, table.z);
    this.body.add(workpiece);
  }

  private buildCard(): void {
    if (!this.loaded) return;
    if (this.card) {
      this.rig.remove(this.card);
      this.card.material.map?.dispose();
      this.card.material.dispose();
    }
    if (this.leader) {
      this.rig.remove(this.leader);
      this.leader.geometry.dispose();
    }
    const fault = this.state === 'fault';
    const text = fault ? this.cardText.fault : this.cardText.fixed;
    const { texture, width, height } = cardTexture(text, fault ? '#ff3b30' : '#34c759');
    const card = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
    const h = height * CARD_M_PER_PX;
    card.scale.set(width * CARD_M_PER_PX, h, 1);
    card.renderOrder = 10;
    const cardY = this.top + 0.03 + h / 2;
    card.position.set(this.anchor.x, cardY, this.anchor.z);
    this.card = card;

    const leader = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        this.anchor.clone(),
        new THREE.Vector3(this.anchor.x, cardY - h / 2, this.anchor.z),
      ]),
      new THREE.LineBasicMaterial({ color: fault ? FAULT_RED : FIXED_GREEN, transparent: true, opacity: 0.8 }),
    );
    this.leader = leader;
    card.visible = this.cardVisible;
    leader.visible = this.cardVisible;
    this.rig.add(card, leader);
  }

  /** Flies a spark or chip ballistically; chips that land stay on the table until they expire. */
  private advance(p: Particle, delta: number): void {
    p.age += delta;
    if (p.age >= p.life) this.respawn(p, 0);
    const pos = p.sprite.position;
    const floor = this.tableY + 0.002;
    const landed = !p.spark && pos.y <= floor && p.velocity.y <= 0;
    if (landed) {
      p.velocity.set(0, 0, 0);
    } else {
      p.velocity.y -= GRAVITY * delta;
      pos.addScaledVector(p.velocity, delta);
      if (!p.spark && pos.y < floor) pos.y = floor;
    }
    const t = p.age / p.life;
    const material = p.sprite.material as THREE.SpriteMaterial;
    if (p.spark) {
      p.sprite.scale.setScalar(0.007 * (1 - t) + 0.002);
      material.opacity = 1 - t;
    } else {
      p.sprite.scale.setScalar(0.006);
      material.opacity = t > 0.85 ? (1 - t) / 0.15 : 1;
      if (!landed) material.rotation += delta * 9;
    }
  }

  /** Throws the particle off the cut, along the cutting direction and upwards, `age` s ago. */
  private respawn(p: Particle, age: number): void {
    p.age = 0;
    p.life = p.spark ? 0.35 + Math.random() * 0.35 : 1.6 + Math.random() * 1.2;
    p.sprite.position.copy(this.anchor);
    const speed = p.spark ? 0.18 + Math.random() * 0.14 : 0.08 + Math.random() * 0.08;
    const along = (Math.random() < 0.75 ? 1 : -1) * speed;
    const across = (Math.random() - 0.5) * speed * 0.8;
    const up = speed * (0.4 + Math.random() * 0.6);
    if (this.model.spindleAxis === 'z') p.velocity.set(along, up, across);
    else p.velocity.set(across, up, along);
    // Pre-age freshly loaded particles so the first frame already shows a spray, not one dot.
    for (let t = 0; t < age; t += 1 / 30) this.advance(p, Math.min(1 / 30, age - t));
  }
}
