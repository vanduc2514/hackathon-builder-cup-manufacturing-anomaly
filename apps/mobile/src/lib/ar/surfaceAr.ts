/**
 * Fallback for browsers without WebXR AR (see `surfaceSession.ts`). Opens a machine model in the
 * phone's native AR viewer, which detects a real surface and lets the technician place the model
 * on it: AR Quick Look (ARKit) on iPhone and Scene Viewer (ARCore) elsewhere, both via Google's
 * <model-viewer>. model-viewer turns the GLB into a USDZ for iOS on the fly, so one model file
 * serves both.
 */
import type { ModelViewerElement } from '@google/model-viewer';
import type { FaultModel } from './faultModels';

/** Status reported by model-viewer's `ar-status` event. */
export type SurfaceArStatus = 'not-presenting' | 'session-started' | 'object-placed' | 'failed';

export interface SurfaceAr {
  /** True when this browser has a native AR viewer (iOS Safari or ARCore Android). */
  canActivate(): boolean;
  /** Opens the native AR viewer; call it directly from a tap handler. */
  activate(): Promise<void>;
  dispose(): void;
}

/**
 * Loads model-viewer and mounts an invisible viewer for `model` inside `host`. The model loads
 * eagerly so the AR viewer opens without waiting for a download after the tap.
 */
export async function createSurfaceAr(
  host: HTMLElement,
  model: FaultModel,
  label: string,
  onStatus?: (status: SurfaceArStatus) => void,
): Promise<SurfaceAr> {
  await import('@google/model-viewer');
  const viewer = document.createElement('model-viewer') as ModelViewerElement;
  viewer.setAttribute('src', model.url);
  viewer.setAttribute('alt', label);
  viewer.setAttribute('ar', '');
  viewer.setAttribute('ar-modes', 'scene-viewer quick-look');
  viewer.setAttribute('ar-placement', 'floor');
  viewer.setAttribute('ar-scale', 'auto');
  viewer.setAttribute('loading', 'eager');
  viewer.className = 'm-surface-ar-viewer';

  const onArStatus = (event: Event): void => {
    const status = (event as CustomEvent<{ status: SurfaceArStatus }>).detail?.status;
    if (status) onStatus?.(status);
  };
  viewer.addEventListener('ar-status', onArStatus);
  host.appendChild(viewer);

  return {
    canActivate: () => viewer.canActivateAR,
    activate: () => viewer.activateAR(),
    dispose: () => {
      viewer.removeEventListener('ar-status', onArStatus);
      viewer.remove();
    },
  };
}
