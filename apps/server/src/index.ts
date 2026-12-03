import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import RAPIER from '@dimforge/rapier2d-deterministic-compat';
import express from 'express';
import { GameRoom } from './room.ts';

await RAPIER.init();

const port = Number(process.env.PORT ?? 2567);
// When the client has been built, serve it from here too, so a deployed game is one address.
const clientDir = process.env.CLIENT_DIR ?? fileURLToPath(new URL('../../client/dist', import.meta.url));
const serveClient = existsSync(clientDir);

const server = new Server({
  transport: new WebSocketTransport(),
  greet: false,
  express: (app) => {
    app.get('/healthz', (_req, res) => {
      res.json({ ok: true });
    });
    if (serveClient) app.use(express.static(clientDir, { maxAge: '1h' }));
  },
});
server.define('game', GameRoom);
await server.listen(port);
console.log(`Wrigglers server listening on :${port}${serveClient ? `, serving the client from ${clientDir}` : ''}`);
