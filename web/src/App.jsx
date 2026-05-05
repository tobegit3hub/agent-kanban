import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  createTask,
  deleteTask,
  fetchAgents,
  fetchProjects,
  fetchTaskDetail,
  fetchTasks,
  fetchUsers,
  openLiveSocket,
  unblockTask,
} from './api.js';

const COLUMNS = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'splitting', label: 'Splitting' },
  { id: 'designing', label: 'Designing' },
  { id: 'implementing', label: 'Implementing' },
  { id: 'reviewing', label: 'Reviewing' },
  { id: 'testing', label: 'Testing' },
  { id: 'done', label: 'Done' },
  { id: 'blocked', label: 'Blocked' },
];

const TYPE_LABEL = { original: 'O', user: 'U', system: 'S' };
const TYPE_COLOR = {
  original: '#7c3aed',
  user: '#0ea5e9',
  system: '#16a34a',
};

export default function App() {
  const [tasks, setTasks] = useState([]);
  const [agents, setAgents] = useState([]);
  const [projects, setProjects] = useState([]);
  const [users, setUsers] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [filterProject, setFilterProject] = useState('all');
  const [filterUser, setFilterUser] = useState('all');
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newProject, setNewProject] = useState('default');
  const [newUser, setNewUser] = useState('default');

  const reloadAgents = useCallback(async () => {
    try { setAgents(await fetchAgents()); } catch { /* ignore */ }
  }, []);
  const reloadProjects = useCallback(async () => {
    try { setProjects(await fetchProjects()); } catch { /* ignore */ }
  }, []);
  const reloadUsers = useCallback(async () => {
    try { setUsers(await fetchUsers()); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    fetchTasks().then(setTasks).catch(() => {});
    reloadAgents();
    reloadProjects();
    reloadUsers();
    const ws = openLiveSocket((msg) => {
      if (msg.type === 'task_changed') {
        setTasks((prev) => upsert(prev, msg.task));
        reloadProjects();
        reloadUsers();
      } else if (msg.type === 'agent_changed') {
        reloadAgents();
      }
    });
    return () => ws.close();
  }, [reloadAgents, reloadProjects, reloadUsers]);

  const visibleTasks = useMemo(
    () => tasks.filter((t) =>
      (filterProject === 'all' || t.project === filterProject) &&
      (filterUser === 'all' || t.user_id === filterUser),
    ),
    [tasks, filterProject, filterUser],
  );
  const grouped = useMemo(() => groupByStage(visibleTasks), [visibleTasks]);

  async function onSubmit(e) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    try {
      await createTask({
        title: newTitle.trim(),
        description: newDesc.trim(),
        project: (newProject.trim() || 'default'),
        user_id: (newUser.trim() || 'default'),
      });
      setNewTitle('');
      setNewDesc('');
      // Live-update WS will deliver the new task via `task_changed`.
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>Agent Kanban</h1>
        <form className="new-task" onSubmit={onSubmit}>
          <input
            className="proj"
            placeholder="project"
            value={newProject}
            onChange={(e) => setNewProject(e.target.value)}
            list="known-projects"
          />
          <datalist id="known-projects">
            {projects.map((p) => <option key={p} value={p} />)}
          </datalist>
          <input
            className="proj"
            placeholder="user_id"
            value={newUser}
            onChange={(e) => setNewUser(e.target.value)}
            list="known-users"
          />
          <datalist id="known-users">
            {users.map((u) => <option key={u} value={u} />)}
          </datalist>
          <input
            placeholder="Original requirement title..."
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <input
            placeholder="Description (optional)"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
          />
          <button type="submit">Create</button>
        </form>
        <div className="filter">
          <label>Project:</label>
          <select value={filterProject} onChange={(e) => setFilterProject(e.target.value)}>
            <option value="all">All</option>
            {projects.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <label>User:</label>
          <select value={filterUser} onChange={(e) => setFilterUser(e.target.value)}>
            <option value="all">All</option>
            {users.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </div>
      </header>
      <main className="layout">
        <div className="board">
          {COLUMNS.map((col) => (
            <Column
              key={col.id}
              column={col}
              tasks={grouped[col.id] || []}
              onSelect={setSelectedId}
            />
          ))}
        </div>
        <aside className="agents">
          <h2>Agents</h2>
          {agents.length === 0 && <div className="muted">No agents connected.</div>}
          <ul>
            {agents.map((a) => (
              <li key={a.id}>
                <span className={`dot ${a.status}`} />
                <strong>{a.name}</strong>
                <span className={`status ${a.status}`}>{a.status}</span>
                <span className="caps">caps: {a.capabilities.join(', ') || '(none)'}</span>
                <span className="caps">projects: {(a.projects || []).join(', ')}</span>
                <span className="caps">users: {(a.user_ids || []).join(', ')}</span>
              </li>
            ))}
          </ul>
        </aside>
      </main>
      {selectedId != null && (
        <TaskDrawer
          taskId={selectedId}
          onClose={() => setSelectedId(null)}
          onChange={async () => setTasks(await fetchTasks())}
        />
      )}
    </div>
  );
}

function Column({ column, tasks, onSelect }) {
  return (
    <div className="column">
      <header>
        <span>{column.label}</span>
        <span className="count">{tasks.length}</span>
      </header>
      <div className="cards">
        {tasks.map((t) => (
          <TaskCard key={t.id} task={t} onSelect={() => onSelect(t.id)} />
        ))}
      </div>
    </div>
  );
}

function TaskCard({ task, onSelect }) {
  const color = TYPE_COLOR[task.type];
  const indent = task.parent_id ? 12 : 0;
  return (
    <div className="card" style={{ marginLeft: indent, borderLeftColor: color }} onClick={onSelect}>
      <div className="card-head">
        <span className="badge" style={{ background: color }}>{TYPE_LABEL[task.type]}</span>
        <span className="title">{task.title}</span>
      </div>
      <div className="meta">
        <span>#{task.id}</span>
        <span className="proj-chip">{task.project}</span>
        <span className="user-chip">@{task.user_id}</span>
        {task.parent_id ? <span>↑ #{task.parent_id}</span> : null}
        {task.assigned_agent_id ? <span className="busy">⚙ working</span> : null}
        {task.retry_count > 0 ? <span className="retry">retry {task.retry_count}</span> : null}
      </div>
    </div>
  );
}

function TaskDrawer({ taskId, onClose, onChange }) {
  const [data, setData] = useState(null);

  const reload = useCallback(async () => {
    try { setData(await fetchTaskDetail(taskId)); } catch { /* ignore */ }
  }, [taskId]);

  useEffect(() => {
    reload();
    const ws = openLiveSocket((msg) => {
      if (
        (msg.type === 'task_changed' && msg.task.id === taskId) ||
        (msg.type === 'artifact_added' && msg.task_id === taskId) ||
        (msg.type === 'task_progress' && msg.task_id === taskId)
      ) {
        reload();
      }
    });
    return () => ws.close();
  }, [taskId, reload]);

  if (!data) {
    return (
      <div className="drawer" onClick={onClose}>
        <div className="drawer-inner" onClick={(e) => e.stopPropagation()}>Loading…</div>
      </div>
    );
  }

  const { task, children, artifacts, events } = data;

  async function handleUnblock() {
    await unblockTask(task.id);
    await reload();
    onChange?.();
  }

  async function handleDelete() {
    if (!confirm(`Delete task #${task.id} and all its descendants?`)) return;
    await deleteTask(task.id);
    onChange?.();
    onClose();
  }

  return (
    <div className="drawer" onClick={onClose}>
      <div className="drawer-inner" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <span className="badge" style={{ background: TYPE_COLOR[task.type] }}>{TYPE_LABEL[task.type]}</span>
            <h2>#{task.id} {task.title}</h2>
          </div>
          <button className="close" onClick={onClose}>×</button>
        </header>
        <section>
          <div className="kv"><span>project</span><strong>{task.project}</strong></div>
          <div className="kv"><span>user_id</span><strong>{task.user_id}</strong></div>
          <div className="kv"><span>type</span><strong>{task.type}</strong></div>
          <div className="kv"><span>stage</span><strong>{task.stage}</strong></div>
          <div className="kv"><span>status</span><strong>{task.status}</strong></div>
          {task.parent_id && <div className="kv"><span>parent</span><strong>#{task.parent_id}</strong></div>}
          {task.assigned_agent_id && <div className="kv"><span>agent</span><strong>{task.assigned_agent_id}</strong></div>}
          {task.retry_count > 0 && <div className="kv"><span>retries</span><strong>{task.retry_count}</strong></div>}
        </section>
        {task.description && (
          <section>
            <h3>Description</h3>
            <pre className="text">{task.description}</pre>
          </section>
        )}
        {children.length > 0 && (
          <section>
            <h3>Children ({children.length})</h3>
            <ul className="children">
              {children.map((c) => (
                <li key={c.id}>
                  <span className="badge" style={{ background: TYPE_COLOR[c.type] }}>{TYPE_LABEL[c.type]}</span>
                  #{c.id} {c.title} <span className="muted">— {c.stage}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h3>Artifacts ({artifacts.length})</h3>
          {artifacts.length === 0 && <div className="muted">No artifacts yet.</div>}
          {artifacts.map((a) => (
            <div className="artifact" key={a.id}>
              <header>
                <strong>{a.kind}</strong>
                <span className="muted">{a.stage} · {new Date(a.created_at).toLocaleString()}</span>
              </header>
              <pre>{a.content}</pre>
            </div>
          ))}
        </section>
        <section>
          <h3>Events ({events.length})</h3>
          <ul className="events">
            {events.map((e) => (
              <li key={e.id}>
                <span className="muted">{new Date(e.created_at).toLocaleTimeString()}</span>
                <strong>{e.type}</strong>
                {e.payload && <code>{JSON.stringify(e.payload)}</code>}
              </li>
            ))}
          </ul>
        </section>
        <footer>
          {(task.status === 'blocked' || task.stage === 'blocked') && (
            <button className="primary" onClick={handleUnblock}>Unblock & retry</button>
          )}
          <button className="danger" onClick={handleDelete}>Delete</button>
        </footer>
      </div>
    </div>
  );
}

function groupByStage(tasks) {
  const out = {};
  for (const t of tasks) {
    (out[t.stage] ||= []).push(t);
  }
  return out;
}

function upsert(list, task) {
  const idx = list.findIndex((t) => t.id === task.id);
  if (idx === -1) return [...list, task];
  const next = list.slice();
  next[idx] = task;
  return next;
}
