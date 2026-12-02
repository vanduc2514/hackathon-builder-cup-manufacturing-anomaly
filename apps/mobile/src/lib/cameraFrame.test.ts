import { describe, expect, it } from 'vitest';
import { coverCrop } from './cameraFrame';

describe('coverCrop', () => {
  it('cuts the sides of a landscape frame shown on a portrait screen', () => {
    expect(coverCrop(1920, 1080, 390, 844)).toEqual({
      sx: (1920 - 1080 * (390 / 844)) / 2,
      sy: 0,
      sw: 1080 * (390 / 844),
      sh: 1080,
    });
  });

  it('keeps the whole frame when the aspects match', () => {
    expect(coverCrop(1280, 720, 640, 360)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
  });

  it('cuts top and bottom of a tall frame shown in a wider box', () => {
    expect(coverCrop(720, 1280, 720, 720)).toEqual({ sx: 0, sy: 280, sw: 720, sh: 720 });
  });

  it('returns the full frame when a size is unknown', () => {
    expect(coverCrop(1280, 720, 0, 0)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
  });
});
