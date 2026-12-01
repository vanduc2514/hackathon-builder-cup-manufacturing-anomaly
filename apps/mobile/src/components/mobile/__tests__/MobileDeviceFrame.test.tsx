import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import MobileDeviceFrame from '../MobileDeviceFrame';

/** jsdom ships no matchMedia; light stub driven by the queries the frame actually asks for. */
function stubMatchMedia(active: string[]): void {
  vi.stubGlobal('matchMedia', (query: string) => {
    const matches = active.includes(query);
    const list = {
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    };
    return list as unknown as MediaQueryList;
  });
}

const APP_QUERY = '(max-width: 1024px), (any-pointer: coarse)';
const TABLET_QUERY = '(min-width: 541px)';

function renderFrame(): HTMLElement {
  const { container } = render(
    <MobileDeviceFrame>
      <div data-testid="screen">technician</div>
    </MobileDeviceFrame>,
  );
  return container;
}

describe('MobileDeviceFrame', () => {
  beforeEach(() => {
    stubMatchMedia([]);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders the app full-screen on a phone viewport', () => {
    stubMatchMedia([APP_QUERY]);
    const container = renderFrame();
    const bare = container.querySelector('.m-bare');
    expect(bare).not.toBeNull();
    expect(bare?.classList.contains('is-tablet')).toBe(false);
    expect(container.querySelector('.m-bare-stage')).not.toBeNull();
  });

  it('renders the tablet column on tablet viewports and landscape touch devices', () => {
    stubMatchMedia([APP_QUERY, TABLET_QUERY]);
    const container = renderFrame();
    expect(container.querySelector('.m-bare.is-tablet')).not.toBeNull();
  });

  it('keeps the desktop demo chassis when the viewport is a fine-pointer desktop', () => {
    const container = renderFrame();
    expect(container.querySelector('.m-bare')).toBeNull();
  });
});
