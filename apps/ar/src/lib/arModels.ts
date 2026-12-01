import * as THREE from 'three';

/** Real-world height every AR model is normalised to, in metres. */
export const TARGET_OBJECT_HEIGHT_M = 0.3;

export const ROBOT_MODEL_URL = '/models/agent-robot.glb';

export function createFallbackRobot(): THREE.Group {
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

export function createSpindle(): { group: THREE.Group; rotor: THREE.Group } {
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

  for (let i = 0; i < 4; i += 1) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.36, 0.14), copperMat);
    blade.position.y = 0.28;
    blade.rotation.y = (i * Math.PI) / 2;
    rotor.add(blade);
  }

  group.add(rotor);
  return { group, rotor };
}

export function createCube(): {
  group: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh;
} {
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

  return { group, core, ring };
}

/**
 * Scales an object to a real-world height and rests its bounding box on the
 * local y = 0 plane so it sits on the detected surface.
 */
export function normalizeToHeight(
  object: THREE.Object3D,
  height: number = TARGET_OBJECT_HEIGHT_M,
): void {
  object.position.set(0, 0, 0);
  object.scale.setScalar(1);
  object.updateMatrixWorld(true);

  const bounds = new THREE.Box3().setFromObject(object);
  const size = bounds.getSize(new THREE.Vector3());
  if (size.y > 0.0001) {
    object.scale.multiplyScalar(height / size.y);
  }

  object.updateMatrixWorld(true);
  const scaledBounds = new THREE.Box3().setFromObject(object);
  object.position.y -= scaledBounds.min.y;
}

/** Soft blob under the object so it reads as resting on the real surface. */
export function createContactShadow(): THREE.Mesh {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(8, 12, 24, 0.5)');
    grad.addColorStop(0.55, 'rgba(8, 12, 24, 0.2)');
    grad.addColorStop(1, 'rgba(8, 12, 24, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.42),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.002;
  return shadow;
}
