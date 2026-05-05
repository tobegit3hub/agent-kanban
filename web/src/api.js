export async function fetchTasks() {
  const r = await fetch('/api/tasks');
  if (!r.ok) throw new Error('failed to fetch tasks');
  const data = await r.json();
  return data.tasks;
}

export async function fetchTaskDetail(id) {
  const r = await fetch(`/api/tasks/${id}`);
  if (!r.ok) throw new Error('failed to fetch task');
  return r.json();
}

export async function createTask({ title, description, project, user_id }) {
  const r = await fetch('/api/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, description, project, user_id }),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: 'failed' }));
    throw new Error(err.error || 'failed to create task');
  }
  return (await r.json()).task;
}

export async function fetchProjects() {
  const r = await fetch('/api/projects');
  if (!r.ok) throw new Error('failed to fetch projects');
  return (await r.json()).projects;
}

export async function fetchUsers() {
  const r = await fetch('/api/users');
  if (!r.ok) throw new Error('failed to fetch users');
  return (await r.json()).users;
}

export async function unblockTask(id) {
  const r = await fetch(`/api/tasks/${id}/unblock`, { method: 'POST' });
  if (!r.ok) throw new Error('failed to unblock');
  return (await r.json()).task;
}

export async function deleteTask(id) {
  const r = await fetch(`/api/tasks/${id}`, { method: 'DELETE' });
  if (!r.ok) throw new Error('failed to delete');
}

export async function fetchAgents() {
  const r = await fetch('/api/agents');
  if (!r.ok) throw new Error('failed to fetch agents');
  return (await r.json()).agents;
}

export function openLiveSocket(onMessage) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws/web`);
  ws.onmessage = (e) => {
    try { onMessage(JSON.parse(e.data)); } catch { /* ignore */ }
  };
  return ws;
}
