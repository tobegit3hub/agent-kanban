import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import './db.js';
import { registerRoutes } from './api.js';
import * as ws from './ws.js';
import './dispatcher.js'; // wires dispatcher into ws

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || '127.0.0.1';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' } });

registerRoutes(app);

const distDir = resolve(here, '..', 'web', 'dist');
if (existsSync(distDir)) {
  await app.register(fastifyStatic, { root: distDir, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
      reply.code(404).send({ error: 'not found' });
      return;
    }
    reply.sendFile('index.html');
  });
} else {
  app.get('/', async () => ({
    message: 'agent-kanban server is running. Build the frontend with `npm run build` to enable the UI.',
  }));
}

await app.ready();
ws.attach(app);

app.listen({ port, host }).then(() => {
  app.log.info(`agent-kanban listening on http://${host}:${port}`);
  app.log.info(`agent ws: ws://${host}:${port}/ws/agent`);
  app.log.info(`browser ws: ws://${host}:${port}/ws/web`);
});
