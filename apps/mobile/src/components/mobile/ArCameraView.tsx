/**
 * AR camera view: the phone camera with a real 3D machine model anchored on top, annotated for the
 * active incident. Frames are composited (camera + 3D + annotations) so the Gemini Live Copilot
 * receives exactly what the technician sees, including the AR highlight.
 *
 * Models are CC0 Poly Haven props (see public/models/README.md). Each incident type maps to the
 * machine it represents, the faulty component is highlighted, and a procedural model is drawn if
 * the asset cannot be loaded (offline demo, blocked request).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { useCamera } from '../../hooks/useCamera';

interface ArCameraViewProps {
  machine: string;
  /** Component the Copilot should look at, e.g. "Cutting insert T07". */
  partLabel?: string;
  /** Measured fault, e.g. "VB 0.35 mm > 0.30 mm". */
  faultLabel?: string;
  /** Stream composited frames to the Copilot. */
  streaming: boolean;
  onFrame?: (frame: Blob) => void;
}

const FRAME_INTERVAL_MS = 900;

/** Incident-driven model: moulding/dryer incidents show the pipe + canister rig, tooling shows the drill press. */
export function arModelFor(machine: string): string {
  return /^im|inject|dryer|mould|mold/i.test(machine) ? 'modular_industrial_pipes_01' : 'drill_press_01';
}

function labelTexture(title: string, subtitle: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgba(13, 15, 23, 0.86)';
    ctx.beginPath();
    ctx.roundRect(6, 6, 500, 180, 26);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 149, 0, 0.9)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#ffb340';
    ctx.font = 'bold 44px Inter, system-ui, sans-serif';
    ctx.fillText(title.slice(0, 22), 30, 82);
    ctx.fillStyle = '#f3f4f6';
    ctx.font = '32px Inter, system-ui, sans-serif';
    ctx.fillText(subtitle.slice(0, 30), 30, 140);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Procedural stand-in: base, column, head, spindle and chuck of a drill press. */
function buildFallbackModel(): THREE.Group {
  const group = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x6b7280, metalness: 0.85, roughness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b3240, metalness: 0.6, roughness: 0.5 });

  const base = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.08, 0.4), dark);
  base.position.y = 0.04;
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.85, 24), steel);
  column.position.set(0, 0.46, -0.1);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.24), steel);
  head.position.set(0, 0.86, 0.02);
  const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.24, 20), steel);
  spindle.position.set(0.06, 0.66, 0.02);
  const chuck = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.09, 20), dark);
  chuck.position.set(0.06, 0.5, 0.02);
  const table = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.22), dark);
  table.position.set(0.06, 0.34, 0.02);
  group.add(base, column, head, spindle, chuck, table);
  return group;
}

export default function ArCameraView({
  machine,
  partLabel,
  faultLabel,
  streaming,
  onFrame,
}: ArCameraViewProps): React.ReactElement {
  const camera = useCamera(true);
  const hostRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; cam: THREE.PerspectiveCamera } | null>(null);
  const modelRef = useRef<THREE.Group | null>(null);
  const highlightRef = useRef<{ ring: THREE.Mesh; light: THREE.PointLight } | null>(null);
  const spinRef = useRef(0);
  const dragRef = useRef<{ x: number; base: number } | null>(null);
  const [assetState, setAssetState] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [anchor, setAnchor] = useState(0.5);
  const anchorRef = useRef(0.5);
  const streamingRef = useRef(streaming);
  const frameCb = useRef(onFrame);

  useEffect(() => { streamingRef.current = streaming; }, [streaming]);
  useEffect(() => { frameCb.current = onFrame; }, [onFrame]);
  useEffect(() => { anchorRef.current = anchor; }, [anchor]);

  const attachAnnotations = useCallback(
    (group: THREE.Group) => {
      if (highlightRef.current) {
        group.remove(highlightRef.current.ring);
      }
      const box = new THREE.Box3().setFromObject(group);
      const size = new THREE.Vector3();
      box.getSize(size);
      const center = new THREE.Vector3();
      box.getCenter(center);

      // Highlight the faulty area: the upper third of the machine (spindle/head on the drill press,
      // the valve bank on the pipe rig), coloured as an active fault.
      const faultY = box.min.y + size.y * 0.72;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(Math.max(0.05, size.x * 0.22), 0.006, 12, 48),
        new THREE.MeshBasicMaterial({ color: 0xff9500, transparent: true, opacity: 0.9 }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(center.x, faultY, center.z);
      group.add(ring);

      const light = new THREE.PointLight(0xffa54d, 2.4, 0.9);
      light.position.set(center.x, faultY, center.z + 0.16);
      group.add(light);

      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: labelTexture(partLabel ?? 'Faulty component', faultLabel ?? machine), transparent: true, depthTest: false }),
      );
      sprite.scale.set(0.34, 0.128, 1);
      sprite.position.set(center.x, faultY + size.y * 0.3, center.z);
      group.add(sprite);

      highlightRef.current = { ring, light };
    },
    [faultLabel, machine, partLabel],
  );

  // Three.js scene bootstrap.
  useEffect(() => {
    const host = hostRef.current;
    const glCanvas = glRef.current;
    if (!host || !glCanvas) return undefined;

    const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(42, 1, 0.01, 50);
    cam.position.set(0, 0.4, 1.6);
    cam.lookAt(0, 0.24, 0);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x3b4357, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(0.8, 1.6, 1.2);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x8b7bff, 1.1);
    rim.position.set(-1, 0.6, -0.8);
    scene.add(rim);

    sceneRef.current = { renderer, scene, cam };

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      renderer.setSize(w, h, false);
      cam.aspect = w / Math.max(1, h);
      cam.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    let frame = 0;
    let last = performance.now();
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const group = modelRef.current;
      if (group) {
        if (!dragRef.current) spinRef.current += dt * 0.35;
        group.rotation.y = spinRef.current;
        group.position.x = (anchorRef.current - 0.5) * 0.8;
        const pulse = 0.75 + Math.sin(now / 320) * 0.25;
        const highlight = highlightRef.current;
        if (highlight) {
          highlight.ring.scale.setScalar(1 + Math.sin(now / 380) * 0.08);
          (highlight.ring.material as THREE.MeshBasicMaterial).opacity = 0.55 + pulse * 0.4;
          highlight.light.intensity = 1.4 + pulse * 1.6;
        }
      }
      renderer.render(scene, cam);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.dispose();
      sceneRef.current = null;
    };
  }, []);

  // Load the real model for the incident, fall back to the procedural one.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return undefined;
    let cancelled = false;
    const id = arModelFor(machine);

    const mount = (group: THREE.Group, state: 'ready' | 'fallback') => {
      if (cancelled) return;
      const box = new THREE.Box3().setFromObject(group);
      const size = new THREE.Vector3();
      box.getSize(size);
      const center = new THREE.Vector3();
      box.getCenter(center);
      const scale = 0.55 / Math.max(0.0001, size.y);
      group.scale.setScalar(scale);
      group.position.set(0, -box.min.y * scale, 0);
      group.position.x -= center.x * scale;
      group.position.z -= center.z * scale;
      scene.scene.add(group);
      modelRef.current = group;
      attachAnnotations(group);
      setAssetState(state);
    };

    const loader = new GLTFLoader();
    loader.load(
      `/models/${id}/${id}_1k.gltf`,
      (gltf) => mount(gltf.scene, 'ready'),
      undefined,
      () => mount(buildFallbackModel(), 'fallback'),
    );

    return () => {
      cancelled = true;
      const group = modelRef.current;
      if (group) {
        scene.scene.remove(group);
        group.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(material)) material.forEach((m) => m.dispose());
          else material?.dispose();
        });
        modelRef.current = null;
      }
      highlightRef.current = null;
    };
  }, [attachAnnotations, machine]);

  // Composite camera + AR into JPEG frames for the Live Copilot.
  useEffect(() => {
    if (!streaming) return undefined;
    const offscreen = document.createElement('canvas');
    const timer = window.setInterval(() => {
      const video = camera.videoRef.current;
      const gl = glRef.current;
      const cb = frameCb.current;
      if (!video || !gl || !cb || !video.videoWidth) return;
      const width = Math.min(720, video.videoWidth);
      const height = Math.round((video.videoHeight / video.videoWidth) * width);
      offscreen.width = width;
      offscreen.height = height;
      const ctx = offscreen.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, width, height);
      ctx.drawImage(gl, 0, 0, width, height);
      offscreen.toBlob((blob) => {
        if (blob) cb(blob);
      }, 'image/jpeg', 0.72);
    }, FRAME_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [camera.videoRef, streaming]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, base: spinRef.current };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    spinRef.current = drag.base + (event.clientX - drag.x) / 140;
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };

  return (
    <div
      className="m-ar"
      ref={hostRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <video ref={camera.videoRef} className="m-ar-video" playsInline muted aria-label="Live camera feed" />
      <canvas ref={glRef} className="m-ar-gl" aria-hidden />
      {camera.error && <div className="m-hint-pill m-glass-dark m-ar-error">{camera.error} · showing model only</div>}
      <div className="m-ar-badge m-glass-dark">
        <span className="material-symbols-outlined ms-fill">view_in_ar</span>
        AR · {assetState === 'fallback' ? 'procedural model' : machine}
        {streaming && <span className="m-dot pulse" style={{ color: '#8b7bff', marginLeft: 2 }} />}
      </div>
      <div className="m-ar-anchor">
        <span className="material-symbols-outlined">swap_horiz</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(anchor * 100)}
          onChange={(e) => setAnchor(Number(e.target.value) / 100)}
          aria-label="Move the AR model"
        />
      </div>
    </div>
  );
}
