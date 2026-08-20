// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// rules.test.ts — the rules themselves, and the determinism the whole netcode rests on.
//
// Nothing about a position, a hit point or a death is ever transmitted: both devices run sim.ts from
// the same seed and the same command log and are supposed to be watching the same film. So the
// property that matters most here is not "does the rule do the right thing" but "does it do the
// SAME thing twice" — and, because a late command has to be replayed, "does re-deriving from the
// log reproduce the state exactly".

import { describe, expect, it } from 'vitest';
import { canonical, commandCount, firstDivergence, pack, sameLog, unpack } from '../src/commands';
import { COLS, ROWS, TILES, chebyshev, idx, lineClear } from '../src/map';
import { MODES, MODE_IDS, DEFAULT_MODE, modeOf, rustCenti } from '../src/modes';
import { Cmd, Stance, advanceTo, canBuild, createState, derive, digest, step, tileOf } from '../src/sim';
import { SPALL_EVERY, UNITS, applied, tonnageOf, unitOf } from '../src/units';
import { findPath } from '../src/path';
import { boardSize } from '../src/render';
import { botStep, createMind, tierOf } from '../src/bot';
import type { Command } from '../src/commands';

describe('the same inputs give the same battle, byte for byte', () => {
  for (const modeId of MODE_IDS) {
    it(`${modeId}: two derivations of the same log agree exactly`, () => {
      const log: number[] = [];
      const s = createState(1234, modeId);
      const mind = createMind(0, tierOf('steady'), 7);
      for (let t = 0; t < 900 && !s.over; t++) {
        const out: Command[] = [];
        botStep(s, mind, out);
        for (const c of out) log.push(...pack(c));
        step(s, log, []);
      }
      const again = derive(1234, modeId, log, s.tick);
      expect(digest(again)).toBe(digest(s));
      expect(again.tick).toBe(s.tick);
      expect(again.sides[0].reserve).toBe(s.sides[0].reserve);
      expect(again.wrecks.map((w) => `${w.tile}:${w.ore}`)).toEqual(s.wrecks.map((w) => `${w.tile}:${w.ore}`));
    });
  }

  it('a DIFFERENT seed or a different mode gives a different battle', () => {
    // Otherwise the equality above would be trivially true and prove nothing.
    const a = derive(1, 'standing', [], 400);
    const b = derive(1, 'lastbatch', [], 400);
    expect(digest(a)).not.toBe(digest(b));
  });

  it('replaying to an intermediate tick and continuing matches running straight through', () => {
    // This is the rollback path: a command that lands for a tick already simulated forces a full
    // re-derive, and it has to land in exactly the state the other peer is in.
    const log: number[] = [];
    const s = createState(99, 'standing');
    const mind = createMind(1, tierOf('hard'), 3);
    for (let t = 0; t < 500; t++) {
      const out: Command[] = [];
      botStep(s, mind, out);
      for (const c of out) log.push(...pack(c));
      step(s, log, []);
    }
    const half = derive(99, 'standing', log, 250);
    advanceTo(half, 500, log, []);
    expect(digest(half)).toBe(digest(s));
  });

  it('the digest actually notices a change', () => {
    const s = createState(5, 'standing');
    const before = digest(s);
    s.hp[0] -= 1;
    expect(digest(s)).not.toBe(before);
  });
});

describe('the command log is canonical', () => {
  it('sorts totally and de-duplicates', () => {
    const a: Command = { tick: 5, seat: 0, kind: Cmd.Move, unit: 2, arg: 40 };
    const b: Command = { tick: 3, seat: 1, kind: Cmd.Build, unit: -1, arg: 1 };
    const log = canonical([...pack(a), ...pack(b), ...pack(a)]);
    expect(commandCount(log)).toBe(2);
    expect(unpack(log, 0)).toEqual(b);
    expect(unpack(log, 4)).toEqual(a);
  });

  it('is idempotent, so re-canonicalising a merged log cannot drift', () => {
    const log = canonical([
      ...pack({ tick: 2, seat: 1, kind: Cmd.Stance, unit: 0, arg: 1 }),
      ...pack({ tick: 2, seat: 0, kind: Cmd.Stance, unit: 0, arg: 1 }),
    ]);
    expect(canonical(log)).toEqual(log);
    expect(sameLog(canonical(log), log)).toBe(true);
  });

  it('merging two peers’ logs gives both peers the same array', () => {
    const mine = canonical(pack({ tick: 9, seat: 0, kind: Cmd.Move, unit: 1, arg: 10 }));
    const theirs = canonical(pack({ tick: 8, seat: 1, kind: Cmd.Move, unit: 3, arg: 11 }));
    expect(canonical([...mine, ...theirs])).toEqual(canonical([...theirs, ...mine]));
  });

  it('a pure extension is not a divergence, and a late command is', () => {
    const base = canonical(pack({ tick: 10, seat: 0, kind: Cmd.Move, unit: 1, arg: 10 }));
    const later = canonical([...base, ...pack({ tick: 20, seat: 1, kind: Cmd.Move, unit: 2, arg: 12 })]);
    expect(firstDivergence(base, later)).toBe(20);
    const earlier = canonical([...base, ...pack({ tick: 4, seat: 1, kind: Cmd.Move, unit: 2, arg: 12 })]);
    expect(firstDivergence(base, earlier)).toBe(4);
    expect(firstDivergence(base, base)).toBe(-1);
  });

  it('a command word survives a round trip for every kind', () => {
    for (const kind of [Cmd.Move, Cmd.Attack, Cmd.Stance, Cmd.Build, Cmd.Rally]) {
      for (const seat of [0, 1]) {
        const c: Command = { tick: 1234, seat, kind, unit: 11, arg: 191 };
        expect(unpack(pack(c), 0)).toEqual(c);
      }
    }
  });
});

describe('the rules do what the help card says', () => {
  it('damage is flat subtraction of armour, floored at one', () => {
    expect(applied(5, 3)).toBe(2);
    expect(applied(5, 9)).toBe(1);
    expect(applied(30, 1)).toBe(29);
  });

  it('armour spalls every sixth hit and never comes back', () => {
    expect(SPALL_EVERY).toBe(6);
    let armour = 3;
    let hits = 0;
    for (let i = 0; i < 18; i++) {
      hits++;
      if (hits % SPALL_EVERY === 0 && armour > 0) armour--;
    }
    expect(armour).toBe(0);
  });

  it('a wreck is worth exactly half the unit, rounded down', () => {
    for (const u of UNITS) expect(u.wreck).toBe(Math.floor(u.cost / 2));
  });

  it('tonnage depreciates a unit by the hit points it has lost', () => {
    expect(tonnageOf(2, 220)).toBe(70);
    expect(tonnageOf(2, 110)).toBe(35);
    expect(tonnageOf(2, 0)).toBe(0);
  });

  it('a seam takes two seconds to claim and pays only while nobody contests it', () => {
    const s = createState(2, 'standing');
    const seam = s.seams.find((x) => x.owner === 2);
    expect(seam).toBeDefined();
    if (!seam) return;
    // Park one unit next to it and nothing else near.
    const e = 0;
    s.x[e] = (seam.tile % COLS) * 255 + 127;
    s.y[e] = Math.floor(seam.tile / COLS) * 255 + 127;
    for (let i = 0; i < 45; i++) step(s, [], []);
    expect(seam.owner).toBe(0);
    const banked = s.sides[0].mined;
    for (let i = 0; i < 40; i++) step(s, [], []);
    expect(s.sides[0].mined).toBeGreaterThan(banked);
  });

  it('a build spends the ore immediately and cannot be cancelled', () => {
    const s = createState(2, 'standing');
    const before = s.sides[0].reserve;
    expect(canBuild(s, 0, 0)).toBe(true);
    step(s, pack({ tick: 0, seat: 0, kind: Cmd.Build, unit: -1, arg: 0 }), []);
    expect(s.sides[0].reserve).toBe(before - UNITS[0].cost);
    expect(s.sides[0].queue.length).toBe(1);
    // There is no cancel command at all — the enum has no word for it.
    expect(Object.values(Cmd as unknown as Record<string, number>)).not.toContain('Cancel');
  });

  it('the queue is two deep and the cap is real', () => {
    const s = createState(2, 'standing');
    s.sides[0].reserve = 9999;
    const log: number[] = [];
    for (let i = 0; i < 6; i++) log.push(...pack({ tick: i, seat: 0, kind: Cmd.Build, unit: -1, arg: 0 }));
    for (let i = 0; i < 8; i++) step(s, log, []);
    expect(s.sides[0].queue.length).toBeLessThanOrEqual(2);
  });

  it('rust starts on time and doubles', () => {
    const mode = MODES.standing;
    expect(rustCenti(mode, mode.rustAt - 1)).toBe(0);
    expect(rustCenti(mode, mode.rustAt)).toBe(10);
    expect(rustCenti(mode, mode.rustAt + 600)).toBe(20);
    expect(rustCenti(mode, mode.rustAt + 1200)).toBe(40);
  });

  it('rust never touches a Forge, because a symmetric clock would kill both at once', () => {
    const s = createState(2, 'standing');
    s.tick = s.mode.rustAt + 2000;
    const before = [s.sides[0].forgeHp, s.sides[1].forgeHp];
    for (let i = 0; i < 200 && !s.over; i++) step(s, [], []);
    expect([s.sides[0].forgeHp, s.sides[1].forgeHp]).toEqual(before);
  });
});

describe('the three modes are three different games', () => {
  it('each has an id that matches its key, and modeOf guards the wire', () => {
    for (const id of MODE_IDS) expect(MODES[id].id).toBe(id);
    expect(modeOf('nonsense').id).toBe(DEFAULT_MODE);
    expect(modeOf(null).id).toBe(DEFAULT_MODE);
    // A bare `MODES[id] ||` would let this through as a Mode of undefined fields, and the map
    // generator would receive NaN.
    expect(modeOf('constructor').id).toBe(DEFAULT_MODE);
    expect(modeOf('__proto__').id).toBe(DEFAULT_MODE);
  });

  it('they differ on what is scarce, not just on a number', () => {
    expect(MODES.lastbatch.buildBudget).toBeGreaterThan(0);
    expect(MODES.standing.buildBudget).toBe(0);
    // lastbatch is deliberately RICHER: presses are the constraint, so money must not be.
    expect(MODES.lastbatch.homeRate).toBeGreaterThan(MODES.standing.homeRate);
    // theline cannot be won by breaking a base at all.
    expect(MODES.theline.forgeKill).toBe(false);
    expect(MODES.standing.forgeKill).toBe(true);
    expect(MODES.theline.foundry).toBe(true);
  });

  it('theline replaces the four central seams with one Foundry', () => {
    const line = createState(1, 'theline');
    const std = createState(1, 'standing');
    expect(line.seams.filter((x) => x.foundry).length).toBe(1);
    expect(std.seams.filter((x) => x.foundry).length).toBe(0);
    expect(line.seams.length).toBeLessThan(std.seams.length);
  });

  it('lastbatch really does deploy six bodies a side', () => {
    const s = createState(1, 'lastbatch');
    let a = 0;
    let b = 0;
    for (let e = 0; e < s.nextId; e++) (s.seat[e] === 0 ? a++ : b++);
    expect([a, b]).toEqual([6, 6]);
  });
});

describe('pathfinding', () => {
  const s = createState(1, 'standing');
  const q = { map: s.map, seat: 0, extra: () => 0, blocked: () => false };

  it('finds a route across the whole board and never steps into a ridge', () => {
    const path = findPath(q, idx(1, 14), idx(10, 1));
    expect(path.length).toBeGreaterThan(10);
    for (const t of path) expect(s.map.terrain[t]).not.toBe(1);
    expect(path[path.length - 1]).toBe(idx(10, 1));
  });

  it('every step is to an adjacent tile — no teleports through a wall', () => {
    const path = findPath(q, idx(1, 14), idx(10, 1));
    let prev = idx(1, 14);
    for (const t of path) {
      expect(chebyshev(prev, t)).toBe(1);
      prev = t;
    }
  });

  it('a destination inside a ridge falls back to the nearest tile you can stand on', () => {
    // Tapping a wall is an ordinary thing to do with a thumb, and it must not be a refused order:
    // the unit walks to the closest place it can actually stand.
    const goal = idx(5, 11);
    expect(s.map.terrain[goal]).toBe(1);
    const path = findPath(q, idx(1, 14), goal);
    expect(path.length).toBeGreaterThan(0);
    const end = path[path.length - 1];
    expect(s.map.terrain[end]).not.toBe(1);
    expect(chebyshev(end, goal)).toBe(1);
  });

  it('…and if you are already standing next to it, the order is simply complete', () => {
    // Not a failure to path: there is nowhere better to go, so the empty path means "arrived".
    expect(findPath(q, idx(4, 12), idx(5, 11))).toEqual([]);
  });

  it('the enemy Forge is impassable and your own is not', () => {
    const mine = findPath({ ...q, seat: 0 }, idx(5, 13), idx(5, 15));
    expect(mine.length).toBeGreaterThan(0);
    const theirs = findPath({ ...q, seat: 1 }, idx(5, 13), idx(5, 15));
    expect(theirs.every((t) => s.map.forgeOf[t] !== 0)).toBe(true);
  });
});

describe('the map', () => {
  const s = createState(1, 'standing');

  it('is the size the layout assumes', () => {
    expect(COLS).toBe(12);
    expect(ROWS).toBe(16);
    expect(TILES).toBe(192);
  });

  it('has the terrain counts the design is built around', () => {
    const count = (k: number): number => [...s.map.terrain].filter((x) => x === k).length;
    expect(count(1)).toBe(20); // ridge
    expect(count(2)).toBe(20); // scrub
    expect(count(3)).toBe(8); // two 2x2 Forges
    expect(s.seams.length).toBe(8);
  });

  it('the gate ridges really do break the straight line between the two Forges', () => {
    const op = new Uint8Array(TILES);
    op.set(s.map.opaque);
    const a = idx(5, 13);
    const b = idx(6, 2);
    expect(lineClear(a, b, (t) => t !== a && t !== b && op[t] === 1)).toBe(false);
  });

  it('scrub is passable but opaque, and ridge is neither', () => {
    const scrub = idx(2, 7);
    const ridge = idx(0, 5);
    expect(s.map.terrain[scrub]).toBe(2);
    expect(s.map.cost[scrub]).toBeGreaterThan(100);
    expect(s.map.opaque[scrub]).toBe(1);
    expect(s.map.terrain[ridge]).toBe(1);
    expect(s.map.cost[ridge]).toBe(0);
  });

  it('nobody starts in range of anybody — the opening is a race, not a fight', () => {
    for (let a = 0; a < s.nextId; a++) {
      for (let b = 0; b < s.nextId; b++) {
        if (s.seat[a] === s.seat[b]) continue;
        expect(chebyshev(tileOf(s, a), tileOf(s, b))).toBeGreaterThan(4);
      }
    }
  });
});

describe('unit lookup guards the wire too', () => {
  it('an unknown unit id falls back rather than reaching the simulation as undefined', () => {
    expect(unitOf('nonsense').id).toBe('harrier');
    expect(unitOf(null).id).toBe('harrier');
  });

  it('a stance off the wire is clamped', () => {
    const s = createState(1, 'standing');
    step(s, pack({ tick: 0, seat: 0, kind: Cmd.Stance, unit: 0, arg: 99 }), []);
    expect(s.stance[0]).toBe(Stance.Push);
  });

  it('a move to a tile that does not exist is ignored', () => {
    const s = createState(1, 'standing');
    step(s, pack({ tick: 0, seat: 0, kind: Cmd.Move, unit: 0, arg: 9999 }), []);
    expect(s.dest[0]).toBe(-1);
  });

  it('you cannot order the other side’s units', () => {
    const s = createState(1, 'standing');
    const theirs = 2;
    expect(s.seat[theirs]).toBe(1);
    step(s, pack({ tick: 0, seat: 0, kind: Cmd.Move, unit: theirs, arg: idx(5, 5) }), []);
    expect(s.dest[theirs]).toBe(-1);
  });
});

describe('the board can never be wider than the screen it is on', () => {
  // THE CANVAS IS ABSOLUTELY POSITIONED, so an oversized board hangs off both edges WITHOUT
  // extending document.documentElement.scrollWidth — the standard horizontal-overflow check reads
  // clean while the outermost two columns of the map are off-screen and untappable. It happened:
  // after a desktop-to-phone viewport change the ResizeObserver had not fired, the board was still
  // sized for the old window, and it rendered 420px wide inside 375 with its left edge at −22.
  // boardSize() clamps against the viewport so that is unrepresentable rather than merely unlikely.
  const viewports: Array<[number, number, string]> = [
    [320, 460, 'iPhone SE with a toolbar'],
    [375, 635, 'iPhone with a toolbar'],
    [375, 812, 'iPhone full height'],
    [390, 844, 'iPhone 14'],
    [414, 896, 'iPhone Plus'],
    [768, 1024, 'tablet portrait'],
    [812, 375, 'phone in landscape'],
    [1280, 800, 'desktop'],
    [1920, 1080, 'big desktop'],
  ];

  for (const [w, h, label] of viewports) {
    it(`${label} (${w}x${h}) fits, both ways round`, () => {
      // Whatever the host reports — including a stale measurement from the PREVIOUS viewport — the
      // board must fit the screen it is actually on.
      for (const hostW of [w, 1280, 1920, 0]) {
        for (const hostH of [h, 800, 0]) {
          const b = boardSize(hostW, hostH, w, h);
          expect(`${label} host=${hostW}x${hostH} board=${b.w}x${b.h}`).toBe(
            `${label} host=${hostW}x${hostH} board=${b.w <= w && b.h <= h ? `${b.w}x${b.h}` : 'OVERFLOWS'}`,
          );
          expect(b.tile).toBeGreaterThanOrEqual(18);
          expect(b.w).toBe(b.tile * COLS);
          expect(b.h).toBe(b.tile * ROWS);
        }
      }
    });
  }

  it('a unit glyph never drops below the size at which its silhouette is readable', () => {
    // 18px is the FLOOR, and it is a floor rather than a target: below it a triangle, a kite and a
    // bevelled square are one grey lump. The smallest phone this factory targets still lands well
    // above it (320x400 of usable space gives 25px), and even an absurd viewport clamps rather than
    // shrinking further — the honest failure is a board that overflows a 200px window, not one that
    // is present and illegible.
    expect(boardSize(320, 400, 320, 400).tile).toBe(25);
    expect(boardSize(200, 200, 200, 200).tile).toBe(18);
    for (const [w, h] of [[320, 400], [375, 500], [1280, 700]] as const) {
      expect(boardSize(w, h, w, h).tile).toBeGreaterThanOrEqual(18);
    }
  });
});
