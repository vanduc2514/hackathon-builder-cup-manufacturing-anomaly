/**
 * Draws the broken machine on a transparent canvas laid over the live camera feed, centred in
 * the upper-middle of the screen. The technician turns it (`rotateBy`) and resizes it
 * (`setScale`) with gestures. `snapshot` hands the canvas to the camera grab so the frame sent to
 * the AI shows the machine where the technician sees it, plus the fault card, which is not shown
 * on screen.
 */
import * as THREE from 'three';
import { MachineScene, type MachineState } from './machineScene';
import type { FaultCard, FaultModel } from './faultModels';

export const OVERLAY_SCALE_MIN = 0.5;
export const OVERLAY_SCALE_MAX = 3;

/** Point the camera looks at, below the machine's centre so it sits above the Copilot box. */
const LOOK_AT = new THREE.Vector3(0, -0.07, 0);
const CAMERA_POSITION = new THREE.Vector3(0, 0.5, 1.75);
/** Starting turn of the machine so it shows a 3/4 view with the faulty spindle facing out. */
const BASE_YAW = -0.45;

export function clampOverlayScale(scale: number): number {
  return Math.min(OVERLAY_SCALE_MAX, Math.max(OVERLAY_SCALE_MIN, scale));
}

export interface MachineOverlayCallbacks {
  onLoaded?: () => void;
  onError?: (message: string) => void;
}

export class MachineOverlay {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 0.01, 10);
  private readonly turntable = new THREE.Group();
  private readonly clock = new THREE.Clock();
  private readonly machine: MachineScene;
  private readonly resizeObserver: ResizeObserver | null = null;

  constructor(
    private readonly container: HTMLElement,
    model: FaultModel,
    card: FaultCard,
    callbacks: MachineOverlayCallbacks = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'm-ar-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(1.5, 3, 2);
    const fill = new THREE.DirectionalLight(0x8b7bff, 0.8);
    fill.position.set(-2, 1.5, -1.5);
    this.scene.add(key, fill);

    this.machine = new MachineScene(model, card, callbacks.onLoaded, callbacks.onError);
    this.turntable.rotation.y = BASE_YAW;
    this.turntable.add(this.machine.root);
    this.scene.add(this.turntable);

    this.camera.position.copy(CAMERA_POSITION);
    this.camera.lookAt(LOOK_AT);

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

  /** Turns the machine about its vertical axis. */
  public rotateBy(radians: number): void {
    this.turntable.rotation.y += radians;
  }

  public setScale(scale: number): void {
    this.turntable.scale.setScalar(clampOverlayScale(scale));
  }

  /**
   * Renders now and returns the canvas. Draw it straight away: without `preserveDrawingBuffer`
   * the WebGL picture is only readable in the same task as the render.
   */
  public snapshot(): HTMLCanvasElement {
    this.machine.setCardVisible(true);
    this.renderer.render(this.scene, this.camera);
    this.machine.setCardVisible(false);
    return this.renderer.domElement;
  }

  public dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver?.disconnect();
    this.machine.dispose();
    this.renderer.dispose();
    this.renderer.domElement.parentElement?.removeChild(this.renderer.domElement);
  }

  private resize(): void {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    // Keep the whole 45 cm machine in view on narrow portrait screens.
    this.camera.fov = width / height < 0.7 ? 46 : 35;
    this.camera.updateProjectionMatrix();
  }

  private readonly onFrame = (): void => {
    const delta = Math.min(this.clock.getDelta(), 0.1);
    this.machine.update(delta, this.clock.elapsedTime);
    this.renderer.render(this.scene, this.camera);
  };
}
