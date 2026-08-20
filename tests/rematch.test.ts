// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// rematch.test.ts — the live-P2P round protocol.
//
// A multiplayer session is a LOOP: lobby → round → results → round. "Play again" has to start a new
// round inside the SAME room, with one host, one seed, one mode and one frozen roster — because in
// Salient every one of those is an input to `derive(seed, mode, log)`. Two peers that disagree about
// any of them are not slightly out of step; they are watching different films of the same orders.
//
// The transport half of this gate lives in net-lifecycle.test.ts and is the one that actually
// catches the leave/rejoin trap: a fake bus sits above Trystero's room cache and structurally cannot
// contain that defect, so neither file substitutes for the other.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRounds, type RoundInfo, type Rounds } from '@ben-gy/game-engine/rematch';
import { DEFAULT_MODE, modeOf } from '../src/modes';
import { derive, digest } from '../src/sim';
import { Bus } from './helpers/bus';

interface Peer {
  id: string;
  rounds: Rounds<{ mode: string }>;
  got: Array<RoundInfo<{ mode: string }>>;
}

let bus: Bus;

function seat(id: string, mode = DEFAULT_MODE): Peer {
  const net = bus.join(id);
  const peer: Peer = { id, rounds: null as unknown as Rounds<{ mode: string }>, got: [] };
  peer.rounds = createRounds<{ mode: string }>({
    net,
    playerName: id.toUpperCase(),
    minPlayers: 2,
    graceMs: 8000,
    roundOpts: () => ({ mode }),
    onRound: (info) => peer.got.push(info),
  });
  return peer;
}

function tick(ms: number): void {
  for (let t = 0; t < ms; t += 250) {
    vi.advanceTimersByTime(250);
    bus.flush();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  // A deterministic but VARYING stand-in. A constant would make every round's seed identical, which
  // silently defeats the "a rematch is a fresh battle" assertion below.
  let n = 0x2f6e2b1;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 4294967296;
  });
  bus = new Bus();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('play again starts exactly one round, and both peers agree about it', () => {
  it('one seed, one roster, one round number, one host', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    expect(a.got).toHaveLength(1);
    expect(b.got).toHaveLength(1);
    expect(a.got[0].seed, 'a different seed on each peer is a desync by construction').toBe(b.got[0].seed);
    expect(a.got[0].round).toBe(b.got[0].round);
    expect(a.got[0].players.map((p) => p.id)).toEqual(b.got[0].players.map((p) => p.id));
    expect(a.got[0].seated && b.got[0].seated).toBe(true);
    // Exactly one host, not "at least one": two peers each believing they run the session is the
    // split-room failure, and it looks identical to a healthy lobby until somebody taps Start.
    expect([a.got[0].isHost, b.got[0].isHost].filter(Boolean)).toHaveLength(1);
  });

  it('the frozen roster is what makes a seat index mean the same thing on both peers', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    // The roster ORDER is the seat assignment — main.ts seats roster[0..1] — so index equality is
    // only half the claim. This is the other half: the two peers' opening states are the same bytes,
    // which is the property the whole hostless design rests on.
    const sa = derive(a.got[0].seed, modeOf(a.got[0].opts?.mode).id, [], 0);
    const sb = derive(b.got[0].seed, modeOf(b.got[0].opts?.mode).id, [], 0);
    expect(digest(sa)).toBe(digest(sb));
  });

  it('the HOST’s mode is what the room plays — a guest’s own pick is not consulted', () => {
    const a = seat('a', 'theline');
    const b = seat('b', 'lastbatch');
    bus.flush();
    tick(5000);
    expect(bus.peers()[0]).toBe('a');

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    expect(modeOf(a.got[0].opts?.mode).id).toBe('theline');
    expect(modeOf(b.got[0].opts?.mode).id, 'the guest must play the host’s mode, not its own').toBe('theline');
  });

  it('a second round is a NEW round in the same room, with a fresh seed', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    expect(a.got).toHaveLength(2);
    expect(b.got).toHaveLength(2);
    expect(a.got[1].round).toBeGreaterThan(a.got[0].round);
    expect(a.got[1].seed).not.toBe(a.got[0].seed);
    expect(a.got[1].seed).toBe(b.got[1].seed);
  });

  it('THE SEED CANNOT DEAL ANYBODY A BETTER BOARD, because the map is authored and the sim rolls nothing', () => {
    // Worth stating outright, because it is unusual and it is a fairness guarantee. Salient's map is
    // hand-written and 180°-symmetric and the simulation makes zero random draws, so two rounds with
    // different seeds and the same orders are the same battle. The seed exists to give the bot a
    // personality in solo play and to make each rematch a distinct round on the wire — it is never
    // an input to the board. A generated map would have to prove per-seed fairness; this one cannot
    // be unfair by construction.
    expect(digest(derive(1, 'standing', [], 300))).toBe(digest(derive(999_999, 'standing', [], 300)));
  });

  it('voting twice does not start two rounds', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    a.rounds.vote();
    b.rounds.vote();
    b.rounds.vote();
    bus.flush();
    tick(5000);
    expect(a.got).toHaveLength(1);
    expect(b.got).toHaveLength(1);
  });
});

describe('a start that is not the current one is ignored', () => {
  it('a duplicate start does not re-deal the round under the players', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    const live = b.got[0];
    // The host's ack ladder re-sends a start until every peer confirms it, so a peer receiving the
    // same start twice is the NORMAL case, not a fault. Replaying it would hand b a fresh board
    // several seconds into the round while a played on.
    bus.inject('a', 'rs', { round: live.round, seed: live.seed ^ 0x5bf03635, roster: live.players, opts: { mode: 'theline' } });
    bus.flush();
    tick(1000);

    expect(b.got).toHaveLength(1);
    expect(b.got[0].seed).toBe(live.seed);
    expect(modeOf(b.got[0].opts?.mode).id).toBe(DEFAULT_MODE);
  });

  it('a stale start from an earlier round cannot drag a peer backwards', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    expect(b.got).toHaveLength(2);

    const stale = a.got[0];
    bus.inject('a', 'rs', { round: stale.round, seed: stale.seed, roster: stale.players, opts: stale.opts });
    bus.flush();
    tick(1000);

    expect(b.got, 'the round number is monotonic — a late delivery is not a rematch').toHaveLength(2);
    expect(b.rounds.state().round).toBe(a.got[1].round);
  });

  it('a start from a peer that is not the host is not a start at all', () => {
    const a = seat('a');
    const b = seat('b');
    const c = seat('c');
    bus.flush();
    tick(5000);
    expect(bus.peers()[0]).toBe('a');

    // c has no authority to start anything, and "seed 1, roster of one" is what a confused or
    // malicious peer would send. Honouring it would put b in a one-player Salient match.
    bus.inject('c', 'rs', { round: 1, seed: 1, roster: [{ id: 'c', name: 'C' }], opts: { mode: DEFAULT_MODE } });
    bus.flush();
    tick(1000);

    expect(b.got).toHaveLength(0);
    expect(a.got).toHaveLength(0);
    void c.rounds;
  });
});

describe('nobody is stranded', () => {
  it('a peer that leaves is dropped from the roster rather than deadlocking it', () => {
    const a = seat('a');
    const b = seat('b');
    const c = seat('c');
    bus.flush();
    tick(5000);

    void c.rounds;
    bus.leave('c');
    bus.flush();
    tick(1000);

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    tick(9000);

    expect(a.got).toHaveLength(1);
    expect(a.got[0].players.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('a promoted host can still run the rematch after the old host goes', () => {
    const a = seat('a');
    const b = seat('b');
    const c = seat('c');
    bus.flush();
    tick(5000);
    expect(bus.peers()[0]).toBe('a');
    void a.rounds;

    bus.leave('a');
    bus.flush();
    tick(2000);
    expect(bus.peers()[0], 'b is now the incumbent').toBe('b');

    b.rounds.vote();
    c.rounds.vote();
    bus.flush();
    tick(9000);

    expect(b.got, 'the survivors must be able to start another round').toHaveLength(1);
    expect(c.got).toHaveLength(1);
    expect(b.got[0].seed).toBe(c.got[0].seed);
    expect(b.got[0].players.map((p) => p.id)).toEqual(['b', 'c']);
    expect(b.got[0].round).toBeGreaterThan(0);
  });
});
