# Salient

**Pocket real-time strategy. Three units, one screen, no scrolling — hold the ground that pays for the next one.**

🎮 Play: https://salient.benrichardson.dev

## What it is

A real-time strategy game that fits on a phone without a camera, a minimap or a scroll bar. The
whole battlefield — twelve columns by sixteen rows — is on screen at once, which is the constraint
everything else was designed around: twelve units a side, three unit types, and a front line you can
take in at a glance.

Two thousand ore sit in the ground and nobody is making more. You stand on seams to draw income and
spend it on bodies, and **nothing heals**: hit points only ever go down, and armour spalls off
permanently every sixth hit a unit takes, so the second engagement is never a repeat of the first.
Every unit that dies leaves a **wreck**, which is at the same time half its cost — payable to
whoever physically stands on it — and an opaque body that neither side can shoot through. The
battlefield is therefore built out of your own losses, your income is your cover, and taking one
destroys the other. That trade is the game.

Solo against a bot with three difficulty tiers, or two players over a peer-to-peer link with no
server involved at all.

## How to play

Tap a unit to select it, then tap anywhere to send it there; tap an enemy to attack it. Press and
hold a unit to select the whole group around it, double-tap to select every unit of that type, or
drag a box. On a desktop, 1/2/3 build, A selects everything, H holds, P pauses.

- **Harrier** (30) — fast and cheap, and the only thing that strips armour quickly. One will never
  kill an Anvil; three will.
- **Arbalest** (60) — punishes open ground at four and a half tiles. Blind in scrub, and silent for
  a moment after it moves.
- **Anvil** (70) — a wall. It holds a gate and it blocks line of fire, *including your own*.

Break the enemy Forge, leave them with nothing alive and nothing to build with, or hold the most
tonnage when the clock runs out. Rust starts at 4:30 and doubles every thirty seconds, so a passive
match cannot outlast the clock.

Three modes with real spread: **Standing** is the full game; **Last Batch** gives you six presses
for the whole match and all the ore you want, so the constraint stops being money and becomes
decisions; **The Line** makes the Forges invulnerable and puts one Foundry in the middle, first to
bank six hundred.

## Multiplayer

Live peer-to-peer, two players, no server. Join by scanning the QR, opening the link, or typing the
four-character room code.

It is **deterministic lockstep and hostless**: the battle is a pure function of the seed, the mode
and the command log, so nothing about a unit's position, hit points or death is ever transmitted —
only the orders, three bytes of channel name and a few hundred integers over a whole match. Two
consequences fall out of that. Host transfer is a *repaint*, because every peer already holds all
the state there is. And every message carries the entire log rather than the latest command, so a
dropped datagram is not an event: the next message reconstructs the world, and the classic lockstep
hang cannot happen because there is no delta to lose.

A public signalling relay introduces the two browsers to each other; after that the traffic goes
directly between you. If one player stops answering for twelve seconds the round goes to the
survivor rather than freezing, and "Play again" starts a fresh round inside the same room.

## Tech

- Vite 6 + vanilla TypeScript
- Canvas 2D rendering
- Shared engine: P2P netcode, multi-round sessions, lobby with join-QR, procedural audio, storage
- Vitest: 311 tests, including a mirror-invariant seat-fairness proof, a zero-tolerance mechanism
  audit and a balance simulation
- GitHub Pages hosting

Every quantity in the simulation is an **integer** — positions are in 1/255ths of a tile, ranges are
compared squared, income is milli-ore per tick — because IEEE-754 pins `+ − × ÷` to the bit and says
nothing at all about the transcendentals. There is no `Math.sin`, no `Math.random` and no clock
anywhere two peers both run, and a test fails the build if one appears.

No cookies, no fingerprinting, no third-party fonts. Anonymous, cookie-less page-view counts via
Cloudflare Web Analytics.

## What the tests are actually for

Two are worth singling out, because they each found something a screenshot and a play-through could
not.

**`tests/mirror.test.ts` is the seat-fairness gate, and it is exact.** The map is 180°-rotationally
symmetric and the simulation makes zero random draws, so two identical bots must stay *perfect point
reflections of each other* for a whole match. Any divergence at all is a bug, and the first tick it
appears on names it. The usual approach — a few hundred games and a win-rate band — carries a ±7pp
error and can only catch a gross bias. This probe found **seven** separate ones: a spawn tie-break
on the raw tile index, an A\* tie-break on the same, a bot that staggered its thinking by entity id,
damage applied inside the unit loop (so the lower id won every mutual kill), movement applied inside
the unit loop, separation pushing in place, and a sub-unit scale of 256 — which is only symmetric
under the board's reflection when the width is ≡ −1 mod the scale, so a unit standing exactly on a
tile boundary was read one tile north on one side and not on the other, and captured a seam a tick
early. The scale is 255 for that reason alone.

**`tests/mechanism.test.ts` audits what the guns did, not how the match went.** A difficulty or
fairness metric measures outcomes, and a broken mechanic just shifts the outcome — so the curve can
never tell you the mechanic works. It counts rule violations over the event stream at zero
tolerance, re-deriving line of fire with a different algorithm and re-writing target priority from
the design rather than calling the game's own function.

## Local dev

```bash
npm install
npm run dev
npm test
npm run build
npm run preview
```

## License

[GNU Affero General Public License v3.0 or later](./LICENSE), with an attribution
requirement added under section 7(b) — see [ADDITIONAL-TERMS.md](./ADDITIONAL-TERMS.md).

A separate commercial licence without the AGPL's source-disclosure obligations is
available on request: <hi@ben.gy>.

Third-party components keep their own licences — see [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
