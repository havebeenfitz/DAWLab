import { describe, expect, it, vi } from 'vitest';
import { buildProjectMenuItems } from '../../contextMenuItems';

const base = { close: vi.fn(), open: vi.fn(), share: vi.fn(), manageTags: vi.fn() };
const labels = (working?: Parameters<typeof buildProjectMenuItems>[0]['working']) =>
  buildProjectMenuItems({ ...base, working }).map((i) => i.label);

describe("I'm working in the project menu", () => {
  it('says what a click does: set it, stop, or take over, right after Open', () => {
    expect(labels()).not.toContain('I’m Working on It');
    expect(labels({ mine: false, toggle: vi.fn() })[1]).toBe('I’m Working on It');
    expect(labels({ mine: true, toggle: vi.fn() })[1]).toBe('Stop Working');
    expect(labels({ mine: false, takeFrom: 'Lena', toggle: vi.fn() })[1]).toBe('Take Over from Lena…');
  });

  it('closes the menu and toggles', () => {
    const toggle = vi.fn();
    const close = vi.fn();
    buildProjectMenuItems({ ...base, close, working: { mine: false, toggle } })[1].onClick();
    expect(close).toHaveBeenCalled();
    expect(toggle).toHaveBeenCalled();
  });
});
