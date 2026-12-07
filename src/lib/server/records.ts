import { db, getMeta } from './db';
import { config } from './config';
import { threadURL } from './amp';
import { keywords, needsYou, overlap, type NextAction } from './digest';
import type { Catchup } from './sync';

export type Status = 'working' | 'needs_you' | 'error' | 'idle' | 'done';

/** One thread as the HQ stores and publishes it. The format is documented in the README. */
export interface HQRecord {
	id: string;
	source: 'amp';
	url: string;
	title: string;
	project: string;
	parent: string | null;
	goal: string;
	goal_history: { goal: string; replacedAt: string }[];
	status: Status;
	summary: string;
	next_actions: NextAction[];
	links: string[];
	created_at: string;
	updated_at: string;
	subgoals: { id: number; text: string; done: boolean }[];
	unread: boolean;
	archived: boolean;
	starred: boolean;
}

export interface Suggestion {
	a: string;
	b: string;
	words: string[];
}

interface ThreadRow {
	id: string;
	title: string;
	project: string;
	parent_id: string | null;
	manual_parent_id: string | null;
	created_at: string;
	updated_at: string;
	archived: number;
	state: string;
	unread: number;
	goal: string;
	goal_history: string;
	summary: string;
	next_actions: string;
	done: number;
	starred: number;
}

function status(row: ThreadRow, actions: NextAction[]): Status {
	if (row.archived || row.done) return 'done';
	if (row.state === 'error') return 'error';
	if (row.state === 'working') return 'working';
	if (needsYou(row.state, actions)) return 'needs_you';
	return 'idle';
}

function activeSince(): string {
	return new Date(Date.now() - config.activeDays * 86_400_000).toISOString();
}

/**
 * Threads updated in the last `activeDays` days, plus every ancestor of one, so each thread
 * shows under its Space or parent even when the parent itself is quiet.
 */
export function listRecords(): HQRecord[] {
	const rows = db.prepare('SELECT * FROM threads').all() as unknown as ThreadRow[];
	const byID = new Map(rows.map((r) => [r.id, r]));
	const parentOf = (r: ThreadRow) => r.manual_parent_id ?? r.parent_id;
	const keep = new Set<string>();
	const since = activeSince();
	for (const r of rows) {
		if (r.updated_at < since) continue;
		let current: ThreadRow | undefined = r;
		for (let depth = 0; current && depth < 20 && !keep.has(current.id); depth++) {
			keep.add(current.id);
			const parent = parentOf(current);
			current = parent ? byID.get(parent) : undefined;
		}
	}

	const linkRows = db.prepare(`SELECT a, b FROM links WHERE status = 'accepted'`).all() as {
		a: string;
		b: string;
	}[];
	const links = new Map<string, string[]>();
	for (const { a, b } of linkRows) {
		links.set(a, [...(links.get(a) ?? []), b]);
		links.set(b, [...(links.get(b) ?? []), a]);
	}
	const subgoalRows = db.prepare('SELECT * FROM subgoals ORDER BY id').all() as {
		id: number;
		thread_id: string;
		text: string;
		done: number;
	}[];

	return rows
		.filter((r) => keep.has(r.id))
		.map((r) => {
			const actions = JSON.parse(r.next_actions) as NextAction[];
			const parent = parentOf(r);
			return {
				id: r.id,
				source: 'amp' as const,
				url: threadURL(r.id),
				title: r.title || 'Untitled thread',
				project: r.project,
				parent: parent && keep.has(parent) ? parent : null,
				goal: r.goal,
				goal_history: JSON.parse(r.goal_history),
				status: status(r, actions),
				summary: r.summary,
				next_actions: r.archived || r.done ? [] : actions,
				links: links.get(r.id) ?? [],
				created_at: r.created_at,
				updated_at: r.updated_at,
				subgoals: subgoalRows
					.filter((s) => s.thread_id === r.id)
					.map((s) => ({ id: s.id, text: s.text, done: Boolean(s.done) })),
				unread: Boolean(r.unread),
				archived: Boolean(r.archived),
				starred: Boolean(r.starred)
			};
		})
		.sort((x, y) => y.updated_at.localeCompare(x.updated_at));
}

/** Pairs of open threads in the same project whose titles, goals and summaries share topic words. */
export function suggestLinks(records: HQRecord[]): Suggestion[] {
	const decided = new Set(
		(db.prepare('SELECT a, b FROM links').all() as { a: string; b: string }[]).map(({ a, b }) => `${a}|${b}`)
	);
	const open = records.filter((r) => r.status !== 'done' && r.project !== 'No repository');
	const words = new Map(open.map((r) => [r.id, keywords(`${r.title} ${r.goal} ${r.summary}`)]));
	const out: Suggestion[] = [];
	for (let i = 0; i < open.length; i++) {
		for (let j = i + 1; j < open.length; j++) {
			const [x, y] = [open[i], open[j]];
			if (x.project !== y.project || x.parent === y.id || y.parent === x.id) continue;
			const [a, b] = [x.id, y.id].sort();
			if (decided.has(`${a}|${b}`)) continue;
			const shared = overlap(words.get(x.id)!, words.get(y.id)!);
			if (shared) out.push({ a, b, words: shared });
		}
	}
	return out.slice(0, 10);
}

export function projectToggles(records: HQRecord[]): { name: string; enabled: boolean; count: number }[] {
	const saved = new Map(
		(db.prepare('SELECT name, enabled FROM projects').all() as { name: string; enabled: number }[]).map((p) => [
			p.name,
			Boolean(p.enabled)
		])
	);
	const counts = new Map<string, number>();
	for (const r of records) counts.set(r.project, (counts.get(r.project) ?? 0) + 1);
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([name, count]) => ({
			name,
			count,
			enabled: saved.get(name) ?? (config.projects.length === 0 || config.projects.includes(name))
		}));
}

export function lastCatchup(): Catchup | null {
	return getMeta<Catchup>('last_catchup');
}
