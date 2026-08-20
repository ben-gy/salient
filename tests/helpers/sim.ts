// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// See ADDITIONAL-TERMS.md for the section 7(b) attribution requirement.
//
// The headless harness: run a whole match bot-versus-bot and keep everything the audits need.
//
// TWO THINGS HERE ARE LOAD-BEARING AND EASY TO GET WRONG.
//
// 1. THE EVENT STREAM IS KEPT, NOT DRAINED. A sibling game in this fleet cleared `events` every
//    frame inside its sim loop, which destroyed the only record of what its guns had actually done —
//    and its balance suite then measured a defence that could not shoot half the horde as "wave
//    seven is hard". A difficulty or fairness metric measures OUTCOMES, and a broken mechanic just
//    shifts the outcome, so the curve can never tell you the mechanic works. Only the stream can.
//
// 2. THE AUDIT RE-DERIVES; IT DOES NOT IMPORT THE GAME'S ANSWER. `couldHaveFired` below computes
//    line of fire with a completely different algorithm from the one sim.ts uses — a floating-point
//    parametric supercover walk rather than integer Bresenham — and re-computes target priority from
//    the spec rather than calling scoreTarget(). An audit that checks the game against its own
//    arithmetic is a tautology that passes on a completely broken game.

import { botStep, createMind, tierOf, type BotMind, type Tier } from '../../src/bot';
import { canonical, pack, type Command } from '../../src/commands';
import { COLS, ROWS, SUB, TILES, chebyshev, colOf, idx, rowOf } from '../../src/map';
import { modeOf } from '../../src/modes';
import {
  aliveCount,
  createState,
  digest,
  ledger,
  opacity,
  step,
  tileOf,
  tonnage,
  type SimEvent,
  type State,
} from '../../src/sim';
import { UNITS, UnitType } from '../../src/units';

export interface MatchResult {
  seed: number;
  modeId: string;
  winner: number;
  ending: string;
  ticks: number;
  tonnage: [number, number];
  /** Tonnage lead of seat 0 sampled every 10 s, for the snowball curve. */
  leadCurve: number[];
  events: SimEvent[];
  log: number[];
  built: [number, number];
  lost: [number, number];
  mined: [number, number];
  salvaged: [number, number];
  spent: [number, number];
  rusted: number;
  /** Ore that came back out of wrecks as a share of ore spent — the design's core claim. */
  salvageShare: number;
  /** Shots that a wreck or an Anvil stopped from happening at all. */
  blockedByWreck: number;
  blockedByAnvil: number;
  /** Zero-tolerance audits, computed live against a re-derived rule set. */
  misTargeted: number;
  silentGuns: number;
  /** Shots taken at something out of range, or with a body squarely in the way. */
  illegalShots: number;
  ledgerBreaks: number;
  typeSpend: [number, number, number];
  opening: string;
  finalDigest: number;
}

export interface MatchOpts {
  seed: number;
  modeId: string;
  tiers: [Tier | string, Tier | string];
  /** Disable a mechanic for one seat — the negative controls. */
  ablate?: { seat: number; what: 'salvage' | 'discipline' | 'spall' | 'orders' };
  /** Skip the per-tick audits when only the outcome is wanted (the big fairness sweeps). */
  audit?: boolean;
  /**
   * Swap which seat gets which personality seed.
   *
   * The simulation is exactly seat-symmetric, so the ONLY thing that can differ between the seats is
   * the bot's seeded personality — which means a raw sweep measures "is personality A better than
   * personality B", not "is seat 0 better than seat 1". Running every seed both ways and pooling
   * makes personality cancel and leaves the seat effect on its own. Without this, standing measured
   * a −140 ore seat lean that was entirely an artifact of which side drew which noise.
   */
  swap?: boolean;
  handicap?: [number, number];
}

// ── an INDEPENDENT line of fire, for the audit only ─────────────────────────────
/**
 * Supercover walk in floating point. Deliberately a different algorithm, and deliberately not
 * exactly equal to Bresenham on every input — so the audit compares the two only where they must
 * agree (a line with nothing in it, and a line with something squarely in it), and reports the
 * genuinely ambiguous grazes separately rather than pretending they are violations.
 */
export function sightAudit(op: Uint8Array, from: number, to: number): 'clear' | 'blocked' | 'graze' {
  if (surelyClear(op, from, to)) return 'clear';
  if (surelyBlocked(op, from, to)) return 'blocked';
  return 'graze';
}

/**
 * NO OPAQUE TILE ANYWHERE IN THE RECTANGLE BETWEEN THEM.
 *
 * Deliberately conservative, and deliberately not a rasteriser. Which tiles a line "passes through"
 * is a choice — 8-connected Bresenham cuts a corner that a supercover walk clips, and both are
 * defensible — so an audit built on one of them is really auditing a policy rather than the world.
 * An EMPTY CORRIDOR is not a policy: every rasterisation agrees a line through it is clear, so a
 * unit that declines to shoot down one is unambiguously wrong. That is what makes the zero bound in
 * mechanism.test.ts mean something instead of measuring the distance between two rasterisers.
 */
export function surelyClear(op: Uint8Array, from: number, to: number): boolean {
  const c0 = Math.min(colOf(from), colOf(to));
  const c1 = Math.max(colOf(from), colOf(to));
  const r0 = Math.min(rowOf(from), rowOf(to));
  const r1 = Math.max(rowOf(from), rowOf(to));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const t = idx(c, r);
      if (t === from || t === to) continue;
      if (op[t] === 1) return false;
    }
  }
  return true;
}

/**
 * An opaque tile's CENTRE sits within a third of a tile of the straight segment — squarely in the
 * way, by any reading. The other unambiguous half of the pair.
 */
export function surelyBlocked(op: Uint8Array, from: number, to: number): boolean {
  const x0 = colOf(from) + 0.5;
  const y0 = rowOf(from) + 0.5;
  const dx = colOf(to) - colOf(from);
  const dy = rowOf(to) - rowOf(from);
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return false;
  for (let t = 0; t < TILES; t++) {
    if (t === from || t === to || op[t] !== 1) continue;
    const px = colOf(t) + 0.5 - x0;
    const py = rowOf(t) + 0.5 - y0;
    const proj = (px * dx + py * dy) / len2;
    if (proj <= 0.05 || proj >= 0.95) continue;
    const ox = px - dx * proj;
    const oy = py - dy * proj;
    if (ox * ox + oy * oy <= 0.2 * 0.2) return true;
  }
  return false;
}

const dist2 = (s: State, a: number, b: number): number => {
  const dx = s.x[a] - s.x[b];
  const dy = s.y[a] - s.y[b];
  return dx * dx + dy * dy;
};

/**
 * Target priority, re-derived from the DESIGN rather than imported from the game.
 *
 * The rule is: 1000, less twenty per tile of Chebyshev distance, less ten times the fraction of hit
 * points the target still has, plus a hundred and twenty for an Arbalest and sixty for anything
 * already stripped of armour — truncated to an integer ONCE, at the end. Truncating the hit-point
 * term separately looks equivalent and is not: it moves the total by one, which is enough to flip a
 * near-tie and made this audit report one or two phantom violations a match.
 */
function auditScore(s: State, e: number, t: number): number {
  const d = Math.max(Math.abs(colOf(tileOf(s, e)) - colOf(tileOf(s, t))), Math.abs(rowOf(tileOf(s, e)) - rowOf(tileOf(s, t))));
  let v = 1000 - d * 20;
  v -= (s.hp[t] * 10) / UNITS[s.type[t]].hp;
  if (s.type[t] === UnitType.Arbalest) v += 120;
  if (s.armour[t] === 0) v += 60;
  return Math.trunc(v);
}

/** Every enemy this unit could legally shoot right now, best first by the re-derived score. */
function shootable(s: State, op: Uint8Array, e: number): number[] {
  const spec = UNITS[s.type[e]];
  const from = tileOf(s, e);
  const out: number[] = [];
  for (let t = 0; t < s.nextId; t++) {
    if (!s.alive[t] || s.seat[t] === s.seat[e]) continue;
    if (dist2(s, e, t) > spec.range2) continue;
    // Only an UNAMBIGUOUSLY clear line counts as a shot that was available. A graze is a
    // rasterisation coin-flip, and a zero-tolerance metric must not be built on one.
    if (sightAudit(op, from, tileOf(s, t)) !== 'clear') continue;
    out.push(t);
  }
  out.sort((a, b) => auditScore(s, e, b) - auditScore(s, e, a) || a - b);
  return out;
}

export function runMatch(o: MatchOpts): MatchResult {
  const mode = modeOf(o.modeId);
  const tiers: [Tier, Tier] = [
    typeof o.tiers[0] === 'string' ? tierOf(o.tiers[0]) : o.tiers[0],
    typeof o.tiers[1] === 'string' ? tierOf(o.tiers[1]) : o.tiers[1],
  ];
  const handicap: [number, number] = o.handicap ?? [tiers[0].income, tiers[1].income];
  const s = createState(o.seed, mode.id, handicap);
  // The personality seed is derived from the match seed and the seat, so a sweep is reproducible.
  const pa = o.swap ? o.seed ^ 0x5bf03635 : o.seed;
  const pb = o.swap ? o.seed : o.seed ^ 0x5bf03635;
  const minds: BotMind[] = [createMind(0, tiers[0], pa), createMind(1, tiers[1], pb)];
  const log: number[] = [];
  const events: SimEvent[] = [];
  const leadCurve: number[] = [];

  let misTargeted = 0;
  let silentGuns = 0;
  let illegalShots = 0;
  const prevFoe = new Int32Array(128).fill(-1);
  let ledgerBreaks = 0;
  let blockedByWreck = 0;
  let blockedByAnvil = 0;
  const typeSpend: [number, number, number] = [0, 0, 0];
  const openingBuilds: string[] = [];

  // The ablations. Each one disables ONE mechanic for ONE seat, and the balance suite asserts the
  // crippled seat LOSES — a control arm that performs the same proves the mechanic is decoration.
  const ablate = o.ablate;
  if (ablate?.what === 'discipline') {
    minds[ablate.seat].tier = { ...tiers[ablate.seat], discipline: false, wary: false };
  }

  while (!s.over && s.tick < mode.hardEnd + 20) {
    const before = s.tick;
    const out: Command[] = [];
    for (let seat = 0; seat < 2; seat++) {
      // 'orders' is the control that asks whether the game responds to being PLAYED at all: this
      // seat still has an economy, a Forge and units that defend themselves, but nobody tells them
      // anything. If a competent bot cannot beat it, the orders are decoration.
      if (ablate?.what === 'orders' && ablate.seat === seat) continue;
      botStep(s, minds[seat], out);
    }
    for (const c of out) log.push(...pack(c));
    // 'salvage' takes the wreck economy away from one seat entirely — the design's central claim,
    // and therefore the ablation that matters most. Implemented by handing back anything that seat
    // scavenged, so it keeps paying the cost of walking onto corpses and gets none of the benefit.
    if (ablate?.what === 'salvage') {
      const side = s.sides[ablate.seat];
      if (side.salvaged > 0) {
        side.reserve = Math.max(0, side.reserve - side.salvaged);
        side.salvaged = 0;
      }
    }

    // Snapshot everything the audit needs BEFORE the tick, because a shot's legality is a fact
    // about the world the shooter was standing in, not the one that exists afterwards.
    // EVERYTHING THE AUDIT COMPARES AGAINST IS SNAPSHOTTED HERE, before the tick runs. A shot's
    // legality is a fact about the world the shooter was standing in; checking it against the world
    // that exists a tick later reported five to eight "illegal" shots a match, every one of which
    // was a unit that had simply moved out of range in the same fiftieth of a second it fired.
    let pre: Array<{
      e: number;
      ready: boolean;
      best: number[];
      hadFoe: number;
      range2: number;
      tile: number;
      scores: Map<number, number>;
      pos: Map<number, [number, number]>;
    }> | null = null;
    let preOp: Uint8Array | null = null;
    if (o.audit !== false) {
      const op = opacity(s);
      preOp = new Uint8Array(op);
      pre = [];
      for (let e = 0; e < s.nextId; e++) {
        if (!s.alive[e]) continue;
        pre.push({
          e,
          ready: s.cool[e] <= 1 && s.setup[e] <= 1,
          best: shootable(s, op, e),
          // A unit re-picks its target on a cadence rather than every tick, which is deliberate:
          // twenty-four units re-evaluating twenty-four candidates twenty times a second is most of
          // the frame budget, and a gun that swaps target every 50ms never finishes anything. So a
          // priority violation is only meaningful on a tick where the unit ACTUALLY chose.
          hadFoe: prevFoe[e],
          range2: UNITS[s.type[e]].range2,
          tile: tileOf(s, e),
          scores: new Map(
            Array.from({ length: s.nextId }, (_, f) => f)
              .filter((f) => s.alive[f] && s.seat[f] !== s.seat[e])
              .map((f) => [f, auditScore(s, e, f)] as [number, number]),
          ),
          pos: new Map(
            Array.from({ length: s.nextId }, (_, f) => f)
              .filter((f) => s.alive[f])
              .map((f) => [f, [s.x[f], s.y[f]] as [number, number]]),
          ),
        });
      }
    }

    const mark = events.length;
    step(s, log, events);

    if (pre) {
      const fired = new Map<number, number>();
      for (let i = mark; i < events.length; i++) {
        const ev = events[i];
        if (ev.kind === 'shot') fired.set(ev.unit, ev.at);
      }
      for (const p of pre) {
        const shot = fired.get(p.e);
        if (shot !== undefined) {
          // A HARD RULE, with no cadence excuse: you may not shoot something you cannot reach or
          // cannot see. This is the invariant a targeting bug of the dangerous kind actually breaks.
          const me = p.pos.get(p.e);
          const it = p.pos.get(shot);
          if (me && it && preOp) {
            const dx = me[0] - it[0];
            const dy = me[1] - it[1];
            const shotTile = idx(
              Math.min(COLS - 1, Math.max(0, Math.floor(it[0] / SUB))),
              Math.min(ROWS - 1, Math.max(0, Math.floor(it[1] / SUB))),
            );
            if (dx * dx + dy * dy > p.range2) illegalShots++;
            else if (surelyBlocked(preOp, p.tile, shotTile)) illegalShots++;
          }
        }
        if (shot === undefined) {
          // A GUN THAT COULD HAVE FIRED AND DID NOT. This is the metric that matters: a broken
          // targeting rule makes runs end sooner, which is indistinguishable from intended
          // difficulty, so only a per-action rule violation can carry a zero-tolerance bound. The
          // RUN stance is the one legitimate reason to hold fire.
          if (p.ready && p.best.length > 0 && s.stance[p.e] !== 2 && s.alive[p.e]) silentGuns++;
        } else if (p.best.length > 0 && shot !== p.best[0] && p.hadFoe !== shot) {
          const sc = p.scores;
          // A SHOT PAST A HIGHER-PRIORITY TARGET. Counting rule violations rather than timing an
          // average is the whole lesson from the sibling game that shipped this bug: the obvious
          // duration metric moved 0.17s to 0.38s between broken and fixed code, and would have
          // shipped it again.
          if ((sc.get(shot) ?? 0) < (sc.get(p.best[0]) ?? 0)) misTargeted++;
        }
      }
    }

    for (let e = 0; e < s.nextId && e < prevFoe.length; e++) prevFoe[e] = s.foe[e];

    // The ore ledger, every tick, at zero tolerance. Ore enters the world only when a body dies and
    // leaves only through rust; everything else is a transfer.
    const l = ledger(s);
    if (l.held !== l.expected) ledgerBreaks++;

    if (before % 200 === 0) leadCurve.push(tonnage(s, 0) - tonnage(s, 1));

    // COVER PRESSURE IS SAMPLED THROUGHOUT, NOT AT THE FINAL TICK. Measuring it once at the end
    // reads zero on every match — by then one army is dead and nobody is in range of anybody — and
    // "the cover system never fires" would have been the conclusion. It is the design's central
    // claim, so it gets measured while the fighting is happening.
    if (before % 20 === 0) {
      const op = opacity(s);
      for (let e = 0; e < s.nextId; e++) {
        if (!s.alive[e]) continue;
        for (let t = 0; t < s.nextId; t++) {
          if (!s.alive[t] || s.seat[t] === s.seat[e]) continue;
          if (dist2(s, e, t) > UNITS[s.type[e]].range2) continue;
          if (sightAudit(op, tileOf(s, e), tileOf(s, t)) !== 'blocked') continue;
          const by = blockedBy(s, tileOf(s, e), tileOf(s, t));
          if (by === 'wreck') blockedByWreck++;
          else if (by === 'anvil') blockedByAnvil++;
        }
      }
    }
    if (s.tick > mode.hardEnd + 10) break;
  }

  for (const ev of events) {
    if (ev.kind === 'build' && openingBuilds.length < 4) openingBuilds.push(UNITS[ev.amount].id[0] + ev.seat);
  }
  for (let e = 0; e < s.nextId; e++) typeSpend[s.type[e]] += UNITS[s.type[e]].cost;

  const spent: [number, number] = [s.sides[0].spent, s.sides[1].spent];
  const salvaged: [number, number] = [s.sides[0].salvaged, s.sides[1].salvaged];
  const totalSpent = spent[0] + spent[1];

  return {
    seed: o.seed,
    modeId: mode.id,
    winner: s.winner,
    ending: s.ending,
    ticks: s.tick,
    tonnage: [tonnage(s, 0), tonnage(s, 1)],
    leadCurve,
    events,
    log: canonical(log),
    built: [s.sides[0].built, s.sides[1].built],
    lost: [s.sides[0].lost, s.sides[1].lost],
    mined: [s.sides[0].mined, s.sides[1].mined],
    salvaged,
    spent,
    rusted: s.rusted,
    salvageShare: totalSpent > 0 ? ((salvaged[0] + salvaged[1]) * 100) / totalSpent : 0,
    blockedByWreck,
    blockedByAnvil,
    misTargeted,
    silentGuns,
    illegalShots,
    ledgerBreaks,
    typeSpend,
    opening: openingBuilds.join(''),
    finalDigest: digest(s),
  };
}

/** What actually stopped the line, for the cover-pressure metric. */
function blockedBy(s: State, from: number, to: number): 'terrain' | 'wreck' | 'anvil' {
  const wreckTiles = new Set(s.wrecks.map((w) => w.tile));
  const anvilTiles = new Set<number>();
  for (let e = 0; e < s.nextId; e++) if (s.alive[e] && UNITS[s.type[e]].blocks) anvilTiles.add(tileOf(s, e));
  const x0 = colOf(from) + 0.5;
  const y0 = rowOf(from) + 0.5;
  const x1 = colOf(to) + 0.5;
  const y1 = rowOf(to) + 0.5;
  let sawWreck = false;
  let sawAnvil = false;
  for (let i = 1; i < 160; i++) {
    const t = i / 160;
    const x = Math.floor(x0 + (x1 - x0) * t);
    const y = Math.floor(y0 + (y1 - y0) * t);
    if (x < 0 || x >= COLS || y < 0 || y >= ROWS) continue;
    const tile = idx(x, y);
    if (tile === from || tile === to) continue;
    if (s.map.opaque[tile]) return 'terrain';
    if (wreckTiles.has(tile)) sawWreck = true;
    if (anvilTiles.has(tile)) sawAnvil = true;
  }
  return sawWreck ? 'wreck' : sawAnvil ? 'anvil' : 'terrain';
}

export const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export const stderr = (xs: readonly number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1);
  return Math.sqrt(v / xs.length);
};

export { aliveCount, chebyshev, COLS, ROWS, SUB, idx, tileOf };
