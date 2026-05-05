import { db } from './db.js';

const now = () => new Date().toISOString();

// ----- tasks -----

export function createTask({ project = 'default', user_id = 'default', type, parent_id = null, title, description = '', stage = 'backlog' }) {
  const ts = now();
  const info = db.prepare(`
    INSERT INTO tasks (project, user_id, type, parent_id, title, description, stage, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(project, user_id, type, parent_id, title, description, stage, ts, ts);
  return getTask(info.lastInsertRowid);
}

export function getTask(id) {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

export function listTasks() {
  return db.prepare('SELECT * FROM tasks ORDER BY id ASC').all();
}

export function listChildren(parentId) {
  return db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY id ASC').all(parentId);
}

export function updateTask(id, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return getTask(id);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => fields[k]);
  db.prepare(`UPDATE tasks SET ${sets}, updated_at = ? WHERE id = ?`).run(...values, now(), id);
  return getTask(id);
}

export function deleteTask(id) {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
}

export function findPendingTask(stage, type = null) {
  // Oldest pending task at a given stage (optionally filtered by type).
  if (type) {
    return db.prepare(`
      SELECT * FROM tasks
      WHERE stage = ? AND type = ? AND status = 'pending'
      ORDER BY id ASC LIMIT 1
    `).get(stage, type);
  }
  return db.prepare(`
    SELECT * FROM tasks
    WHERE stage = ? AND status = 'pending'
    ORDER BY id ASC LIMIT 1
  `).get(stage);
}

export function pendingTasksByStage() {
  return db.prepare(`
    SELECT * FROM tasks
    WHERE status = 'pending' AND stage NOT IN ('done','blocked')
    ORDER BY id ASC
  `).all();
}

export function tasksAssignedToAgent(agentId) {
  return db.prepare(`SELECT * FROM tasks WHERE assigned_agent_id = ? AND status = 'in_progress'`).all(agentId);
}

export function listProjects() {
  return db.prepare('SELECT DISTINCT project FROM tasks ORDER BY project').all().map((r) => r.project);
}

export function listUsers() {
  return db.prepare('SELECT DISTINCT user_id FROM tasks ORDER BY user_id').all().map((r) => r.user_id);
}

// ----- artifacts -----

export function addArtifact({ task_id, stage, kind, content, agent_id = null }) {
  const ts = now();
  const info = db.prepare(`
    INSERT INTO artifacts (task_id, stage, kind, content, agent_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(task_id, stage, kind, content, agent_id, ts);
  return db.prepare('SELECT * FROM artifacts WHERE id = ?').get(info.lastInsertRowid);
}

export function listArtifacts(taskId) {
  return db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY id ASC').all(taskId);
}

// ----- agents -----

export function upsertAgent({ id, name, capabilities, projects, user_ids, status }) {
  const ts = now();
  const caps = JSON.stringify(capabilities || []);
  const projs = JSON.stringify(projects && projects.length ? projects : ['*']);
  const users = JSON.stringify(user_ids && user_ids.length ? user_ids : ['*']);
  db.prepare(`
    INSERT INTO agents (id, name, capabilities, projects, user_ids, status, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      capabilities = excluded.capabilities,
      projects = excluded.projects,
      user_ids = excluded.user_ids,
      status = excluded.status,
      last_seen = excluded.last_seen
  `).run(id, name, caps, projs, users, status, ts);
  return getAgent(id);
}

export function setAgentStatus(id, status) {
  db.prepare('UPDATE agents SET status = ?, last_seen = ? WHERE id = ?').run(status, now(), id);
  return getAgent(id);
}

export function getAgent(id) {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
  if (!row) return null;
  return decodeAgent(row);
}

export function listAgents() {
  return db.prepare('SELECT * FROM agents ORDER BY name').all().map(decodeAgent);
}

function decodeAgent(row) {
  return {
    ...row,
    capabilities: safeJson(row.capabilities, []),
    projects: safeJson(row.projects, ['*']),
    user_ids: safeJson(row.user_ids, ['*']),
  };
}

// ----- events -----

export function logEvent({ task_id = null, type, payload = null }) {
  const ts = now();
  const info = db.prepare(`
    INSERT INTO events (task_id, type, payload, created_at) VALUES (?, ?, ?, ?)
  `).run(task_id, type, payload ? JSON.stringify(payload) : null, ts);
  return db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
}

export function listEvents(taskId, limit = 100) {
  const rows = db.prepare(`
    SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?
  `).all(taskId, limit);
  return rows.map((r) => ({ ...r, payload: safeJson(r.payload, null) })).reverse();
}

function safeJson(value, fallback) {
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}
