# agent-kanban

Local kanban service that orchestrates multiple WebSocket agents through the
full lifecycle of a development requirement:

```
original ──split─▶ user ──split─▶ system ─▶ design ─▶ implement ─▶ review ─▶ test ─▶ done
```

Every stage transition is dispatched to a connected agent that has declared the
required capability. Failure twice in a row sends the card to **Blocked** for a
human to inspect. All state is in SQLite; the React UI streams live updates
over a browser WebSocket.

## Architecture

| Piece            | Path                | Notes                                          |
| ---------------- | ------------------- | ---------------------------------------------- |
| HTTP + WS server | `server/`           | Fastify + `ws`, dispatches tasks to agents     |
| Storage          | `data/kanban.db`    | SQLite via `better-sqlite3`, schema in `server/schema.sql` |
| Sample agent     | `agent/client.js`   | WebSocket client; declare capabilities at boot |
| Frontend         | `web/`              | React + Vite, builds to `web/dist/` (served by the server) |

Capabilities map to stages:

| Stage         | Capability         |
| ------------- | ------------------ |
| splitting (original) | `split_original` |
| splitting (user)     | `split_user`     |
| designing            | `design`         |
| implementing         | `implement`      |
| reviewing            | `review`         |
| testing              | `test`           |

## Quick start

```bash
# 1. install
npm install
cd web && npm install && cd ..

# 2. build the frontend (so the server can serve it)
npm run build

# 3. run the server
npm start                    # listens on http://127.0.0.1:4000

# 4. in another terminal, start one or more agents
npm run agent:all            # one agent that covers every capability
# or run several specialised agents in different terminals:
node agent/client.js --name=splitter --capabilities=split_original,split_user
node agent/client.js --name=designer --capabilities=design
node agent/client.js --name=coder    --capabilities=implement
node agent/client.js --name=reviewer --capabilities=review
node agent/client.js --name=tester   --capabilities=test
```

Open http://127.0.0.1:4000, type a title, click **Create**, and watch the card
walk across the board as agents pick it up.

### Project-scoped teams

A *project* is a free-form tag attached to every task (defaults to
`default`). Agents can declare which projects they serve via `--projects=`;
the dispatcher only assigns a task to an agent whose project list contains
the task's project (or `*`, which means "any project").

The `agent/team.js` launcher spins up the canonical 5-role team — PM,
architect, reviewer, tester, and N parallel devs — all bound to one project:

```bash
# Spawn one team per project, in separate terminals:
npm run team -- --project=alpha --devs=2
npm run team -- --project=beta  --devs=3

# Then create tasks in each project from the UI (the "project" input on the
# topbar) or via the API:
curl -X POST http://127.0.0.1:4000/api/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"Build login","project":"alpha"}'
```

Tasks created in `alpha` are only ever picked up by `*-alpha` agents, and
vice versa. The board has a project filter in the topbar and shows a project
chip on every card.

### Frontend dev mode

```bash
npm start                    # backend on :4000
npm run web:dev              # vite dev server on :5173 with API/WS proxy
```

## WebSocket protocol (`/ws/agent`)

**Client → Server**

```json
{ "type": "register", "name": "coder", "capabilities": ["implement"], "projects": ["alpha","beta"] }
{ "type": "task_progress", "task_id": 17, "message": "..." }
{ "type": "task_completed", "task_id": 17,
  "artifacts": [ { "kind": "code", "content": "..." } ],
  "child_tasks": [ { "title": "...", "description": "..." } ] }
{ "type": "task_failed", "task_id": 17, "reason": "...", "feedback": "..." }
```

`child_tasks` is only consumed when the task is at a `splitting` stage; the
server creates them as user requirements (when the parent is `original`) or
system requirements (when the parent is `user`).

**Server → Client**

```json
{ "type": "welcome", "agent_id": "..." }
{ "type": "task_assigned", "task": {...}, "parent": {...},
  "context_artifacts": [...], "capability": "implement" }
```

`context_artifacts` includes every artifact attached to the task and to its
parent chain — that is how the implementer sees the design, the reviewer sees
the code, etc.

## Browser WebSocket (`/ws/web`)

The UI subscribes to a fan-out channel and reloads on
`task_changed` / `agent_changed` / `artifact_added` / `task_progress`.

## REST API

| Method | Path                    | Purpose                            |
| ------ | ----------------------- | ---------------------------------- |
| GET    | `/api/tasks`            | list all tasks                     |
| POST   | `/api/tasks`            | create an original requirement     |
| GET    | `/api/tasks/:id`        | task + children + artifacts + events |
| POST   | `/api/tasks/:id/unblock`| reset retry counter and re-queue   |
| DELETE | `/api/tasks/:id`        | delete (cascades to descendants)   |
| GET    | `/api/agents`           | connected/known agents             |
| GET    | `/api/projects`         | distinct project tags in use       |

## Demoing failure

```bash
AGENT_FAIL_RATE=0.5 node agent/client.js --capabilities=implement
```

After two failed attempts on the same task it moves to **Blocked**; click it in
the UI and use **Unblock & retry**.
