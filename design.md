# Agent 工作原理详解

## 一、Agent 是如何注册的

Agent 是一个本地运行的 WebSocket 客户端进程，启动时连接到 Kanban 服务的 `/ws/agent` 端点，然后发送一条 `register` 消息声明自己的身份。

### 注册流程（`agent/client.js`）

```
启动 → WebSocket 连接 ws://127.0.0.1:4000/ws/agent → 服务器回 welcome → 客户端发 register → 服务器入库 → 进入心跳与任务接收循环
```

启动命令示例：

```bash
node agent/client.js \
  --name=dev1-alpha-alice \
  --capabilities=implement \
  --projects=alpha \
  --user_ids=alice
```

注册时发送的消息：

```json
{
  "type": "register",
  "name": "dev1-alpha-alice",
  "capabilities": ["implement"],
  "projects": ["alpha"],
  "user_ids": ["alice"]
}
```

### 服务端处理（`server/ws.js`）

服务器收到 `register` 后做三件事：

1. **生成或复用 agent_id**（welcome 时下发的 nanoid）。
2. **写入 SQLite `agents` 表**：保存 `name`、`capabilities`、`projects`、`user_ids`、`status=online`、`last_seen`。
3. **加入内存连接池** `agentSockets`（`id → { ws, capabilities, projects, user_ids, busy: false }`），dispatcher 后续从这个池中挑选可用 agent。

### 四个核心字段的含义

| 字段           | 作用                                                                 |
| -------------- | -------------------------------------------------------------------- |
| `name`         | 人类可读名字，仅用于日志/UI 显示                                     |
| `capabilities` | 能干什么活——决定能被分配到哪些**阶段**的任务                         |
| `projects`     | 服务哪些项目——`["*"]` 表示任何项目；否则必须项目名命中才会分配       |
| `user_ids`     | 服务哪些用户——`["*"]` 表示任何用户；否则必须 user_id 命中才会分配    |

注册之后，Agent 进入被动接收模式：**它不会主动拉任务，而是等待服务端的 `task_assigned` 推送**。

---

## 二、Agent 是如何获取自己要处理的任务

这是一个**服务端推送驱动**的模型。Agent 不轮询、不查询，只在 WebSocket 上等消息。

### 派发时机（`server/dispatcher.js`）

任何会改变任务状态的事件都会触发 dispatcher 重新扫描就绪任务：

- 新建任务（`POST /api/tasks`）
- Agent 完成任务（`task_completed`）
- Agent 失败重试（`task_failed`）
- Agent 上线/下线（连接池变化）

### 派发的两步匹配

**第 1 步：根据任务的 `stage` 决定需要的 capability**

```
splitting + type=original  → 需要 split_original
splitting + type=user      → 需要 split_user
designing                  → 需要 design
implementing               → 需要 implement
reviewing                  → 需要 review
testing                    → 需要 test
```

**第 2 步：在 agent 池里找一个同时满足四个条件的 agent**

```js
// server/ws.js: pickIdleAgent
1. agent.busy === false                                  // 空闲
2. agent.capabilities 包含本任务所需的 capability        // 能干这活
3. agent.projects 包含 "*" 或任务的 project              // 服务这个项目
4. agent.user_ids 包含 "*" 或任务的 user_id              // 服务这个用户
```

找到后服务端做：

- 给该 agent 标记 `busy=true`
- 任务 `status=in_progress`、`assigned_agent_id=该 agent`
- 通过 WebSocket 推送 `task_assigned` 消息给这个 agent

### Agent 收到的 `task_assigned` 消息结构

```json
{
  "type": "task_assigned",
  "capability": "implement",
  "task": {
    "id": 7,
    "project": "alpha",
    "user_id": "alice",
    "type": "system",
    "parent_id": 3,
    "title": "User login API endpoint",
    "description": "POST /api/login ...",
    "stage": "implementing",
    "status": "in_progress"
  },
  "parent": { "id": 3, "type": "user", "title": "...", "...": "..." },
  "context_artifacts": [
    { "kind": "split_plan",  "stage": "splitting",  "content": "..." },
    { "kind": "design_doc",  "stage": "designing",  "content": "..." }
  ]
}
```

`context_artifacts` 是一个**沿父链汇总的上下文包**：实现阶段的 agent 能看到设计文档；审查阶段的 agent 能看到代码；测试阶段的 agent 能看到代码和审查意见。这样下游 agent 不需要去查数据库，所有信息都在这条消息里。

---

## 三、Agent 依据哪些任务信息来处理

收到 `task_assigned` 后，Agent 应根据下面四个字段来决定**做什么**和**产出什么**。

### 1. `capability`（最重要，决定动作）

服务端已经替你算好了——直接 switch：

| capability        | Agent 该做什么                                      | 产出                                                |
| ----------------- | --------------------------------------------------- | --------------------------------------------------- |
| `split_original`  | 把原始需求拆成多个**用户需求**                      | `child_tasks: [...]`，每条会被建为 `type=user` 任务 |
| `split_user`      | 把用户需求拆成多个**系统需求**                      | `child_tasks: [...]`，建为 `type=system` 任务       |
| `design`          | 给系统需求出设计方案                                | `artifacts: [{ kind: "design_doc", content }]`      |
| `implement`       | 根据设计写代码                                      | `artifacts: [{ kind: "code", content }]`            |
| `review`          | 评审代码                                            | `artifacts: [{ kind: "review", content }]`          |
| `test`            | 写测试并执行                                        | `artifacts: [{ kind: "test_report", content }]`     |

### 2. `task.type`（三种类型，影响拆分语义）

| type       | 含义     | 拆分为                                    |
| ---------- | -------- | ----------------------------------------- |
| `original` | 原始需求 | 拆成若干 `user` 子任务                    |
| `user`     | 用户需求 | 拆成若干 `system` 子任务                  |
| `system`   | 系统需求 | 不再拆分，走 design → implement → review → test |

### 3. `task.stage`（当前所处阶段，与 capability 一一对应）

Agent 通常只看 `capability` 就够了，但 `stage` 在日志和分支判断里有用。

### 4. `context_artifacts` 与 `parent`（上下文）

- **`parent`**：父任务，用于理解“这条系统需求是从哪条用户需求拆出来的”。
- **`context_artifacts`**：父链上所有阶段的产出。Agent 应把它拼进自己的提示词或处理输入。

---

## 四、Agent 完成后回报给服务端的三种消息

```json
// 进度（可选，多次发送）
{ "type": "task_progress", "task_id": 7, "message": "writing handler..." }

// 成功
{
  "type": "task_completed",
  "task_id": 7,
  "artifacts": [{ "kind": "code", "content": "..." }],
  "child_tasks": [{ "title": "...", "description": "..." }]   // 仅拆分阶段需要
}

// 失败（连续 2 次会被服务端置为 blocked）
{ "type": "task_failed", "task_id": 7, "reason": "compile error", "feedback": "..." }
```

服务端收到 `task_completed` 后会：把 artifacts 入库 → 推进 stage → agent `busy=false` → 重新跑 dispatcher → 这条任务（或其子任务）流向下一个 agent。

---

## 五、一图总结

```
[启动 agent]
    │
    ▼
连接 ws://.../ws/agent ──► 收 welcome (agent_id)
    │
    ▼
发 register {name, capabilities, projects, user_ids}
    │
    ▼  服务端写表 + 入连接池
    ▼
等待  ◄──┐
    │   │
    ▼   │
收 task_assigned {capability, task, parent, context_artifacts}
    │   │
    ▼   │
按 capability 干活，把 parent 链 artifacts 当上下文
    │   │
    ▼   │
回 task_completed {artifacts[, child_tasks]}  或  task_failed
    │   │
    └───┘   服务端推进阶段，dispatcher 派下一个任务
```

简而言之：**注册时声明能干什么 + 服务哪些项目 + 服务哪些用户；处理时根据服务端推送的 `capability` 字段决定动作，根据 `task.type/stage` 决定语义，根据 `context_artifacts` 拿到所有上游产出。**
