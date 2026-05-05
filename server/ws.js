import { WebSocketServer } from 'ws';
import { nanoid } from 'nanoid';
import * as repo from './repo.js';

// Track live sockets in memory. The DB row is the durable record; these maps
// hold the live `ws` object so we can route messages to specific agents.

/** @type {Map<string, {ws: import('ws').WebSocket, name: string, capabilities: string[], busy: boolean, lastPong: number}>} */
const agentSockets = new Map();
/** @type {Set<import('ws').WebSocket>} */
const browserSockets = new Set();

let dispatcher = null;

export function setDispatcher(d) { dispatcher = d; }

export function attach(server) {
  const agentWss = new WebSocketServer({ noServer: true });
  const webWss = new WebSocketServer({ noServer: true });

  server.server.on('upgrade', (req, socket, head) => {
    const url = req.url || '';
    if (url.startsWith('/ws/agent')) {
      agentWss.handleUpgrade(req, socket, head, (ws) => agentWss.emit('connection', ws, req));
    } else if (url.startsWith('/ws/web')) {
      webWss.handleUpgrade(req, socket, head, (ws) => webWss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });

  agentWss.on('connection', (ws) => handleAgentSocket(ws));
  webWss.on('connection', (ws) => handleBrowserSocket(ws));

  // Heartbeat: drop agents that go silent.
  setInterval(() => {
    for (const [id, conn] of agentSockets) {
      if (conn.ws.readyState !== conn.ws.OPEN) continue;
      try { conn.ws.ping(); } catch { /* ignore */ }
      if (Date.now() - conn.lastPong > 60_000) {
        try { conn.ws.terminate(); } catch { /* ignore */ }
        handleAgentDisconnect(id);
      }
    }
  }, 15_000);
}

// ---------- agent sockets ----------

function handleAgentSocket(ws) {
  const ctx = { agentId: null };

  ws.on('pong', () => {
    if (ctx.agentId && agentSockets.has(ctx.agentId)) {
      agentSockets.get(ctx.agentId).lastPong = Date.now();
    }
  });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      handleAgentMessage(ws, msg, ctx);
    } catch (err) {
      console.error('agent message handler error:', err);
      send(ws, { type: 'error', message: 'internal error' });
    }
  });

  ws.on('close', () => ctx.agentId && handleAgentDisconnect(ctx.agentId));
  ws.on('error', () => ctx.agentId && handleAgentDisconnect(ctx.agentId));
}

function handleAgentMessage(ws, msg, ctx) {
  if (msg.type === 'register') {
    const id = msg.agent_id || nanoid(10);
    const name = msg.name || `agent-${id.slice(0, 4)}`;
    const capabilities = Array.isArray(msg.capabilities) ? msg.capabilities : [];
    const projects = Array.isArray(msg.projects) && msg.projects.length ? msg.projects : ['*'];
    const user_ids = Array.isArray(msg.user_ids) && msg.user_ids.length ? msg.user_ids : ['*'];
    repo.upsertAgent({ id, name, capabilities, projects, user_ids, status: 'online' });
    agentSockets.set(id, { ws, name, capabilities, projects, user_ids, busy: false, lastPong: Date.now() });
    ctx.agentId = id;
    send(ws, { type: 'welcome', agent_id: id });
    broadcastWeb({ type: 'agent_changed', agent: repo.getAgent(id) });
    repo.logEvent({ type: 'agent_online', payload: { agent_id: id, name, capabilities, projects, user_ids } });
    dispatcher?.kick();
    return;
  }

  if (!ctx.agentId) {
    send(ws, { type: 'error', message: 'register first' });
    return;
  }
  const agentId = ctx.agentId;

  if (msg.type === 'task_progress') {
    repo.logEvent({ task_id: msg.task_id, type: 'progress', payload: { agent_id: agentId, message: msg.message } });
    broadcastWeb({ type: 'task_progress', task_id: msg.task_id, message: msg.message });
    return;
  }

  if (msg.type === 'task_completed') {
    dispatcher?.completeTask({
      agent_id: agentId,
      task_id: msg.task_id,
      artifacts: msg.artifacts || [],
      child_tasks: msg.child_tasks || [],
    });
    markAgentIdle(agentId);
    dispatcher?.kick();
    return;
  }

  if (msg.type === 'task_failed') {
    dispatcher?.failTask({
      agent_id: agentId,
      task_id: msg.task_id,
      reason: msg.reason || 'unknown',
      feedback: msg.feedback || '',
    });
    markAgentIdle(agentId);
    dispatcher?.kick();
  }
}

function markAgentIdle(agentId) {
  const conn = agentSockets.get(agentId);
  if (conn) conn.busy = false;
  repo.setAgentStatus(agentId, 'online');
  broadcastWeb({ type: 'agent_changed', agent: repo.getAgent(agentId) });
}

function handleAgentDisconnect(agentId) {
  const conn = agentSockets.get(agentId);
  if (!conn) return;
  agentSockets.delete(agentId);
  repo.setAgentStatus(agentId, 'offline');
  // Roll back tasks the agent had in progress.
  const inflight = repo.tasksAssignedToAgent(agentId);
  for (const task of inflight) {
    repo.updateTask(task.id, { status: 'pending', assigned_agent_id: null });
    repo.logEvent({ task_id: task.id, type: 'requeued', payload: { reason: 'agent_disconnected', agent_id: agentId } });
    broadcastWeb({ type: 'task_changed', task: repo.getTask(task.id) });
  }
  broadcastWeb({ type: 'agent_changed', agent: repo.getAgent(agentId) });
  dispatcher?.kick();
}

export function pickIdleAgent(capability, project, user_id) {
  for (const [id, conn] of agentSockets) {
    if (conn.busy) continue;
    if (!conn.capabilities.includes(capability)) continue;
    if (!agentServesProject(conn, project)) continue;
    if (!agentServesUser(conn, user_id)) continue;
    if (conn.ws.readyState !== conn.ws.OPEN) continue;
    return id;
  }
  return null;
}

function agentServesProject(conn, project) {
  const list = conn.projects || ['*'];
  return list.includes('*') || list.includes(project);
}

function agentServesUser(conn, user_id) {
  const list = conn.user_ids || ['*'];
  return list.includes('*') || list.includes(user_id);
}

export function sendToAgent(agentId, message) {
  const conn = agentSockets.get(agentId);
  if (!conn || conn.ws.readyState !== conn.ws.OPEN) return false;
  conn.busy = true;
  send(conn.ws, message);
  repo.setAgentStatus(agentId, 'busy');
  broadcastWeb({ type: 'agent_changed', agent: repo.getAgent(agentId) });
  return true;
}

// ---------- browser sockets ----------

function handleBrowserSocket(ws) {
  browserSockets.add(ws);
  send(ws, { type: 'hello' });
  ws.on('close', () => browserSockets.delete(ws));
  ws.on('error', () => browserSockets.delete(ws));
}

export function broadcastWeb(message) {
  const data = JSON.stringify(message);
  for (const ws of browserSockets) {
    if (ws.readyState === ws.OPEN) {
      try { ws.send(data); } catch { /* ignore */ }
    }
  }
}

function send(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
}
