import { Client, type Room } from '@colyseus/sdk';
import RAPIER from '@dimforge/rapier2d-deterministic-compat';
import Phaser from 'phaser';
import { OnlineScene, type InitMessage } from './online.ts';
import { SandboxScene } from './scene.ts';
import { hud } from './shared.ts';

const params = new URLSearchParams(location.search);
// A built client is served by the game server itself, so it talks to its own address.
// In development the client is on Vite's port and the server on 2567.
const WS = location.protocol === 'https:' ? 'wss' : 'ws';
const SERVER_URL =
  (import.meta.env.VITE_SERVER_URL as string | undefined) ?? (import.meta.env.PROD ? `${WS}://${location.host}` : `${WS}://${location.hostname}:2567`);

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  transparent: true,
  banner: false,
  scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
  scene: [],
});
// Handy for poking at the game from the console and for automated checks.
(window as unknown as { game: Phaser.Game }).game = game;

async function practice() {
  hud.setMenuBusy(true);
  await RAPIER.init();
  const seed = params.get('seed');
  game.scene.add('sandbox', SandboxScene, true, { rapier: RAPIER, seed: seed ? Number(seed) : Math.floor(Math.random() * 1e9) });
}

async function online(name: string, roomId: string | null) {
  hud.setMenuBusy(true);
  try {
    const client = new Client(SERVER_URL);
    const room: Room = roomId ? await client.joinById(roomId, { name }) : await client.create('game', { name });
    // The server's first message describes the island; the game starts once it arrives.
    const init = await new Promise<InitMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The server did not answer.')), 8000);
      const off = room.onMessage('init', (m: InitMessage) => {
        clearTimeout(timer);
        off();
        resolve(m);
      });
    });
    // Put the room in the address bar so the link can be shared (keep developer options).
    const next = new URLSearchParams(location.search);
    next.set('room', init.roomId);
    history.replaceState(null, '', `${location.pathname}?${next}`);
    room.onLeave(() => {
      hud.setMode('menu');
      hud.setMenuBusy(false, 'Disconnected from the game.');
      game.scene.remove('online');
    });
    game.scene.add('online', OnlineScene, true, { room, init });
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    hud.setMenuBusy(false, roomId ? `Could not join that room (${msg}). It may have ended.` : `Could not reach the game server (${msg}).`);
  }
}

const roomParam = params.get('room');
hud.initMenu(roomParam, {
  create: (name) => void online(name, null),
  join: (name) => void online(name, roomParam),
  practice: () => void practice(),
});

// ?seed=... or ?practice=1 skips the menu straight to the practice island.
if (params.has('seed') || params.has('practice')) void practice();
else hud.setMode('menu');
