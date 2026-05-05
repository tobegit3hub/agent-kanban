import * as repo from './repo.js';
import * as ws from './ws.js';
import {
  capabilityFor,
  firstActionableStage,
  nextStage,
  TYPE_STAGES,
} from './workflow.js';

const MAX_RETRY = 2;

export const dispatcher = {
  kick,
  completeTask,
  failTask,
  unblockTask,
  createTopLevelTask,
};

ws.setDispatcher(dispatcher);

// Look at every pending task and try to assign it to an idle agent.
// Cheap to call repeatedly — runs through pending list once.
function kick() {
  const pending = repo.pendingTasksByStage();
  for (const task of pending) {
    if (task.stage === 'backlog') {
      // backlog → first actionable stage for the type, then keep trying to assign.
      const next = firstActionableStage(task.type);
      if (!next || next === 'done') {
        finalize(task);
        continue;
      }
      repo.updateTask(task.id, { stage: next });
      ws.broadcastWeb({ type: 'task_changed', task: repo.getTask(task.id) });
    }

    const cur = repo.getTask(task.id);
    const cap = capabilityFor(cur.type, cur.stage);
    if (!cap) continue; // nothing to dispatch for this stage

    const agentId = ws.pickIdleAgent(cap, cur.project, cur.user_id);
    if (!agentId) continue;

    const updated = repo.updateTask(cur.id, { status: 'in_progress', assigned_agent_id: agentId });
    repo.logEvent({ task_id: updated.id, type: 'assigned', payload: { agent_id: agentId, stage: updated.stage } });

    const parent = updated.parent_id ? repo.getTask(updated.parent_id) : null;
    const context = collectContext(updated);

    ws.sendToAgent(agentId, {
      type: 'task_assigned',
      task: updated,
      parent,
      context_artifacts: context,
      capability: cap,
    });

    ws.broadcastWeb({ type: 'task_changed', task: updated });
  }
}

function collectContext(task) {
  // Provide the agent with prior artifacts from this task and its parent chain
  // so it has the necessary input to do its job (eg. implementer sees design,
  // reviewer sees code).
  const out = [];
  let cursor = task;
  const seen = new Set();
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    for (const a of repo.listArtifacts(cursor.id)) out.push(a);
    cursor = cursor.parent_id ? repo.getTask(cursor.parent_id) : null;
  }
  return out;
}

function completeTask({ agent_id, task_id, artifacts, child_tasks }) {
  const task = repo.getTask(task_id);
  if (!task) return;
  if (task.assigned_agent_id !== agent_id) return; // stale message

  for (const a of artifacts) {
    repo.addArtifact({
      task_id,
      stage: task.stage,
      kind: a.kind || 'note',
      content: typeof a.content === 'string' ? a.content : JSON.stringify(a.content, null, 2),
      agent_id,
    });
  }

  // Splitting stages produce children of the appropriate type.
  if (task.stage === 'splitting' && child_tasks.length > 0) {
    const childType = task.type === 'original' ? 'user' : 'system';
    for (const c of child_tasks) {
      const child = repo.createTask({
        project: task.project,
        user_id: task.user_id,
        type: childType,
        parent_id: task.id,
        title: c.title || 'untitled',
        description: c.description || '',
        stage: 'backlog',
      });
      repo.logEvent({ task_id: child.id, type: 'spawned', payload: { from: task.id } });
      ws.broadcastWeb({ type: 'task_changed', task: child });
    }
  }

  // Advance stage.
  const next = nextStage(task.type, task.stage);
  if (!next || next === 'done') {
    finalize(task);
  } else {
    const updated = repo.updateTask(task.id, {
      stage: next,
      status: 'pending',
      assigned_agent_id: null,
    });
    repo.logEvent({ task_id: updated.id, type: 'advanced', payload: { from: task.stage, to: next } });
    ws.broadcastWeb({ type: 'task_changed', task: updated });
  }

  for (const a of repo.listArtifacts(task_id)) {
    ws.broadcastWeb({ type: 'artifact_added', task_id, artifact: a });
  }
}

function finalize(task) {
  const updated = repo.updateTask(task.id, {
    stage: 'done',
    status: 'done',
    assigned_agent_id: null,
  });
  repo.logEvent({ task_id: updated.id, type: 'done' });
  ws.broadcastWeb({ type: 'task_changed', task: updated });
}

function failTask({ agent_id, task_id, reason, feedback }) {
  const task = repo.getTask(task_id);
  if (!task) return;
  if (task.assigned_agent_id !== agent_id) return;

  if (feedback) {
    repo.addArtifact({
      task_id,
      stage: task.stage,
      kind: 'feedback',
      content: feedback,
      agent_id,
    });
  }

  if (task.retry_count < MAX_RETRY) {
    const updated = repo.updateTask(task.id, {
      status: 'pending',
      assigned_agent_id: null,
      retry_count: task.retry_count + 1,
    });
    repo.logEvent({ task_id, type: 'retry', payload: { reason, attempt: updated.retry_count } });
    ws.broadcastWeb({ type: 'task_changed', task: updated });
  } else {
    const updated = repo.updateTask(task.id, {
      status: 'blocked',
      stage: 'blocked',
      assigned_agent_id: null,
    });
    repo.logEvent({ task_id, type: 'blocked', payload: { reason } });
    ws.broadcastWeb({ type: 'task_changed', task: updated });
  }
}

function unblockTask(taskId, { resetStage } = {}) {
  const task = repo.getTask(taskId);
  if (!task) return null;
  if (task.stage !== 'blocked' && task.status !== 'blocked') return task;

  // The stage stored on the task is `blocked`; we don't know which stage failed
  // without consulting events. Find the most recent `assigned` event.
  const events = repo.listEvents(taskId, 50);
  const lastAssigned = [...events].reverse().find((e) => e.type === 'assigned');
  const target = resetStage || lastAssigned?.payload?.stage || firstActionableStage(task.type);

  const updated = repo.updateTask(task.id, {
    stage: target,
    status: 'pending',
    retry_count: 0,
    assigned_agent_id: null,
  });
  repo.logEvent({ task_id: taskId, type: 'unblocked', payload: { stage: target } });
  ws.broadcastWeb({ type: 'task_changed', task: updated });
  kick();
  return updated;
}

function createTopLevelTask({ project = 'default', user_id = 'default', title, description }) {
  const task = repo.createTask({ project, user_id, type: 'original', title, description, stage: 'backlog' });
  repo.logEvent({ task_id: task.id, type: 'created', payload: { type: 'original', project, user_id } });
  ws.broadcastWeb({ type: 'task_changed', task });
  kick();
  return task;
}
