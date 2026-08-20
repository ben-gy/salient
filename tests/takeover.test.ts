// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// takeover.test.ts — the live-P2P gate that says the host leaving must not freeze the match.
//
// In a host-authoritative game this is the hard one: the peer holding the simulation vanishes and
// somebody has to adopt its state. Salient is hostless lockstep, so the state is a pure function of
// (seed, mode, command log) and every peer already has all of it — which makes host transfer a
// REPAINT. That is a design choice specifically to delete this class of bug, and this file is what
// proves the claim rather than asserting it in a comment.
//
// What a hostless design still owes the player is an ENDING. A peer that goes quiet must not leave
// the survivor on a live board for ever, and the walkover that handles it is deliberately NOT a
// simulation event: two peers notice a silence at different moments, so a command appended "when
// the enemy left" would land on two different ticks and desync the room by construction.

import { describe, expect, it } from 'vitest';
import { Battle } from '../src/battle';
import { Cmd } from '../src/sim';
import { RULES_REV } from '../src/sim';
import type { Wire } from '../src/wire';

const deps = () => ({ send: () => {}, onChange: () => {}, onEnd: () => {}, onEvents: () => {} });

function seat(mySeat: number, round = 1): Battle {
  return new Battle({
    modeId: 'standing',
    seed: 31337,
    round,
    names: ['A', 'B'],
    mySeat,
    bots: [null, null],
    networked: true,
    deps: deps(),
  });
}

/** Hand every message from one battle to the other, as a live room would. */
function link(a: Battle, b: Battle): void {
  a.deps.send = (m: Wire) => b.receive(m, 0);
  b.deps.send = (m: Wire) => a.receive(m, 1);
}

describe('there is nothing to take over, and that is the point', () => {
  it('both peers reach the identical state from the identical log', () => {
    const a = seat(0);
    const b = seat(1);
    link(a, b);
    a.issue([{ kind: Cmd.Move, unit: 0, arg: 100 }]);
    b.issue([{ kind: Cmd.Move, unit: 2, arg: 90 }]);
    for (let i = 0; i < 60; i++) {
      a.advance(50);
      b.advance(50);
    }
    expect(a.log).toEqual(b.log);
    expect(a.state.tick).toBe(b.state.tick);
  });

  it('a host change is a repaint that keeps the match running', () => {
    const a = seat(0);
    const b = seat(1);
    link(a, b);
    for (let i = 0; i < 40; i++) {
      a.advance(50);
      b.advance(50);
    }
    const before = b.state.tick;
    // The old host goes; the engine promotes b and calls this.
    b.onHostChanged();
    for (let i = 0; i < 40; i++) b.advance(50);
    expect(b.state.tick).toBeGreaterThan(before);
    expect(b.over).toBe(false);
  });
});

describe('a peer that stops answering ends the round rather than freezing it', () => {
  it('twelve seconds of silence is a walkover to the survivor', () => {
    const b = seat(1);
    // Nobody ever speaks to b.
    for (let i = 0; i < 400 && !b.over; i++) b.advance(50);
    expect(b.fault).toBe('walkover');
    expect(b.over).toBe(true);
    expect(b.results().find((r) => r.won)?.seat).toBe(1);
  });

  it('AND IT TELLS THE SCREEN, so the survivor gets a summary instead of a frozen board', () => {
    // The gap this test was written to close. The original asserted only that the fault was set and
    // the match was over, which was true — and the two-tab smoke test then showed the survivor
    // sitting on a live board reading "waiting for…" for ever, because nothing had called onEnd.
    // "The match ended" and "the player was told" are two different claims.
    let ended = 0;
    const b = new Battle({
      modeId: 'standing',
      seed: 31337,
      round: 1,
      names: ['A', 'B'],
      mySeat: 1,
      bots: [null, null],
      networked: true,
      deps: { send: () => {}, onChange: () => {}, onEnd: () => { ended++; }, onEvents: () => {} },
    });
    for (let i = 0; i < 400 && !b.over; i++) b.advance(50);
    expect(b.fault).toBe('walkover');
    expect(ended, 'the walkover never reached the screen').toBe(1);
  });

  it('the same is true of a Forge going down and of the clock running out', () => {
    for (const kill of ['forge', 'clock'] as const) {
      let ended = 0;
      const b = new Battle({
        modeId: 'standing',
        seed: 7,
        round: 1,
        names: ['A', 'B'],
        mySeat: 0,
        bots: [null, null],
        deps: { send: () => {}, onChange: () => {}, onEnd: () => { ended++; }, onEvents: () => {} },
      });
      if (kill === 'forge') b.state.sides[1].forgeHp = 0;
      else b.state.tick = b.mode.hardEnd - 2;
      for (let i = 0; i < 600 && !b.over; i++) b.advance(50);
      expect(`${kill}: over=${b.over} ended=${ended}`).toBe(`${kill}: over=true ended=1`);
    }
  });

  it('a peer that is merely slow is NOT dropped', () => {
    const a = seat(0);
    const b = seat(1);
    link(a, b);
    for (let i = 0; i < 200; i++) {
      a.advance(50);
      // b speaks only every two seconds, exactly like the heartbeat.
      if (i % 40 === 0) b.broadcast();
      b.advance(50);
    }
    expect(a.fault).toBeNull();
    expect(a.over).toBe(false);
  });

  it('the walkover is presentation, never a command — the log is untouched by it', () => {
    // If it were a command it would be appended at a different tick on each peer, which is a desync
    // by construction rather than a resolution.
    const b = seat(1);
    const before = b.log.length;
    for (let i = 0; i < 400 && !b.over; i++) b.advance(50);
    expect(b.fault).toBe('walkover');
    expect(b.log.length).toBe(before);
  });

  it('onPeerLeave brings the silence forward but does not decide the match on its own', () => {
    // Trystero does not reliably report an abruptly-closed tab, so the leave event is a hint and
    // the timer is the authority. It must also not end the match instantly, because a peer that
    // merely blinked would lose.
    const a = seat(0);
    a.seatLeft(1);
    expect(a.over).toBe(false);
    a.advance(50);
    expect(a.over).toBe(false);
    for (let i = 0; i < 100 && !a.over; i++) a.advance(50);
    expect(a.fault).toBe('walkover');
  });
});

describe('a stale or foreign message cannot disturb a live round', () => {
  it('a message from a different round is ignored', () => {
    const a = seat(0, 2);
    const before = a.log.length;
    a.receive({ r: 1, l: [0, 0, 0, 5], t: 0, d: 0, dt: 0, v: RULES_REV }, 1);
    expect(a.log.length).toBe(before);
  });

  it('a message from an incompatible build stops the match and says so', () => {
    const a = seat(0);
    a.receive({ r: 1, l: [], t: 0, d: 0, dt: 0, v: RULES_REV + 99 }, 1);
    expect(a.fault).toBe('build');
    expect(a.over).toBe(true);
  });

  it('a command for a tick already simulated is replayed, not appended blindly', () => {
    // The rollback path. Both peers must land on the same state, which is only possible because the
    // battle is a pure function of the log.
    const a = seat(0);
    const b = seat(1);
    link(a, b);
    for (let i = 0; i < 60; i++) {
      a.advance(50);
      b.advance(50);
    }
    // Forge a late order from b, for a tick a has already run.
    const lateTick = Math.max(0, a.state.tick - 3);
    a.receive({ r: 1, l: [lateTick, (1 << 4) | Cmd.Move, 2, 90], t: lateTick, d: 0, dt: 0, v: RULES_REV }, 1);
    expect(a.state.tick).toBeGreaterThanOrEqual(lateTick);
    // The order is in the log, and the state was re-derived to include it.
    expect(a.log).toContain(lateTick);
    expect(a.state.dest[2]).toBe(90);
  });
});

describe('every player gets a result, whatever happened', () => {
  it('the summary always has a row for both sides', () => {
    const a = seat(0);
    for (let i = 0; i < 400 && !a.over; i++) a.advance(50);
    const rows = a.results();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.seat)).toEqual([0, 1]);
    // …and it says what each side actually did, not just who won.
    for (const r of rows) {
      expect(typeof r.built).toBe('number');
      expect(typeof r.lost).toBe('number');
      expect(typeof r.salvaged).toBe('number');
      expect(typeof r.burnt).toBe('number');
    }
  });

  it('a spectator still gets the summary rather than a frozen board', () => {
    const watcher = new Battle({
      modeId: 'standing',
      seed: 1,
      round: 1,
      names: ['A', 'B'],
      mySeat: null,
      bots: [null, null],
      networked: true,
      deps: deps(),
    });
    expect(watcher.results()).toHaveLength(2);
    // …and cannot issue orders into a round it is not seated in.
    const before = watcher.log.length;
    watcher.issue([{ kind: Cmd.Move, unit: 0, arg: 5 }]);
    expect(watcher.log.length).toBe(before);
  });
});
