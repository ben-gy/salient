# Game Plan: Salient

## Overview
- **Name:** Salient
- **Repo name:** salient
- **Tagline:** Pocket real-time strategy. Three units, one screen, no scrolling — hold the ground that pays for the next one.
- **Genre (directory category):** strategy

## Core Loop
Two thousand ore sit in the ground and nobody is making more. You stand on seams to draw income,
spend it on three kinds of body, and push at a front line that runs across the middle of a
twelve-by-sixteen board — all of it on screen at once, no camera, no scrolling.

Nothing heals. Hit points only ever go down and armour spalls off permanently every sixth hit, so
the second engagement is never the first one again. Every unit that dies leaves a **wreck**, which
is simultaneously half its cost — payable to whoever physically stands on it — and an opaque body
neither side can shoot through. So the battlefield is built out of your own losses, your income IS
your cover, and taking one destroys the other.

Win by breaking the enemy Forge, by leaving them with nothing alive and nothing to build with, or by
holding the most tonnage when the clock runs out at six minutes. Rust begins at 4:30 and doubles
every thirty seconds, so a passive match cannot outlast the clock.

## Controls
- **Primary input:** touch. Considered and rejected: a gyroscope tilt (an RTS needs precise
  destinations, not an analog axis) and microphone level (no natural mapping to "send these three
  units there"). This is a game of *placement*, and a finger on a tile is the right instrument. The
  input question the factory asks every run was answered "touch, on purpose".
- **Desktop:** 1/2/3 build, A select all, H hold, P/Escape pause. Mouse uses the identical
  pointer path as touch.
- **Mobile:** **tap** a unit to select it and tap anywhere to send it (any board tap that is not an
  enemy is a move — "tap EMPTY ground" stops working exactly when the board fills up). **Press and
  hold 350ms** widens the selection to the connected group. **Double-tap** selects every unit of
  that type. **Drag ≥18px** is a lasso. No D-pad and no joystick: nothing here is a steered avatar.
- **Hit testing is tile-resolution**, not a 44px disc — at 30px tiles a 44px radius covers nine
  tiles, so a tap at the contact line would be a lottery between three of your own units.

## Multiplayer
- **Mode:** live P2P, two players.
- **Shape:** versus. Chosen over co-op because the whole design is an *economy of attrition between
  two purses* — a wreck is money to whoever stands on it, which only means anything if somebody else
  wants it. A co-op version would have to invent a third party to take the ore, and the tension
  ("can I afford this fight?") comes from the other player being able to bank what you lose.
- **Topology:** deterministic **lockstep**, and hostless. The battle is a pure function of
  `(seed, mode, command log)`; nothing about a position, a hit point or a death is ever transmitted.
  Commands are scheduled for `tick + 6` (300ms). **Every message carries the whole log**, so a
  dropped datagram is not an event at all, and a late command triggers a re-derive rather than a
  divergence. One channel, `ord`, three bytes.
- **Host transfer:** a REPAINT. Every peer already holds all the state, so there is nothing to take
  over — which is the reason this shape was chosen. `onHostChange` re-broadcasts and repaints.
- **A peer that goes silent:** twelve seconds of nothing is a **walkover** to the survivor, declared
  locally and deliberately NOT as a simulation command (two peers notice a silence at different
  moments, so a command appended "when the enemy left" would land on two different ticks).
- **Room entry:** all three ways in — scan the QR, open the link, type the code.
- **End of round → rematch:** `@ben-gy/game-engine/rematch`. "Play again" is a vote plus a new round
  number inside the SAME room; the Net is never left. A waiting player sees "n/2 ready" and a
  countdown; one player declining does not deadlock the other; a running match tally persists.

## Juice Plan
Hit-flash tracers on every shot, screen shake on a death, procedural audio pitched by what happened
(a shot by unit type, a death by the size of the body), haptic tick on losing a unit, capture arcs
filling on a seam, a rust vignette that thickens at each doubling, and a split tonnage bar across
the top that moves the instant anything is worth more or less.

## Style Direction
**Vibe:** cold industrial minimal. **Palette:** cyan/amber on near-black slate — a blue–orange axis,
never red/green, so it survives both common dichromacies. **Theme:** dark. **Reference feel:** the
legibility of a good wargame counter, not a fantasy RTS.

## Technical Architecture
- **Stack:** Vanilla TypeScript + Vite.
- **Render:** Canvas 2D.
- **Engine modules used:** net, rematch, turn, lobby, identity, rng, sound, storage, mobile.
- **Persistence:** localStorage for the mode, the difficulty, mute, the best tonnage, and whether
  the tutorial has been seen.

## Non-Goals
No fog of war, no upgrade tree, no third player, no unit veterancy, no public rooms.

## Tutorial
Six steps on the real board, driving the shipped state machine with a restricted legal-move set.
1. Tap one of your Harriers. → *that is the whole control scheme.*
2. Tap the ringed seam. → *two seconds and it is yours, and it keeps paying after you leave.*
3. Tap ANVIL. → *the ore is gone; there is no cancel and no refund.*
4. Your Arbalest has a target and cannot fire — move the Anvil aside. → *only big bodies block, and
   your own screen can silence your own artillery.*
5. Send a Harrier at the amber unit and finish it. → *it left a wreck: money, and a wall.*
6. Walk onto the wreck and take the ore. → **the moment the game becomes interesting:** the wreck
   vanishes and the line it was blocking opens. *The money and the cover are the same object.*

Runs on first visit before the menu, skippable in one tap, replayable from "How to play".

## Frame budget
20 Hz fixed timestep. Measured headless at the worst-case entity count and asserted in
`tests/balance.test.ts`; the device number is in the build log.

## How To Play (player-facing copy)
Tap a unit, tap where it goes. Stand on seams for ore, spend it on Harriers, Arbalests and Anvils.
Nothing heals and armour never comes back — and every death leaves a wreck worth half the unit to
whoever stands on it, which also blocks line of fire until the ore runs out. Collecting your income
demolishes your cover.
