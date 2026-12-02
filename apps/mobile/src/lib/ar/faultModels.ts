/**
 * Registry of the 3D machine models the AR view can place, with where their fault sits, plus the
 * text of the fault card drawn over the model. Adding a model means adding one entry.
 */

export interface ModelAttribution {
  title: string;
  author: string;
  source: string;
  license: string;
}

/** Point in the model's bounding box as per-axis fractions (0 = min, 1 = max). */
export type BoxFraction = [number, number, number];

export interface FaultModel {
  id: string;
  /** Model file served from `public/`. */
  url: string;
  /** Size the longest horizontal side is scaled to, in metres (fits on a desk). */
  footprintM: number;
  /** Yaw applied after loading so the faulty side faces the phone, in radians. */
  yaw: number;
  /** Where the worn insert meets the workpiece: the marker, chips and sparks start here. */
  faultAnchor: BoxFraction;
  /** Centre of the spindle that carries the cutter; the cutter reaches down to `faultAnchor`. */
  spindleAnchor: BoxFraction;
  /** Model axis the spindle turns about. */
  spindleAxis: 'x' | 'z';
  /** Top of the machine table under the cutter, where the workpiece is clamped. */
  tableAnchor: BoxFraction;
  attribution: ModelAttribution;
}

export const CNC_MILL: FaultModel = {
  id: 'lathe-cnc',
  url: '/models/lathe_cnc.glb',
  footprintM: 0.45,
  yaw: 0,
  faultAnchor: [0.565, 0.482, 0.66],
  spindleAnchor: [0.565, 0.545, 0.66],
  spindleAxis: 'z',
  tableAnchor: [0.565, 0.462, 0.66],
  attribution: {
    title: 'lathe cnc',
    author: 'yizhi',
    source: 'https://sketchfab.com/3d-models/lathe-cnc-3f9aa72ab6ba4160a849918f37739cae',
    license: 'CC-BY-4.0',
  },
};

export const FAULT_MODELS: readonly FaultModel[] = [CNC_MILL];

export const DEFAULT_FAULT_MODEL = CNC_MILL;

/** The model for a machine; every CNC currently uses the same machine. */
export function faultModelFor(_machine: string): FaultModel {
  return DEFAULT_FAULT_MODEL;
}

/** Label shown above the fault, e.g. "CNC-02 · Insert wear T07". */
export function faultLabel(machine: string, tool?: string): string {
  return tool ? `${machine} · Insert wear ${tool}` : `${machine} · Tool fault`;
}

/** Title and readings of the card drawn over the machine for one machine state. */
export interface FaultCardText {
  title: string;
  lines: string[];
}

export interface FaultCard {
  fault: FaultCardText;
  fixed: FaultCardText;
}

/**
 * The card over the machine. It is not shown on screen; it is drawn only into the camera frame
 * sent to the Copilot, so it names the symptoms the incident board holds for the demo story
 * (CNC-02 / T07 flank wear, mirrored from `backend/agents/scenario_fallbacks.py`). Without a
 * suspect tool it stays generic.
 */
export function faultCard(machine: string, tool?: string): FaultCard {
  if (!tool) {
    return {
      fault: { title: faultLabel(machine), lines: ['Cutting tool fault', 'Defects on machined parts'] },
      fixed: { title: `${machine} · Fixed`, lines: ['Tool replaced', 'Verify good parts'] },
    };
  }
  return {
    fault: {
      title: faultLabel(machine, tool),
      lines: [
        `${tool} flank wear VB > 0.3 mm · edge chipped`,
        'Spindle vibration +35% · chatter',
        `${tool} 2,400 / 2,000 rated cuts`,
        'Scratched AL-5083 housings',
      ],
    },
    fixed: {
      title: `${machine} · Fixed`,
      lines: [`${tool} new WNMG-080408 insert`, 'Vibration back to baseline', 'Verify good parts'],
    },
  };
}
