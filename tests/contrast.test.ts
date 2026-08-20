// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// THE CONTRAST GATE. A sibling game in this fleet drew its walls at 1.14:1 against the board — in
// the right cells, at the right size, and completely invisible — and every geometry check passed,
// because a shape that is on-screen, correctly sized and the same colour as its background is
// geometrically perfect. On a moody dark palette, invisible reads as ATMOSPHERE in a screenshot.
//
// So every colour that carries meaning is held to WCAG 2.1 §1.4.11 — 3:1, the floor for a non-text
// graphic — against every surface it can ACTUALLY sit on. The honest part is the "actually":
// MARK_SURFACES is that map, because a blanket cross-product would be a lie in both directions (a
// wreck can never sit on a ridge, which is impassable; `ink` only ever appears inside a bright fill).
//
// The second half of the file is where the colour-blind claim is really settled. Cyan and amber are
// a BLUE–ORANGE axis rather than red–green, which survives both common dichromacies — but the
// stronger guarantee is that ownership is carried by three independent channels, so the board is
// playable in pure greyscale. Delete the glyph orientation or the fill style and the palette becomes
// a lie, which is why their existence is asserted here rather than left to the renderer's manners.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLYPH, GLYPH_SCALE, MARK_SURFACES, ON_BOARD, PALETTE, SEAT_COLOUR, SEAT_NAME, SURFACES } from '../src/palette';
import { UNITS } from '../src/units';

type Key = keyof typeof PALETTE;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a six-digit hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const hex = (k: string): string => PALETTE[k as Key] as string;

describe('the palette is well-formed', () => {
  it('is six-digit hex all the way down, so the ratios below mean something', () => {
    for (const [k, v] of Object.entries(PALETTE)) expect(`${k}=${v}`).toMatch(/^[a-zA-Z]+=#[0-9a-fA-F]{6}$/);
    for (const c of SEAT_COLOUR) expect(c).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('names a surface for every mark, and only real surfaces', () => {
    for (const mark of ON_BOARD) {
      expect(MARK_SURFACES[mark], `${mark} has no declared surfaces`).toBeDefined();
      expect(MARK_SURFACES[mark].length, `${mark} claims no surface at all`).toBeGreaterThan(0);
      for (const s of MARK_SURFACES[mark]) expect(SURFACES as readonly string[]).toContain(s);
    }
  });
});

describe('every mark clears 3:1 against every surface it can sit on', () => {
  for (const mark of ON_BOARD) {
    for (const surface of MARK_SURFACES[mark]) {
      it(`${mark} on ${surface}`, () => {
        const r = contrast(hex(mark), hex(surface));
        expect(`${mark}/${surface} = ${r.toFixed(2)}:1`).toBe(`${mark}/${surface} = ${r >= 3 ? r.toFixed(2) : 'TOO LOW'}:1`);
      });
    }
  }
});

describe('the terrain reads as terrain', () => {
  it('a ridge is a WALL against open ground, not a slightly different dark', () => {
    // The failure this whole file exists for. A ridge is the single most important thing to be able
    // to see on the board: it decides where you can walk and what you can shoot through.
    const r = contrast(PALETTE.ridge, PALETTE.open);
    expect(`ridge/open = ${r.toFixed(2)}`).toBe(`ridge/open = ${r >= 3 ? r.toFixed(2) : 'TOO LOW'}`);
  });

  it('scrub carries its meaning in the HATCH, and the hatch is what is held to the bar', () => {
    // The fill is deliberately dark — scrub is cover, and cover should not glow. The hatch is the
    // channel, so the hatch is what has to be legible, against both its own fill and open ground.
    expect(contrast(PALETTE.scrubhatch, PALETTE.scrub)).toBeGreaterThanOrEqual(3);
    expect(contrast(PALETTE.scrubhatch, PALETTE.open)).toBeGreaterThanOrEqual(3);
    // …and the fill must not be literally the same colour as open ground, or the tile disappears
    // whenever the hatch happens to fall between two pixels.
    expect(PALETTE.scrub).not.toBe(PALETTE.open);
  });

  it('the three surfaces a unit can stand on are all distinct', () => {
    expect(new Set([PALETTE.open, PALETTE.scrub, PALETTE.ridge]).size).toBe(3);
  });
});

describe('ownership survives greyscale, because colour is never the only channel', () => {
  it('the two seat colours are a blue–orange axis, not red–green', () => {
    const [you, foe] = SEAT_COLOUR;
    const rgb = (h: string): [number, number, number] => {
      const n = parseInt(h.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const [yr, , yb] = rgb(you);
    const [fr, , fb] = rgb(foe);
    // One is blue-dominant, the other red-dominant. Deuteranopia and protanopia both preserve the
    // blue–yellow axis, which is why this pair is safe and a red/green pair would not be.
    expect(yb).toBeGreaterThan(yr);
    expect(fr).toBeGreaterThan(fb);
  });

  it('each seat colour clears 3:1 on the board AND on the panel that labels it', () => {
    for (const c of SEAT_COLOUR) {
      for (const surface of [PALETTE.open, PALETTE.scrub, PALETTE.panel] as const) {
        const r = contrast(c, surface);
        expect(`${c} = ${r.toFixed(2)}`).toBe(`${c} = ${r >= 3 ? r.toFixed(2) : 'TOO LOW'}`);
      }
    }
  });

  it('the two seats are distinguishable from EACH OTHER, not merely from the board', () => {
    // Not held to 3:1 — two colours that are both bright against a dark board cannot also be 3:1
    // from each other; the luminance window is empty. This is the check that they are not the same,
    // and the shape channel below is what carries the difference for anyone who cannot see hue.
    expect(SEAT_COLOUR[0]).not.toBe(SEAT_COLOUR[1]);
    expect(Math.abs(luminance(SEAT_COLOUR[0]) - luminance(SEAT_COLOUR[1]))).toBeGreaterThan(0.02);
    expect(SEAT_NAME.length).toBe(2);
  });

  it('every unit type is a different SILHOUETTE, which is the channel that survives everything', () => {
    for (const u of UNITS) {
      const poly = GLYPH[u.id];
      expect(poly, `${u.id} has no glyph`).toBeDefined();
      expect(poly.length, `${u.id}'s glyph is too simple to read as a shape`).toBeGreaterThanOrEqual(4);
    }
    // Three genuinely different outlines: a narrow triangle, a wide kite, a bevelled square. If two
    // ever had the same vertex count AND the same width they would be one shape at 14px.
    const shapes = new Set(UNITS.map((u) => GLYPH[u.id].map(([x, y]) => `${x},${y}`).join(' ')));
    expect(shapes.size).toBe(UNITS.length);
    // …and a strict SIZE ladder on top of the shapes, so the type is readable from across the board
    // before the outline itself resolves.
    const scales = UNITS.map((u) => GLYPH_SCALE[u.id]);
    for (const s of scales) expect(s).toBeGreaterThan(0);
    for (let i = 1; i < scales.length; i++) {
      expect(`${UNITS[i].id} bigger than ${UNITS[i - 1].id}`).toBe(
        scales[i] > scales[i - 1] * 1.15 ? `${UNITS[i].id} bigger than ${UNITS[i - 1].id}` : 'LADDER TOO FLAT',
      );
    }
  });

  it('hit points are a fill, not a bar, so nothing extra is drawn per unit', () => {
    // Asserted at the source, because "no hp bars" is a claim about clutter that a screenshot at
    // 30px tiles cannot settle on its own.
    const render = readFileSync(join(__dirname, '..', 'src', 'render.ts'), 'utf8');
    expect(render).toMatch(/fill height/i);
    expect(render).not.toMatch(/hpBar|healthBar/);
  });
});

describe('the stylesheet paints what the palette declares', () => {
  const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'main.css'), 'utf8');

  it('every palette entry has a matching custom property', () => {
    // A palette module that passes its own contrast test while the stylesheet paints something else
    // entirely is a test that proves nothing at all.
    for (const [k, v] of Object.entries(PALETTE)) {
      const m = new RegExp(`--${k}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
      expect(m, `--${k} is not defined in the stylesheet`).not.toBeNull();
      expect((m as RegExpExecArray)[1].toLowerCase()).toBe(v.toLowerCase());
    }
  });

  it('never paints an element with `background: currentColor`', () => {
    // It resolves against the NEW colour, so the element is painted on itself: 1.0:1, invisible, and
    // the screenshot looks completely fine.
    expect(css).not.toMatch(/background(-color)?:\s*currentColor/i);
  });

  it('carries the defensive [hidden] rule, without which an overlay eats every tap on iOS', () => {
    expect(css).toMatch(/\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
  });

  it('body text on the panel is comfortably readable', () => {
    expect(contrast(PALETTE.text, PALETTE.panel)).toBeGreaterThanOrEqual(7);
  });
});
