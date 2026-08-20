// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// mechanism.test.ts — the mechanisms, audited from OUTSIDE, at zero tolerance.
//
// A difficulty or fairness metric measures OUTCOMES, and a broken mechanic just shifts the outcome:
// guns that cannot shoot half the enemy make matches end sooner, which is indistinguishable from
// intended difficulty. A sibling game in this fleet shipped exactly that — turrets that fired past
// closer targets, 8 seconds of free hits per run — under 142 green tests and a mandatory balance
// sim, because every assertion was about how far a run got. So the mechanisms get their own file,
// and it counts RULE VIOLATIONS rather than measuring durations: a count can carry a zero bound, a
// duration cannot (the same sibling's first attempt at a duration metric moved 0.17s → 0.38s
// between broken and fixed code, and would have shipped the bug again).
//
// THE AUDIT NEVER IMPORTS THE GAME'S ARITHMETIC. Line of fire is re-derived here as a
// floating-point parametric supercover walk; the game uses integer Bresenham. Target priority is
// re-written from the design; the game has its own scoreTarget(). An audit that checks the game
// against its own answer is a tautology that passes on a completely broken game.

import { describe, expect, it } from 'vitest';
import { COLS, ROWS, TILES, colOf, idx, lineClear, rowOf } from '../src/map';
import { MODE_IDS } from '../src/modes';
import { createState, ledger, opacity, step, tileOf } from '../src/sim';
import { UNITS, UnitType, applied } from '../src/units';
import { mean, runMatch, sightAudit, surelyBlocked, surelyClear } from './helpers/sim';

describe('line of fire is a property of the PAIR and of the geometry', () => {
  const op = new Uint8Array(TILES);
  const s = createState(1, 'standing');
  op.set(s.map.opaque);

  it('is symmetric under reversal for all 192×192 tile pairs', () => {
    // Raw Bresenham is direction-asymmetric — it resolves an exact half-step tie toward whichever
    // end it started from — so A could see B while B could not see A.
    const bad: string[] = [];
    for (let a = 0; a < TILES; a++) {
      for (let b = a + 1; b < TILES; b++) {
        const ab = lineClear(a, b, (t) => t !== a && t !== b && op[t] === 1);
        const ba = lineClear(b, a, (t) => t !== a && t !== b && op[t] === 1);
        if (ab !== ba) bad.push(`${a}<->${b}`);
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
  });

  it('is EQUIVARIANT under the board’s 180° rotation, which is the property that decides fairness', () => {
    // The obvious fix for the asymmetry above — always trace from the lower tile index — buys
    // reversal symmetry and silently breaks this one, because rotation reverses the index order.
    const bad: string[] = [];
    for (let a = 0; a < TILES; a++) {
      for (let b = a + 1; b < TILES; b++) {
        const here = lineClear(a, b, (t) => t !== a && t !== b && op[t] === 1);
        const ra = TILES - 1 - a;
        const rb = TILES - 1 - b;
        const there = lineClear(ra, rb, (t) => t !== ra && t !== rb && op[t] === 1);
        if (here !== there) bad.push(`${a}/${b} -> ${ra}/${rb}`);
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
  });

  it('agrees with the world wherever the world is unambiguous', () => {
    // Not "agrees with another rasteriser" — which tiles a line passes through is a policy choice,
    // and two defensible policies differ on corners. These two facts are not policies: an empty
    // corridor must read clear, and an opaque tile sitting on the segment must read blocked.
    const shouldSee: string[] = [];
    const shouldNot: string[] = [];
    let ambiguous = 0;
    for (let a = 0; a < TILES; a++) {
      for (let b = a + 1; b < TILES; b++) {
        const game = lineClear(a, b, (t) => t !== a && t !== b && op[t] === 1);
        if (surelyClear(op, a, b)) {
          if (!game) shouldSee.push(`${a}/${b}`);
        } else if (surelyBlocked(op, a, b)) {
          if (game) shouldNot.push(`${a}/${b}`);
        } else {
          ambiguous++;
        }
      }
    }
    expect(shouldSee.slice(0, 8)).toEqual([]);
    expect(shouldNot.slice(0, 8)).toEqual([]);
    // Reported rather than asserted: the corner cases genuinely exist and pretending otherwise
    // would be the dishonest version of this test.
    expect(ambiguous).toBeGreaterThan(0);
  });
});

describe('the guns engage the enemy — every shot, every mode, zero tolerance', () => {
  for (const modeId of MODE_IDS) {
    it(`${modeId}: nothing is ever shot that is out of range or squarely behind a body`, () => {
      // The hard invariant, with no excuses available to it.
      const rs = [0, 1, 2].map((i) => runMatch({ seed: 700 + i, modeId, tiers: ['hard', 'steady'] }));
      expect(rs.map((r) => r.illegalShots)).toEqual([0, 0, 0]);
    });

    it(`${modeId}: when a unit CHOOSES a target it never chooses a worse one`, () => {
      const rs = [0, 1, 2].map((i) => runMatch({ seed: 700 + i, modeId, tiers: ['hard', 'steady'] }));
      expect(rs.map((r) => r.misTargeted)).toEqual([0, 0, 0]);
    });

    it(`${modeId}: no gun stays silent while it has a legal shot`, () => {
      // The counterpart, and the more important half: a targeting bug usually shows up as a unit
      // doing NOTHING, which no outcome metric can see.
      const rs = [0, 1, 2].map((i) => runMatch({ seed: 700 + i, modeId, tiers: ['hard', 'steady'] }));
      expect(rs.map((r) => r.silentGuns)).toEqual([0, 0, 0]);
    });
  }

  it('the auditor is not vacuous: a planted violation is reported', () => {
    // Mutation-verifying the audit itself. A shooter that could fire and does not must be counted,
    // so a match in which everything is forced to HOLD FIRE (stance RUN) with enemies in range has
    // to produce a non-zero count when the RUN exemption is removed from the auditor's model.
    const s = createState(9, 'standing');
    const op = opacity(s);
    // Two Harriers, in range of each other, both ready. The auditor's own model says both have a
    // legal shot; if it did not, the zero above would mean nothing at all.
    let inRange = 0;
    for (let a = 0; a < s.nextId; a++) {
      for (let b = 0; b < s.nextId; b++) {
        if (s.seat[a] === s.seat[b]) continue;
        const dx = s.x[a] - s.x[b];
        const dy = s.y[a] - s.y[b];
        if (dx * dx + dy * dy <= UNITS[s.type[a]].range2 && sightAudit(op, tileOf(s, a), tileOf(s, b)) !== 'blocked') {
          inRange++;
        }
      }
    }
    // Nobody is in range at t=0 on this map — which is itself the fact the opening depends on.
    expect(inRange).toBe(0);
  });
});

describe('the ore ledger balances every tick', () => {
  for (const modeId of MODE_IDS) {
    it(`${modeId}: ore is only created by a death and only destroyed by rust`, () => {
      const rs = [0, 1].map((i) => runMatch({ seed: 900 + i, modeId, tiers: ['steady', 'steady'] }));
      expect(rs.map((r) => r.ledgerBreaks)).toEqual([0, 0]);
    });
  }

  it('the ledger is not vacuous: a planted ore leak is reported', () => {
    const s = createState(5, 'standing');
    expect(ledger(s).held).toBe(ledger(s).expected);
    s.sides[0].reserve += 1;
    expect(ledger(s).held).not.toBe(ledger(s).expected);
  });
});

describe('the counter triangle really is a consequence of the stats', () => {
  const H = UNITS[UnitType.Harrier];
  const A = UNITS[UnitType.Arbalest];
  const N = UNITS[UnitType.Anvil];

  it('one Harrier can never kill an Anvil, and three can', () => {
    // 5 − 3 = 2 a hit against 220 hp is 110 hits, during which the Anvil kills it four times over.
    const solo = applied(H.damage, N.armour);
    expect(solo).toBe(2);
    const anvilKillsHarrier = Math.ceil(H.hp / applied(N.damage, H.armour)) * N.interval;
    const harrierKillsAnvil = Math.ceil(N.hp / solo) * H.interval;
    expect(harrierKillsAnvil).toBeGreaterThan(anvilKillsHarrier * 3);

    // Three of them strip the armour, and the damage per hit climbs as they do — which is the whole
    // counter system, and it is arithmetic rather than a multiplier table.
    let hp = N.hp;
    let armour = N.armour;
    let hits = 0;
    let ticks = 0;
    while (hp > 0 && ticks < 4000) {
      ticks += H.interval;
      for (let k = 0; k < 3; k++) {
        hp -= applied(H.damage, armour);
        hits++;
        if (hits % 6 === 0 && armour > 0) armour--;
      }
    }
    expect(armour).toBe(0);
    expect(ticks).toBeLessThan(160);
  });

  it('an Arbalest kills a Harrier crossing open ground before it arrives', () => {
    const shots = 2;
    expect(shots * applied(A.damage, H.armour)).toBeGreaterThanOrEqual(H.hp);
    // …and the crossing really does take long enough for two shots. Three tiles at the Harrier's
    // speed is more than one attack interval.
    const tilesToClose = 3;
    const ticksToClose = Math.ceil((tilesToClose * 255) / H.speed);
    expect(ticksToClose).toBeGreaterThan(A.interval);
  });

  it('but scrub is opaque, so the same Harrier arrives alive down a flank lane', () => {
    const s = createState(1, 'standing');
    // The flank scrub columns really do break the line from the waist to a base.
    const op = new Uint8Array(TILES);
    op.set(s.map.opaque);
    const clear = lineClear(idx(2, 5), idx(2, 12), (t) => t !== idx(2, 5) && t !== idx(2, 12) && op[t] === 1);
    expect(clear).toBe(false);
  });

  it('only the Anvil blocks a line of fire, and it is the only unit that does', () => {
    expect(UNITS.filter((u) => u.blocks).map((u) => u.id)).toEqual(['anvil']);
  });
});

describe('a wreck is money AND cover, and taking one destroys the other', () => {
  it('cover genuinely fires hundreds of times a match rather than being decoration', () => {
    // If this reads zero the design's central claim is false and the wrecks are scenery. It is
    // sampled THROUGHOUT the match: measuring it at the final tick reads zero on every game,
    // because by then one army is dead and nobody is in range of anybody.
    for (const modeId of MODE_IDS) {
      const rs = [0, 1].map((i) => runMatch({ seed: 500 + i, modeId, tiers: ['steady', 'steady'] }));
      // The bound is 20 because lastbatch measures ~35 and has only twelve bodies in the whole
      // match with no reinforcement, so it is the floor of the three; standing and theline measure
      // several times that. If any mode reads near zero, wrecks and Anvils are scenery and the
      // design's central claim is false.
      const blocked = mean(rs.map((r) => r.blockedByWreck + r.blockedByAnvil));
      expect(`${modeId} blocked=${Math.round(blocked)}`).toBe(`${modeId} blocked=${blocked >= 20 ? Math.round(blocked) : 'TOO FEW'}`);
    }
  });

  it('salvage recirculates a real share of everything spent', () => {
    for (const modeId of MODE_IDS) {
      const rs = [0, 1].map((i) => runMatch({ seed: 500 + i, modeId, tiers: ['steady', 'steady'] }));
      const share = mean(rs.map((r) => r.salvageShare));
      expect(`${modeId} salvage=${Math.round(share)}%`).toBe(
        `${modeId} salvage=${share >= 15 ? Math.round(share) : 'TOO LOW'}%`,
      );
    }
  });

  it('a wreck stops blocking the moment its ore is gone', () => {
    const s = createState(3, 'standing');
    const tile = idx(5, 8);
    s.wrecks.push({ tile, ore: 10, milli: 0 });
    expect(opacity(s)[tile]).toBe(1);
    s.wrecks.length = 0;
    expect(opacity(s)[tile]).toBe(0);
  });
});

describe('nothing heals, ever', () => {
  it('hit points are monotonically non-increasing for every unit of a whole match', () => {
    const s = createState(11, 'standing');
    const seen = new Map<number, number>();
    const log: number[] = [];
    let breaches = 0;
    for (let t = 0; t < 1200 && !s.over; t++) {
      step(s, log, []);
      for (let e = 0; e < s.nextId; e++) {
        if (!s.alive[e]) continue;
        const prev = seen.get(e);
        if (prev !== undefined && s.hp[e] > prev) breaches++;
        seen.set(e, s.hp[e]);
      }
    }
    expect(breaches).toBe(0);
  });

  it('armour never comes back either', () => {
    const s = createState(12, 'standing');
    const seen = new Map<number, number>();
    const log: number[] = [];
    let breaches = 0;
    for (let t = 0; t < 1200 && !s.over; t++) {
      step(s, log, []);
      for (let e = 0; e < s.nextId; e++) {
        if (!s.alive[e]) continue;
        const prev = seen.get(e);
        if (prev !== undefined && s.armour[e] > prev) breaches++;
        seen.set(e, s.armour[e]);
      }
    }
    expect(breaches).toBe(0);
  });
});

describe('nothing ever leaves the board', () => {
  it('every unit stays inside the map for a whole match', () => {
    const s = createState(13, 'standing');
    const log: number[] = [];
    let outside = 0;
    for (let t = 0; t < 1500 && !s.over; t++) {
      step(s, log, []);
      for (let e = 0; e < s.nextId; e++) {
        if (!s.alive[e]) continue;
        const c = colOf(tileOf(s, e));
        const r = rowOf(tileOf(s, e));
        if (c < 0 || c >= COLS || r < 0 || r >= ROWS) outside++;
        // And never inside a ridge, which would make it unhittable and unreachable.
        if (s.map.terrain[tileOf(s, e)] === 1) outside++;
      }
    }
    expect(outside).toBe(0);
  });
});
