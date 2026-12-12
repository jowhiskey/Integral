// @vitest-environment jsdom
// Command icons: the six authored SVGs land as markup, get currentColor instead
// of the authored paint, and their clipPath ids are normalized per inlined
// instance (clip-<icon>-<seq>-<n>) so multiple instances never collide.

import { describe, expect, it } from 'vitest';

import { ICON_NAMES, iconSvg, inlineIcon } from '../src/editor/assets/icons.js';

const idsOf = (svg: string): string[] => [...svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const refsOf = (svg: string): string[] => [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);

describe('command icons', () => {
  it('pins the six icon names', () => {
    expect([...ICON_NAMES]).toEqual(['tab', 'root', 'squareroot', 'subscript', 'superscript', 'fraction']);
  });

  it('iconSvg: currentColor for the authored paint, per-instance clip ids, every url() ref resolves', () => {
    for (const name of ICON_NAMES) {
      const svg = iconSvg(name, 7);
      expect(svg, name).not.toContain('#26282C');
      expect(svg, name).toContain('currentColor');
      expect(svg, name).not.toMatch(/id="clip\d+"/); // no bare authored ids survive
      expect(svg, name).toMatch(new RegExp(`id="clip-${name}-7-\\d+"`));
      const ids = new Set(idsOf(svg));
      const refs = refsOf(svg);
      expect(refs.length, name).toBeGreaterThan(0);
      for (const ref of refs) expect(ids.has(ref), `${name}: url(#${ref})`).toBe(true);
    }
  });

  it('two instances of the same icon get disjoint, per-instance id sets', () => {
    const a = iconSvg('root', 1);
    const b = iconSvg('root', 2);
    expect(idsOf(a).filter((id) => idsOf(b).includes(id))).toEqual([]);
    expect(idsOf(a).every((id) => id.startsWith('clip-root-1-'))).toBe(true);
    expect(idsOf(b).every((id) => id.startsWith('clip-root-2-'))).toBe(true);
  });

  it('the default instance is a fresh sequence number per call', () => {
    expect(iconSvg('tab')).not.toBe(iconSvg('tab'));
  });

  it('inlineIcon parses to an appendable <svg> keeping the authored viewBox and normalized clip ids', () => {
    const svg = inlineIcon(document, 'fraction', 42);
    expect(svg.localName).toBe('svg');
    expect(svg.getAttribute('viewBox')).toBe('0 0 20 20');
    const clips = [...svg.querySelectorAll('clipPath')];
    expect(clips.length).toBe(2);
    for (const cp of clips) expect(cp.getAttribute('id')).toMatch(/^clip-fraction-42-\d+$/);
    const host = document.createElement('div');
    host.appendChild(svg);
    expect(host.querySelector('svg')).toBe(svg);
  });
});
