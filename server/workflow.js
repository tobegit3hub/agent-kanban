// Stage definitions and transitions per task type.
// Each task type traverses an ordered list of stages from `backlog` to `done`.

export const STAGES = [
  'backlog',
  'splitting',
  'designing',
  'implementing',
  'reviewing',
  'testing',
  'done',
  'blocked',
];

// Active stages per type — `done`/`blocked` are terminal.
export const TYPE_STAGES = {
  original: ['backlog', 'splitting', 'done'],
  user: ['backlog', 'splitting', 'done'],
  system: ['backlog', 'designing', 'implementing', 'reviewing', 'testing', 'done'],
};

// Capability required to process a (type, stage) pair.
export const STAGE_CAPABILITY = {
  'original:splitting': 'split_original',
  'user:splitting': 'split_user',
  'system:designing': 'design',
  'system:implementing': 'implement',
  'system:reviewing': 'review',
  'system:testing': 'test',
};

export function nextStage(type, currentStage) {
  const order = TYPE_STAGES[type];
  const idx = order.indexOf(currentStage);
  if (idx < 0 || idx >= order.length - 1) return null;
  return order[idx + 1];
}

export function firstActionableStage(type) {
  // The first stage that requires an agent for this task type.
  const order = TYPE_STAGES[type];
  return order[1] || null;
}

export function capabilityFor(type, stage) {
  return STAGE_CAPABILITY[`${type}:${stage}`] || null;
}
