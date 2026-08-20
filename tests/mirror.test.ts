// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// mirror.test.ts — SEAT FAIRNESS, AT ZERO TOLERANCE. The most valuable test in this repository.
//
// The usual way to check a competitive game is fair is to run a few hundred bot-versus-bot matches
// and assert the win rate is near 50%. On n≈200 that carries a ±7pp band, so it can only catch a
// gross bias, and it tells you nothing about WHERE the bias is. This game can do much better,
// because its map is 180°-rotationally symmetric and its simulation makes no random draws: with two
// identical bots the two armies should be EXACT point reflections of each other, tick after tick,
// for the whole match. Any divergence at all is a bug, and the first tick it appears on names it.
//
// That is not a hypothetical. The first headless run of this game read 0–8 in every mode, and this
// probe found SEVEN independent causes, none of which a win-rate band would have located:
//
//   1. `spawnTile` broke ties on the raw tile index, so seat 0's reinforcements appeared one tile
//      FORWARD of its Forge and seat 1's one tile BACK from its own.
//   2. A* broke ties on the raw tile index, so the two seats walked around the same obstacle in
//      opposite senses and one was systematically on the better side of it.
//   3. The bot staggered its per-unit thinking by ENTITY ID, giving seat 0 a two-tick head start
//      on every decision for the whole match.
//   4. Damage was applied inside the unit loop, so in every mutual kill the lower entity id won.
//   5. Movement was applied inside the unit loop, so later units planned against a world in which
//      earlier ones had already moved.
//   6. Separation pushed in place, so mirrored pairs were resolved in different relative orders.
//   7. SUB was 256. `floor(x/SUB)` is only symmetric under the board's reflection when the width is
//      ≡ −1 (mod SUB), so a unit standing exactly on a tile boundary was read one tile north on one
//      side and not on the other — and captured a seam a tick earlier.
//
// Every one of those is invisible to a screenshot, to a unit test of the rules, and to a win rate.

import { describe, expect, it } from 'vitest';
import { botStep, createMind, tierOf } from '../src/bot';
import { pack, type Command } from '../src/commands';
import { COLS, MIRROR_X, MIRROR_Y, ROWS, TILES } from '../src/map';
import { MODE_IDS, modeOf } from '../src/modes';
import { createState, step, tileOf, tonnage, type State } from '../src/sim';

/** The first thing that is not a perfect 180° reflection, or '' if the board is still exact. */
function divergence(s: State): string {
  const a: number[] = [];
  const b: number[] = [];
  for (let e = 0; e < s.nextId; e++) (s.seat[e] === 0 ? a : b).push(e);
  if (a.length !== b.length) return `unit count ${a.length} vs ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = b[i];
    if (s.ord[p] !== s.ord[q]) return `#${i} ordinal ${s.ord[p]} vs ${s.ord[q]}`;
    if (s.type[p] !== s.type[q]) return `#${i} type`;
    if (s.alive[p] !== s.alive[q]) return `#${i} alive ${s.alive[p]} vs ${s.alive[q]}`;
    if (!s.alive[p]) continue;
    if (s.hp[p] !== s.hp[q]) return `#${i} hp ${s.hp[p]} vs ${s.hp[q]}`;
    if (s.armour[p] !== s.armour[q]) return `#${i} armour ${s.armour[p]} vs ${s.armour[q]}`;
    if (s.x[p] !== MIRROR_X - s.x[q]) return `#${i} x ${s.x[p]} vs mirror ${MIRROR_X - s.x[q]}`;
    if (s.y[p] !== MIRROR_Y - s.y[q]) return `#${i} y ${s.y[p]} vs mirror ${MIRROR_Y - s.y[q]}`;
    if (s.stance[p] !== s.stance[q]) return `#${i} stance`;
  }
  for (const seam of s.seams) {
    const m = s.seams.find((x) => x.tile === TILES - 1 - seam.tile);
    if (!m) continue;
    const owner = m.owner === 2 ? 2 : 1 - m.owner;
    if (seam.owner !== owner) return `seam ${seam.tile} owner ${seam.owner} vs mirror ${owner}`;
    if (seam.ore !== m.ore) return `seam ${seam.tile} ore ${seam.ore} vs ${m.ore}`;
    if (seam.milli !== m.milli) return `seam ${seam.tile} milli ${seam.milli} vs ${m.milli}`;
  }
  const wa = s.wrecks.map((w) => `${w.tile}:${w.ore}`).sort();
  const wb = s.wrecks.map((w) => `${TILES - 1 - w.tile}:${w.ore}`).sort();
  if (wa.join(',') !== wb.join(',')) return `wrecks ${wa.join(',')} vs ${wb.join(',')}`;
  for (const k of ['reserve', 'forgeHp', 'banked', 'presses', 'spent', 'mined', 'salvaged'] as const) {
    if (s.sides[0][k] !== s.sides[1][k]) return `${k} ${s.sides[0][k]} vs ${s.sides[1][k]}`;
  }
  return '';
}

/** Two bots of the same tier with NO personality noise — the strict, deterministic comparison. */
function runMirrored(modeId: string, ticks: number): { s: State; broke: string; at: number } {
  const s = createState(4242, modeId);
  const minds = [createMind(0, tierOf('steady'), 0), createMind(1, tierOf('steady'), 0)];
  const log: number[] = [];
  for (let t = 0; t < ticks && !s.over; t++) {
    const out: Command[] = [];
    for (let seat = 0; seat < 2; seat++) botStep(s, minds[seat], out);
    for (const c of out) log.push(...pack(c));
    step(s, log, []);
    const why = divergence(s);
    if (why) return { s, broke: why, at: s.tick };
  }
  return { s, broke: '', at: s.tick };
}

describe('the map is a true point reflection', () => {
  const s = createState(1, 'standing');
  it('every tile equals its 180° partner', () => {
    for (let t = 0; t < TILES; t++) {
      const m = TILES - 1 - t;
      expect(`${t}:${s.map.terrain[t]}`).toBe(`${t}:${s.map.terrain[m]}`);
      expect(`${t}:${s.map.cost[t]}`).toBe(`${t}:${s.map.cost[m]}`);
      expect(`${t}:${s.map.opaque[t]}`).toBe(`${t}:${s.map.opaque[m]}`);
    }
  });

  it('a Forge tile maps onto the OTHER seat’s Forge', () => {
    for (let t = 0; t < TILES; t++) {
      const m = TILES - 1 - t;
      if (s.map.forgeOf[t] === 2) continue;
      expect(s.map.forgeOf[m]).toBe(1 - s.map.forgeOf[t]);
    }
  });

  it('the sub-unit reflection is exact, so no position is ambiguous about which tile it is in', () => {
    // This is the property SUB=255 exists for. It has to hold for EVERY coordinate, not just the
    // tile centres, because a unit mid-step sits between them.
    for (let x = 0; x <= MIRROR_X; x++) {
      const here = Math.floor(x / (MIRROR_X + 1) * COLS);
      const there = Math.floor((MIRROR_X - x) / (MIRROR_X + 1) * COLS);
      expect(`${x}:${here + there}`).toBe(`${x}:${COLS - 1}`);
    }
    for (let y = 0; y <= MIRROR_Y; y++) {
      const here = Math.floor(y / (MIRROR_Y + 1) * ROWS);
      const there = Math.floor((MIRROR_Y - y) / (MIRROR_Y + 1) * ROWS);
      expect(`${y}:${here + there}`).toBe(`${y}:${ROWS - 1}`);
    }
  });

  it('the two openings are exact reflections of each other', () => {
    const a: number[] = [];
    const b: number[] = [];
    for (let e = 0; e < s.nextId; e++) (s.seat[e] === 0 ? a : b).push(tileOf(s, e));
    expect(a.map((t) => TILES - 1 - t).sort()).toEqual(b.slice().sort());
  });
});

describe('two identical bots stay exact reflections for a whole match', () => {
  for (const modeId of MODE_IDS) {
    it(`${modeId} never diverges`, () => {
      const mode = modeOf(modeId);
      const r = runMirrored(modeId, mode.hardEnd + 5);
      expect(`${modeId}: ${r.broke || 'exact'} @${r.at}`).toBe(`${modeId}: exact @${r.at}`);
    });

    it(`${modeId} therefore ends level, with neither seat ahead by a single point`, () => {
      const mode = modeOf(modeId);
      const r = runMirrored(modeId, mode.hardEnd + 5);
      expect(tonnage(r.s, 0)).toBe(tonnage(r.s, 1));
      // A mirrored match can only end in a draw or in both sides dying on the same tick.
      expect([2, -1]).toContain(r.s.winner);
    });
  }
});

describe('the probe would actually notice', () => {
  it('a one-sub-unit nudge to a single unit is reported', () => {
    // Mutation-verifying the gate itself: without this, "exact" might only mean the comparison is
    // too loose to see anything.
    const s = createState(4242, 'standing');
    expect(divergence(s)).toBe('');
    s.x[0] += 1;
    expect(divergence(s)).toMatch(/^#0 x /);
  });

  it('one ore of income to one side is reported', () => {
    const s = createState(4242, 'standing');
    s.sides[1].reserve += 1;
    expect(divergence(s)).toMatch(/^reserve /);
  });

  it('a seam captured on one side only is reported', () => {
    const s = createState(4242, 'standing');
    const seam = s.seams.find((x) => x.owner === 2);
    expect(seam).toBeDefined();
    if (seam) seam.owner = 0;
    expect(divergence(s)).toMatch(/^seam /);
  });
});
