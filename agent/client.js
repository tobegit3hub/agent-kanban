// Sample WebSocket agent client.
//
// Connects to the kanban server, registers with declared capabilities, a
// project allow-list, and a user_id allow-list. For each task it receives it
// produces a plausible artifact and (for splitting stages) a small set of
// child tasks. Used to demonstrate end-to-end flow.
//
// Usage:
//   node agent/client.js --capabilities=split_original,split_user,design,implement,review,test
//   node agent/client.js --name=dev1 --capabilities=implement --projects=alpha --user_ids=alice
//   node agent/client.js --name=anywhere --capabilities=review --projects=* --user_ids=*
//   AGENT_FAIL_RATE=0.3 node agent/client.js ...   # demo blocked state

import WebSocket from 'ws';

const args = parseArgs(process.argv.slice(2));
const url = args.url || process.env.KANBAN_URL || 'ws://127.0.0.1:4000/ws/agent';
const name = args.name || process.env.AGENT_NAME || `agent-${Math.random().toString(36).slice(2, 6)}`;
const capabilities = (args.capabilities || process.env.AGENT_CAPS || 'implement')
  .split(',').map((s) => s.trim()).filter(Boolean);
const projects = (args.projects || process.env.AGENT_PROJECTS || '*')
  .split(',').map((s) => s.trim()).filter(Boolean);
const user_ids = (args.user_ids || process.env.AGENT_USER_IDS || '*')
  .split(',').map((s) => s.trim()).filter(Boolean);
const failRate = Number(process.env.AGENT_FAIL_RATE || '0');

const ws = new WebSocket(url);

ws.on('open', () => {
  console.log(`[${name}] connected, caps=${capabilities.join(',')}, projects=${projects.join(',')}, users=${user_ids.join(',')}`);
  send({ type: 'register', name, capabilities, projects, user_ids });
});

ws.on('message', async (raw) => {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (msg.type === 'welcome') {
    console.log(`[${name}] registered as ${msg.agent_id}`);
  } else if (msg.type === 'task_assigned') {
    await handleTask(msg);
  }
});

ws.on('close', () => {
  console.log(`[${name}] disconnected`);
  process.exit(0);
});

async function handleTask({ task, parent, context_artifacts, capability }) {
  console.log(`[${name}] picked up task #${task.id} project=${task.project} user=${task.user_id} (${task.type}/${task.stage}) cap=${capability}`);
  send({ type: 'task_progress', task_id: task.id, message: `working on ${capability}` });
  await sleep(400 + Math.random() * 800);

  if (Math.random() < failRate) {
    send({
      type: 'task_failed',
      task_id: task.id,
      reason: 'simulated failure',
      feedback: `[${name}] simulated failure for demo`,
    });
    return;
  }

  const out = produce(capability, task, parent, context_artifacts);
  send({
    type: 'task_completed',
    task_id: task.id,
    artifacts: out.artifacts,
    child_tasks: out.child_tasks || [],
  });
}

function produce(capability, task, parent, context) {
  switch (capability) {
    case 'split_original':
      return {
        artifacts: [{
          kind: 'split_result',
          content: `Split original requirement "${task.title}" into 2 user requirements.`,
        }],
        child_tasks: [
          { title: `${task.title} — user view A`, description: `As a user, I can ${task.title.toLowerCase()} (path A).` },
          { title: `${task.title} — user view B`, description: `As a user, I can ${task.title.toLowerCase()} (path B).` },
        ],
      };
    case 'split_user':
      return {
        artifacts: [{
          kind: 'split_result',
          content: `Decomposed user requirement "${task.title}" into 2 system requirements.`,
        }],
        child_tasks: [
          { title: `${task.title} — API`, description: `Backend API for: ${task.description || task.title}` },
          { title: `${task.title} — UI`, description: `Frontend surface for: ${task.description || task.title}` },
        ],
      };
    case 'design':
      return {
        artifacts: [{
          kind: 'design_doc',
          content: [
            `# Design — ${task.title}`,
            '',
            '## Overview',
            task.description || '(none)',
            '',
            '## Approach',
            '- Identify input/output contract',
            '- Pick the smallest abstraction that fits',
            '- Add structured logging at boundaries',
          ].join('\n'),
        }],
      };
    case 'implement': {
      const design = (context || []).find((a) => a.kind === 'design_doc');
      return {
        artifacts: [{
          kind: 'code',
          content: [
            `// Implementation for: ${task.title}`,
            `// Based on design: ${design ? `artifact #${design.id}` : '(no design found)'}`,
            'export function handle(input) {',
            '  // TODO: real implementation',
            '  return { ok: true, input };',
            '}',
          ].join('\n'),
        }],
      };
    }
    case 'review': {
      const code = (context || []).find((a) => a.kind === 'code');
      return {
        artifacts: [{
          kind: 'review_report',
          content: code
            ? `Reviewed implementation (artifact #${code.id}). LGTM — minor: add input validation.`
            : 'No code artifact found; nothing to review.',
        }],
      };
    }
    case 'test': {
      return {
        artifacts: [{
          kind: 'test_report',
          content: `Ran tests for "${task.title}":\n- happy path: PASS\n- edge case: PASS\n- regression: PASS`,
        }],
      };
    }
    default:
      return { artifacts: [{ kind: 'note', content: `Unknown capability ${capability}` }] };
  }
}

function send(obj) { ws.send(JSON.stringify(obj)); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = a.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
