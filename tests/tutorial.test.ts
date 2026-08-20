// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// tutorial.test.ts — the tutorial is REPLAYED THROUGH THE REAL RULES, step by step.
//
// This is the test that stops the tutorial teaching a game that no longer exists. Each step is
// driven by issuing a genuine command into the genuine simulation, from the state the PREVIOUS step
// left behind — so if a rules change makes a step's move illegal, or its goal unreachable, or its
// copy a lie, this file goes red instead of the tutorial quietly going on being wrong.
//
// It is only possible because tutorial.ts is DATA driving the shipped state machine. A tutorial with
// its own private board could not be tested this way at all, which is exactly why it must not have
// one: a mock tutorial cannot fail this test AND cannot tell the truth.

import { describe, expect, it } from 'vitest';
import { Cmd, Stance, aliveCount, canBuild, step as simStep, tileOf, type State } from '../src/sim';
import { CLEAR_TILE, SEAM_TILE, STEPS, actors, allowed, setup } from '../src/tutorial';
import { pack, type Command } from '../src/commands';
import { UnitType } from '../src/units';
import { HALF, SUB, chebyshev, colOf, idx, rowOf } from '../src/map';

/** Play the sequence exactly as a player would, and report where it stops if it does. */
function play(): { s: State; reached: number; notes: string[] } {
  const s = setup();
  const log: number[] = [];
  const notes: string[] = [];
  const selection = new Set<number>();
  let reached = 0;

  const issue = (c: Omit<Command, 'tick' | 'seat'>): boolean => {
    if (!allowed(reached, s, c)) return false;
    log.push(...pack({ tick: s.tick, seat: 0, ...c }));
    return true;
  };
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks && !s.over; i++) {
      if (STEPS[reached]?.done(s, selection)) return;
      simStep(s, log, []);
    }
  };

  for (; reached < STEPS.length; reached++) {
    const st = STEPS[reached];
    const a = actors(s);
    if (st.id === 'select') {
      // The player taps a Harrier. Selection is client state, so the test models it the same way.
      selection.clear();
      selection.add(a.scout);
    } else if (st.id === 'capture') {
      issue({ kind: Cmd.Move, unit: a.scout, arg: SEAM_TILE });
      run(600);
    } else if (st.id === 'build') {
      issue({ kind: Cmd.Build, unit: -1, arg: UnitType.Anvil });
      run(5);
    } else if (st.id === 'blocked') {
      issue({ kind: Cmd.Move, unit: a.anvil, arg: CLEAR_TILE });
      run(400);
    } else if (st.id === 'kill') {
      // Everything the player has, at the nearest amber body.
      for (let e = 0; e < s.nextId; e++) {
        if (s.alive[e] && s.seat[e] === 0 && s.type[e] === UnitType.Harrier) {
          issue({ kind: Cmd.Attack, unit: e, arg: a.foe });
        }
      }
      run(1400);
    } else if (st.id === 'salvage') {
      const w = s.wrecks[0];
      for (let e = 0; e < s.nextId; e++) {
        if (s.alive[e] && s.seat[e] === 0 && s.type[e] === UnitType.Harrier) {
          issue({ kind: Cmd.Move, unit: e, arg: w.tile });
        }
      }
      run(900);
    }
    if (!st.done(s, selection)) {
      notes.push(`step ${reached + 1} (${st.id}) never completed at tick ${s.tick}`);
      break;
    }
  }
  return { s, reached, notes };
}

describe('the scripted sequence runs on the real rules', () => {
  const run = play();

  it('every step completes, in order, from the state the previous one produced', () => {
    expect(run.notes).toEqual([]);
    expect(run.reached).toBe(STEPS.length);
  });

  it('the match is still live at the end — a tutorial must hand over a playable game', () => {
    expect(run.s.over).toBe(false);
    expect(aliveCount(run.s, 0)).toBeGreaterThan(0);
  });
});

describe('each step is a real claim about the state', () => {
  const run = play();

  it('step 2 really captured the seam, and it really is still paying', () => {
    const seam = run.s.seams.find((x) => x.tile === SEAM_TILE);
    expect(seam?.owner).toBe(0);
    expect(run.s.sides[0].mined).toBeGreaterThan(0);
  });

  it('step 3 really spent the ore, with nothing refundable', () => {
    expect(run.s.sides[0].presses).toBeGreaterThan(0);
    expect(run.s.sides[0].spent).toBeGreaterThanOrEqual(70);
  });

  it('step 4 is a REAL blocked shot, and moving the Anvil REALLY unblocks it', () => {
    // Two halves, and the second is the one that matters. Asserting only "the target takes no
    // damage" passes for any reason at all — including the reason it passed the first time this was
    // written, which was that a corner ridge stood in the lane and the Anvil was irrelevant. The
    // positive control is what makes the step's premise a fact rather than a story.
    const still = (s: State): void => {
      for (let e = 0; e < s.nextId; e++) s.stance[e] = Stance.Hold;
    };

    const blocked = setup();
    const a0 = actors(blocked);
    // Collinear, in the strict sense: same column, and the Anvil strictly between the two rows.
    expect(colOf(tileOf(blocked, a0.arb))).toBe(colOf(tileOf(blocked, a0.foe)));
    expect(colOf(tileOf(blocked, a0.anvil))).toBe(colOf(tileOf(blocked, a0.arb)));
    const rArb = rowOf(tileOf(blocked, a0.arb));
    const rFoe = rowOf(tileOf(blocked, a0.foe));
    const rAnv = rowOf(tileOf(blocked, a0.anvil));
    expect(rAnv).toBeGreaterThan(Math.min(rArb, rFoe));
    expect(rAnv).toBeLessThan(Math.max(rArb, rFoe));
    expect(chebyshev(tileOf(blocked, a0.arb), tileOf(blocked, a0.foe))).toBeLessThanOrEqual(4);

    still(blocked);
    const before = blocked.hp[a0.foe];
    for (let i = 0; i < 200; i++) simStep(blocked, [], []);
    expect(blocked.hp[a0.foe], 'the Arbalest shot straight through its own Anvil').toBe(before);

    // THE POSITIVE CONTROL: the identical position with the Anvil one tile to the side.
    const clear = setup();
    const a1 = actors(clear);
    clear.x[a1.anvil] = colOf(CLEAR_TILE) * SUB + HALF;
    clear.y[a1.anvil] = rowOf(CLEAR_TILE) * SUB + HALF;
    still(clear);
    for (let i = 0; i < 200; i++) simStep(clear, [], []);
    expect(clear.hp[a1.foe], 'with the lane clear the Arbalest must actually fire').toBeLessThan(before);
  });

  it('step 5 really left a wreck, and step 6 really banked it', () => {
    expect(run.s.sides[0].salvaged).toBeGreaterThan(0);
  });
});

describe('the copy, and the ways out', () => {
  it('every step has a one-sentence instruction and a reason', () => {
    for (const st of STEPS) {
      expect(st.text.length, `${st.id} has no instruction`).toBeGreaterThan(12);
      expect(st.after.length, `${st.id} never says why`).toBeGreaterThan(12);
      expect(st.text.trim().endsWith('.'), `${st.id} is not a sentence`).toBe(true);
    }
    expect(STEPS.length).toBeGreaterThanOrEqual(4);
    expect(STEPS.length).toBeLessThanOrEqual(8);
  });

  it('a wrong move is refused rather than breaking the sequence', () => {
    const s = setup();
    const a = actors(s);
    // Step 2 wants the seam and nothing else; a move somewhere random must be refused, and the step
    // must still be completable afterwards.
    expect(allowed(1, s, { kind: Cmd.Move, unit: a.scout, arg: idx(1, 1) })).toBe(false);
    expect(allowed(1, s, { kind: Cmd.Move, unit: a.scout, arg: SEAM_TILE })).toBe(true);
    // Step 3 wants an Anvil; pressing a Harrier is refused.
    expect(allowed(2, s, { kind: Cmd.Build, unit: -1, arg: UnitType.Harrier })).toBe(false);
    expect(allowed(2, s, { kind: Cmd.Build, unit: -1, arg: UnitType.Anvil })).toBe(true);
  });

  it('skipping at step 1 lands in a playable game', () => {
    // "Skip" is index −1: nothing is restricted, and the board is a real live Standing position.
    const s = setup();
    expect(allowed(-1, s, { kind: Cmd.Move, unit: actors(s).scout, arg: idx(1, 1) })).toBe(true);
    expect(canBuild(s, 0, UnitType.Harrier)).toBe(true);
    expect(aliveCount(s, 0)).toBeGreaterThan(0);
    expect(aliveCount(s, 1)).toBeGreaterThan(0);
    expect(s.over).toBe(false);
  });

  it('past the last step nothing is restricted, so the game simply continues', () => {
    const s = setup();
    expect(allowed(STEPS.length, s, { kind: Cmd.Build, unit: -1, arg: UnitType.Harrier })).toBe(true);
  });
});
