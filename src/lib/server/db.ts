import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { building } from '$app/environment';
import { env } from '$env/dynamic/private';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS threads (
	id                  TEXT PRIMARY KEY,
	title               TEXT NOT NULL DEFAULT '',
	project             TEXT NOT NULL DEFAULT '',
	parent_id           TEXT,
	manual_parent_id    TEXT,
	created_at          TEXT NOT NULL,
	updated_at          TEXT NOT NULL,
	archived            INTEGER NOT NULL DEFAULT 0,
	state               TEXT NOT NULL DEFAULT 'idle',
	unread              INTEGER NOT NULL DEFAULT 0,
	message_count       INTEGER NOT NULL DEFAULT 0,
	msg_cursor          TEXT,
	last_message_id     TEXT,
	first_user_text     TEXT NOT NULL DEFAULT '',
	last_assistant_text TEXT NOT NULL DEFAULT '',
	goal                TEXT NOT NULL DEFAULT '',
	goal_history        TEXT NOT NULL DEFAULT '[]',
	summary             TEXT NOT NULL DEFAULT '',
	next_actions        TEXT NOT NULL DEFAULT '[]',
	done                INTEGER NOT NULL DEFAULT 0,
	starred             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS threads_updated ON threads (updated_at);

CREATE TABLE IF NOT EXISTS subgoals (
	id         INTEGER PRIMARY KEY,
	thread_id  TEXT NOT NULL,
	text       TEXT NOT NULL,
	done       INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS links (
	a          TEXT NOT NULL,
	b          TEXT NOT NULL,
	status     TEXT NOT NULL,
	reason     TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	PRIMARY KEY (a, b)
);

CREATE TABLE IF NOT EXISTS projects (
	name    TEXT PRIMARY KEY,
	enabled INTEGER NOT NULL,
	color   INTEGER
);

CREATE TABLE IF NOT EXISTS sent (
	id         INTEGER PRIMARY KEY,
	thread_id  TEXT NOT NULL,
	message    TEXT NOT NULL,
	sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
`;

function open(): DatabaseSync {
	// During `vite build` SvelteKit imports server modules to analyze them; don't touch disk then.
	const dataDirectory = env.AMP_DEPLOYMENT_DATA_DIRECTORY?.trim() || 'data';
	const path = building ? ':memory:' : env.DATABASE_PATH || join(dataDirectory, 'hq.sqlite');
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec(SCHEMA);
	const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
	if (!columns('threads').includes('starred')) db.exec('ALTER TABLE threads ADD COLUMN starred INTEGER NOT NULL DEFAULT 0');
	if (!columns('projects').includes('color')) db.exec('ALTER TABLE projects ADD COLUMN color INTEGER');
	return db;
}

export const db = open();

export function getMeta<T>(key: string): T | null {
	const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
		| { value: string }
		| undefined;
	return row ? (JSON.parse(row.value) as T) : null;
}

export function setMeta(key: string, value: unknown): void {
	db.prepare(
		'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
	).run(key, JSON.stringify(value));
}
