import { describe, it, expect, vi, afterEach } from 'vitest';
import { captureSize, isSurfaceSessionSupported, yawToward } from './surfaceSession';

describe('yawToward', () => {
  it('turns the machine front (+z) toward the technician', () => {
    expect(yawToward({ x: 0, z: 0 }, { x: 0, z: 2 })).toBeCloseTo(0);
    expect(yawToward({ x: 0, z: 0 }, { x: 1, z: 0 })).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(yawToward({ x: 0, z: 0 }, { x: 0, z: -1 }))).toBeCloseTo(Math.PI);
  });

  it('works from where the machine sits, not the origin', () => {
    expect(yawToward({ x: 2, z: 3 }, { x: 1, z: 3 })).toBeCloseTo(-Math.PI / 2);
  });
});

describe('captureSize', () => {
  it('scales the frame down to 1024 wide, keeping the aspect ratio', () => {
    expect(captureSize(1440, 2560)).toEqual({ width: 1024, height: 1820 });
  });

  it('never scales a small frame up', () => {
    expect(captureSize(640, 480)).toEqual({ width: 640, height: 480 });
  });
});

describe('isSurfaceSessionSupported', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is false without WebXR (iPhone Safari, desktop)', async () => {
    vi.stubGlobal('navigator', { ...navigator, xr: undefined });
    expect(await isSurfaceSessionSupported()).toBe(false);
  });

  it('asks the browser for immersive-ar', async () => {
    const isSessionSupported = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal('navigator', { ...navigator, xr: { isSessionSupported } });
    expect(await isSurfaceSessionSupported()).toBe(true);
    expect(isSessionSupported).toHaveBeenCalledWith('immersive-ar');
  });

  it('is false when the check throws', async () => {
    vi.stubGlobal('navigator', { ...navigator, xr: { isSessionSupported: () => Promise.reject(new Error('no')) } });
    expect(await isSurfaceSessionSupported()).toBe(false);
  });
});
