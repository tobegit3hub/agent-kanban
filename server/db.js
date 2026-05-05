import Database from 'better-sqlite3';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(here, '..', 'data');
mkdirSync(dataDir, { recursive: true });

const dbPath = process.env.KANBAN_DB || resolve(dataDir, 'kanban.db');
export const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const schema = readFileSync(resolve(here, 'schema.sql'), 'utf8');
db.exec(schema);

// Idempotent column migrations for DBs created before a column existed.
ensureColumn('tasks', 'project', `TEXT NOT NULL DEFAULT 'default'`);
ensureColumn('tasks', 'user_id', `TEXT NOT NULL DEFAULT 'default'`);
ensureColumn('agents', 'projects', `TEXT NOT NULL DEFAULT '["*"]'`);
ensureColumn('agents', 'user_ids', `TEXT NOT NULL DEFAULT '["*"]'`);

function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}
