import { describe, it, expect } from 'vitest';
import { DEFAULT_FAULT_MODEL, FAULT_MODELS, faultCard, faultLabel, faultModelFor } from './faultModels';

describe('fault model registry', () => {
  it('has unique ids, public model paths, anchors inside the box and CC-BY credits', () => {
    expect(new Set(FAULT_MODELS.map((m) => m.id)).size).toBe(FAULT_MODELS.length);
    for (const model of FAULT_MODELS) {
      expect(model.url).toMatch(/^\/models\/.+\.glb$/);
      expect(model.footprintM).toBeGreaterThan(0.1);
      expect(model.footprintM).toBeLessThan(2);
      for (const f of [...model.faultAnchor, ...model.spindleAnchor, ...model.tableAnchor]) {
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
      }
      // The cutter hangs from the spindle down to the cut, which sits on the table.
      expect(model.spindleAnchor[1]).toBeGreaterThan(model.faultAnchor[1]);
      expect(model.faultAnchor[1]).toBeGreaterThan(model.tableAnchor[1]);
      expect(model.attribution.author).not.toBe('');
      expect(model.attribution.source).toMatch(/^https:\/\/sketchfab\.com\//);
    }
  });

  it('uses the CNC model for CNC machines and labels the fault with the suspect tool', () => {
    expect(faultModelFor('CNC-02')).toBe(DEFAULT_FAULT_MODEL);
    expect(faultLabel('CNC-02', 'T07')).toBe('CNC-02 · Insert wear T07');
    expect(faultLabel('CNC-02')).toBe('CNC-02 · Tool fault');
  });

  it('puts the incident readings on the fault card and the repair on the fixed card', () => {
    const card = faultCard('CNC-02', 'T07');
    expect(card.fault.title).toBe('CNC-02 · Insert wear T07');
    expect(card.fault.lines.join(' ')).toMatch(/T07 flank wear VB > 0.3 mm/);
    expect(card.fault.lines.join(' ')).toMatch(/vibration \+35%/);
    expect(card.fixed.title).toBe('CNC-02 · Fixed');
    expect(card.fixed.lines.join(' ')).toMatch(/WNMG-080408/);
  });

  it('keeps the card generic without a suspect tool', () => {
    const card = faultCard('CNC-05');
    expect(card.fault.title).toBe('CNC-05 · Tool fault');
    expect(card.fault.lines.join(' ')).not.toMatch(/T07|WNMG/);
  });
});
