/**
 * Registry of the 3D machine models the AR view can place, with where their fault sits.
 * Adding a model (e.g. the T250 lathe) means adding one entry; nothing else changes.
 */

export interface ModelAttribution {
  title: string;
  author: string;
  source: string;
  license: string;
}

export interface FaultModel {
  id: string;
  /** Model file served from `public/`. */
  url: string;
  /** Size the longest horizontal side is scaled to, in metres (fits on a desk). */
  footprintM: number;
  /** Yaw applied after loading so the faulty side faces the phone, in radians. */
  yaw: number;
  /**
   * Fault position as fractions of the model's bounding box (0 = min, 1 = max per axis),
   * e.g. the tool post of a lathe.
   */
  faultAnchor: [number, number, number];
  attribution: ModelAttribution;
}

export const LATHE_MACHINE: FaultModel = {
  id: 'lathe-machine',
  url: '/models/lathe_machine.glb',
  footprintM: 0.45,
  yaw: 0,
  faultAnchor: [0.62, 0.62, 0.72],
  attribution: {
    title: 'Lathe Machine',
    author: 'ridhobahri',
    source: 'https://sketchfab.com/3d-models/lathe-machine-ff2240fac41d42fc84eef90a0e241825',
    license: 'CC-BY-4.0',
  },
};

export const FAULT_MODELS: readonly FaultModel[] = [LATHE_MACHINE];

export const DEFAULT_FAULT_MODEL = LATHE_MACHINE;

/** The model for a machine; every CNC currently uses the lathe. */
export function faultModelFor(_machine: string): FaultModel {
  return DEFAULT_FAULT_MODEL;
}

/** Label shown above the fault, e.g. "CNC-02 · Insert wear T07". */
export function faultLabel(machine: string, tool?: string): string {
  return tool ? `${machine} · Insert wear ${tool}` : `${machine} · Tool fault`;
}
