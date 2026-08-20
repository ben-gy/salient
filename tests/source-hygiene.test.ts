// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// source-hygiene.test.ts — the things that are invisible until they are catastrophic.
//
// The control-byte check has bitten this factory twice. A raw control byte in a source file compiles
// and runs perfectly, then `file` reports the source as "data", git treats it as binary, `diff`
// refuses it — and PLAIN GREP SILENTLY MATCHES NOTHING IN IT, so any audit that greps the file gets
// an all-clear it did not earn. The second occurrence survived review for exactly that reason.
//
// The determinism greps are the other half, and they are the ones this game depends on: both
// devices run sim.ts from the same log and are supposed to be watching the same film, so a single
// Math.sin in the tick loop is not a rounding wobble — it is two players watching different films of
// the same orders, with no way to tell which is right.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..', 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(SRC);
const tsFiles = files.filter((f) => f.endsWith('.ts'));
const rel = (p: string): string => p.slice(SRC.length + 1);

/** Comments explain WHY these things are forbidden, so a comment mentioning one is not a breach. */
const codeOf = (path: string): string =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');


describe('the source is text a grep can actually read', () => {
  for (const f of files) {
    it(`${rel(f)} has no literal control bytes`, () => {
      const bytes = readFileSync(f);
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        const ok = b >= 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
        expect(ok, `byte 0x${b.toString(16)} at offset ${i} — write it as an escape`).toBe(true);
      }
    });
  }
});

describe('every first-party source file carries its SPDX header', () => {
  for (const f of tsFiles) {
    // The ambient type declarations are a few lines each and are not copyrightable prose.
    if (f.endsWith('.d.ts')) continue;
    it(rel(f), () => {
      const head = readFileSync(f, 'utf8').split('\n').slice(0, 3).join('\n');
      expect(head).toContain('SPDX-License-Identifier: AGPL-3.0-or-later');
      expect(head).toContain('Ben Richardson');
      expect(head).toContain('ADDITIONAL-TERMS.md');
    });
  }

  it('the stylesheet has one too', () => {
    const css = readFileSync(join(SRC, 'styles', 'main.css'), 'utf8');
    expect(css).toContain('SPDX-License-Identifier: AGPL-3.0-or-later');
  });
});

describe('nothing shipped talks to the console', () => {
  for (const f of tsFiles) {
    it(rel(f), () => {
      const text = readFileSync(f, 'utf8');
      expect(text, 'a shipped console call is noise in a player’s devtools').not.toMatch(
        /\bconsole\.(log|error|warn|info|debug)\s*\(/,
      );
    });
  }
});

describe('the engine is a dependency, never a copy', () => {
  it('there is no src/engine directory', () => {
    expect(files.some((f) => rel(f).startsWith('engine/'))).toBe(false);
  });

  it('every engine import is a package subpath, not a relative path', () => {
    for (const f of tsFiles) {
      const text = readFileSync(f, 'utf8');
      const bad = [...text.matchAll(/from '(\.\.?\/[^']*engine[^']*)'/g)];
      expect(bad.map((m) => `${rel(f)}: ${m[1]}`)).toEqual([]);
    }
  });

  it('the hosted feedback widget is never vendored or called via an import', () => {
    // It self-mounts from the script tag in the head; a local copy is a leftover, not a template.
    expect(files.some((f) => rel(f) === 'feedback.ts')).toBe(false);
    for (const f of tsFiles) expect(readFileSync(f, 'utf8')).not.toMatch(/mountFeedback/);
  });

  it('trystero is never a direct dependency', () => {
    // It arrives through the engine, pinned exactly. A `^0.21.0` here re-opens the door to the game
    // and the engine resolving different builds of the transport.
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['@ben-gy/game-engine']);
    expect(Object.keys(pkg.devDependencies ?? {})).not.toContain('trystero');
  });
});

describe('every sound the game plays is a sound that exists', () => {
  it('each ping()/sfx.play() literal in src/ is declared in CUES', async () => {
    const { CUES } = await import('../src/cues');
    const used = new Set<string>();
    for (const f of tsFiles) {
      // COMMENTS STRIPPED FIRST. cues.ts explains the hazard by writing `sfx.play('mistyped')` in
      // prose, and a grep over raw text reads that as a real call and fails on it — a check that
      // trips over its own documentation is a check nobody keeps.
      const text = codeOf(f);
      for (const m of text.matchAll(/\b(?:ping|pingCombat|sfx\.play)\(\s*'([a-zA-Z0-9_-]+)'/g)) used.add(m[1]);
    }
    expect(used.size, 'no cue calls found — has the grep drifted from the call style?').toBeGreaterThan(4);
    for (const cue of used) {
      expect(CUES, `'${cue}' is played but not declared — it would be SILENT, not an error`).toContain(cue);
    }
  });

  it('every declared cue is one a real mixer knows', async () => {
    const { CUES, PATCHES } = await import('../src/cues');
    const { DEFAULT_PATCHES } = await import('@ben-gy/game-engine/sound');
    for (const cue of CUES) {
      expect(
        Object.hasOwn(PATCHES, cue) || Object.hasOwn(DEFAULT_PATCHES, cue),
        `'${cue}' is declared but no patch defines it — play() would return silently`,
      ).toBe(true);
    }
  });
});

describe('the simulation may only use exactly-specified arithmetic', () => {
  // Every file both peers run from the same log. modes.ts is in the list deliberately: a mode table
  // holding `2.5` would feed a float straight into an integer milli-ore accumulator, one level below
  // where anybody thinks to look.
  const DETERMINISTIC = ['sim.ts', 'map.ts', 'units.ts', 'modes.ts', 'path.ts', 'bot.ts', 'commands.ts'];

  it('no transcendentals anywhere in the simulation', () => {
    // IEEE-754 pins +, −, ×, ÷ and sqrt to the bit on every conforming engine and says NOTHING about
    // sin, cos, atan2, pow or exp, which genuinely differ in the last place between JavaScript
    // engines. Salient sidesteps the question entirely: every quantity is an integer.
    for (const name of DETERMINISTIC) {
      expect(codeOf(join(SRC, name)), `${name} must reach the same answer on every device`).not.toMatch(
        /Math\.(sin|cos|tan|atan2?|pow|exp|log|hypot|cbrt)\s*\(/,
      );
    }
  });

  it('no Math.random in anything two peers run', () => {
    for (const name of DETERMINISTIC) {
      expect(codeOf(join(SRC, name)), `${name} must not roll dice`).not.toMatch(/Math\.random/);
    }
  });

  it('nothing deterministic reads a clock', () => {
    // A millisecond budget in the bot returns a different order on a slow phone than a fast one,
    // which is not a performance choice — it is a live desync.
    for (const name of DETERMINISTIC) {
      expect(codeOf(join(SRC, name)), `${name} must not depend on wall-clock time`).not.toMatch(
        /Date\.now|performance\.now/,
      );
    }
  });

  it('no decimal literals in the simulation’s own arithmetic', () => {
    // Positions are 1/255ths of a tile, income is milli-ore per tick, ranges are compared squared.
    // A stray `0.5` is the beginning of an accumulation that drifts apart between two devices.
    for (const name of ['sim.ts', 'map.ts', 'path.ts', 'commands.ts']) {
      const hits = [...codeOf(join(SRC, name)).matchAll(/(?<![\w.])\d+\.\d+/g)].map((m) => m[0]);
      expect(`${name}: ${hits.join(',')}`).toBe(`${name}: `);
    }
  });

  it('the simulation never iterates a Map or a Set', () => {
    // Insertion order is observable and the two peers do not insert in the same order.
    for (const name of DETERMINISTIC) {
      const code = codeOf(join(SRC, name));
      expect(`${name} new Set`, `${name} builds a Set — iterate an array in id order instead`).toBe(
        code.includes('new Set') || code.includes('new Map') ? `${name} HAS ONE` : `${name} new Set`,
      );
    }
  });

  it('and the comment-stripper this rests on actually strips comments', () => {
    // Without this the assertions above are vacuous the moment a comment says the forbidden word —
    // which is exactly how they first "passed" in a sibling game.
    expect(codeOf(join(SRC, 'sim.ts'))).not.toContain('NOBODY IS AUTHORITATIVE');
    expect(codeOf(join(SRC, 'sim.ts'))).toContain('export function step');
  });
});

describe('the renderer’s float maths never flows back into the simulation', () => {
  it('sim.ts does not import the renderer, the DOM or anything that could', () => {
    const code = readFileSync(join(SRC, 'sim.ts'), 'utf8');
    expect(code).not.toMatch(/from '\.\/render'/);
    expect(code).not.toMatch(/from '\.\/main'/);
    expect(code).not.toMatch(/\bdocument\b|\bwindow\b/);
  });

  it('nor does anything else the two peers both run', () => {
    for (const name of ['map.ts', 'units.ts', 'path.ts', 'bot.ts', 'commands.ts', 'modes.ts']) {
      const code = readFileSync(join(SRC, name), 'utf8');
      expect(`${name}`, `${name} touches the DOM`).toBe(/\bdocument\.|\bwindow\./.test(code) ? `${name} TOUCHES DOM` : `${name}`);
    }
  });
});
