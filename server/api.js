import * as repo from './repo.js';
import { dispatcher } from './dispatcher.js';

export function registerRoutes(app) {
  app.get('/api/tasks', async () => {
    const tasks = repo.listTasks();
    return { tasks };
  });

  app.post('/api/tasks', async (req, reply) => {
    const { title, description = '', project = 'default', user_id = 'default' } = req.body || {};
    if (!title || typeof title !== 'string') {
      reply.code(400);
      return { error: 'title required' };
    }
    if (typeof description !== 'string') {
      reply.code(400);
      return { error: 'description must be a string' };
    }
    if (typeof project !== 'string' || !project.trim()) {
      reply.code(400);
      return { error: 'project must be a non-empty string' };
    }
    if (typeof user_id !== 'string' || !user_id.trim()) {
      reply.code(400);
      return { error: 'user_id must be a non-empty string' };
    }
    const task = dispatcher.createTopLevelTask({
      project: project.trim(),
      user_id: user_id.trim(),
      title,
      description,
    });
    return { task };
  });

  app.get('/api/tasks/:id', async (req, reply) => {
    const id = Number(req.params.id);
    const task = repo.getTask(id);
    if (!task) { reply.code(404); return { error: 'not found' }; }
    return {
      task,
      children: repo.listChildren(id),
      artifacts: repo.listArtifacts(id),
      events: repo.listEvents(id, 200),
    };
  });

  app.post('/api/tasks/:id/unblock', async (req, reply) => {
    const id = Number(req.params.id);
    const task = dispatcher.unblockTask(id, {});
    if (!task) { reply.code(404); return { error: 'not found' }; }
    return { task };
  });

  app.delete('/api/tasks/:id', async (req, reply) => {
    const id = Number(req.params.id);
    const task = repo.getTask(id);
    if (!task) { reply.code(404); return { error: 'not found' }; }
    repo.deleteTask(id);
    return { ok: true };
  });

  app.get('/api/agents', async () => {
    return { agents: repo.listAgents() };
  });

  app.get('/api/projects', async () => {
    return { projects: repo.listProjects() };
  });

  app.get('/api/users', async () => {
    return { users: repo.listUsers() };
  });
}
