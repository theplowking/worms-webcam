# Wrigglers

Prototype of a webcam-controlled artillery game for remote teams. Your head, arms and hands drive your grub's head, arms and hands: close a hand to grab, swing and open it to throw.

Current state: offline practice island plus **basic online multiplayer** (2 to 4 players, turn based, server-run physics). Not deployed yet: the server runs on your own machine.

## Run

```bash
npm install
npm run dev:server   # game server on port 2567
npm run dev          # client on port 5173 (second terminal)
```

Open http://localhost:5173 in a desktop browser.

- **Create a room**, then "Copy invite link" and open the link in another window or on another machine on the same network (use your machine's address in place of `localhost`; the client looks for the server on the same host, port 2567, or at `VITE_SERVER_URL`). Webcam access on a non-localhost `http://` address needs Chrome's "insecure origins treated as secure" flag.
- **Practice alone** needs no server. `?practice` or `?seed=42` goes straight there.

Turn rules: 30 seconds a turn and one attack. After a throw you get a few seconds to retreat. Off turn you can still wave, shuffle about 1.5 m and swat things away, but not pull out a weapon. Last grub standing wins.

- Arrow keys walk, Up or Space jumps, `1`/`2` pick grenade or bat, `R` makes a new island.
- "Turn on webcam control" starts pose tracking, and it starts by itself on later visits. Hold a fist for half a second to grab, open your hand to throw.
- For development without a camera, add `?mouse=1`: the mouse moves the nearest arm and the button closes the hand.

## Layout

- `packages/sim`: the whole game simulation (terrain, grubs, arms, weapons, damage) and the turn rules, on Rapier 2D. No rendering or DOM, so the same code runs in the browser for practice and on the server for online games. A player's input is just four arm angles, two grip flags and keys.
- `apps/server`: Colyseus room per game. Runs the simulation at 60 Hz, sends snapshots at 30 Hz.
- `apps/client`: Phaser rendering, MediaPipe pose and hand tracking, menu and lobby, tutorial and sound. Online, it draws the server's snapshots 100 ms in the past and draws your own arms straight from your pose.

## Checks

```bash
npm run test:sim    # headless simulation test under Node, including determinism
npm run typecheck
npx tsx apps/server/test/twoPlayers.ts   # two scripted players against the running server
```
