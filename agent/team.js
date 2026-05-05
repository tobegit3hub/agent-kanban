// Spawn a full team of 5 specialised agents bound to a single project + user_id:
//   pm        → split_original, split_user
//   architect → design
//   dev (xN)  → implement       (default 2 parallel devs)
//   reviewer  → review
//   tester    → test
//
// Usage:
//   node agent/team.js                                              # project=default, user_id=default, devs=2
//   node agent/team.js --project=alpha --user_id=alice --devs=3
//   node agent/team.js --project=alpha --user_id=* --url=ws://127.0.0.1:4000/ws/agent
//
// Stops cleanly on Ctrl-C: each child agent gets SIGINT and disconnects.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = resolve(here, 'client.js');

const args = parseArgs(process.argv.slice(2));
const project = args.project || process.env.PROJECT || 'default';
const userId = args.user_id || process.env.USER_ID || 'default';
const devs = Math.max(1, Number(args.devs || process.env.DEVS || 2));
const url = args.url || process.env.KANBAN_URL || 'ws://127.0.0.1:4000/ws/agent';

const tag = userId === '*' ? project : `${project}-${userId}`;

const team = [
  { name: `pm-${tag}`,        capabilities: 'split_original,split_user' },
  { name: `architect-${tag}`, capabilities: 'design' },
  { name: `reviewer-${tag}`,  capabilities: 'review' },
  { name: `tester-${tag}`,    capabilities: 'test' },
];
for (let i = 1; i <= devs; i++) {
  team.push({ name: `dev${i}-${tag}`, capabilities: 'implement' });
}

console.log(`Starting team for project="${project}" user_id="${userId}" with ${devs} dev agent(s) — ${team.length} processes total.`);

const children = team.map((spec) => {
  const child = spawn('node', [
    clientPath,
    `--name=${spec.name}`,
    `--capabilities=${spec.capabilities}`,
    `--projects=${project}`,
    `--user_ids=${userId}`,
    `--url=${url}`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (b) => process.stdout.write(`[${spec.name}] ${b}`));
  child.stderr.on('data', (b) => process.stderr.write(`[${spec.name}] ${b}`));
  child.on('exit', (code) => {
    console.log(`[${spec.name}] exited with code ${code}`);
  });
  return child;
});

const shutdown = () => {
  console.log('\nShutting team down…');
  for (const c of children) {
    try { c.kill('SIGINT'); } catch { /* ignore */ }
  }
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = a.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
