import { describe, it, expect } from 'vitest';
import { DEFAULT_FAULT_MODEL, FAULT_MODELS, faultLabel, faultModelFor } from './faultModels';

describe('fault model registry', () => {
  it('has unique ids, public model paths, anchors inside the box and CC-BY credits', () => {
    expect(new Set(FAULT_MODELS.map((m) => m.id)).size).toBe(FAULT_MODELS.length);
    for (const model of FAULT_MODELS) {
      expect(model.url).toMatch(/^\/models\/.+\.glb$/);
      expect(model.footprintM).toBeGreaterThan(0.1);
      expect(model.footprintM).toBeLessThan(2);
      for (const f of model.faultAnchor) {
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
      }
      expect(model.attribution.author).not.toBe('');
      expect(model.attribution.source).toMatch(/^https:\/\/sketchfab\.com\//);
    }
  });

  it('uses the lathe for CNC machines and labels the fault with the suspect tool', () => {
    expect(faultModelFor('CNC-02')).toBe(DEFAULT_FAULT_MODEL);
    expect(faultLabel('CNC-02', 'T07')).toBe('CNC-02 · Insert wear T07');
    expect(faultLabel('CNC-02')).toBe('CNC-02 · Tool fault');
  });
});
