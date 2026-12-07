import { db, getMeta, setMeta } from './db';
import { config } from './config';
import {
	AmpError,
	getThread,
	hasToken,
	listMessages,
	listUserThreads,
	type AmpMessage,
	type AmpThread
} from './amp';
import { goalFromFirstMessage, messageText, nextActions, startedThreads, summaryFromAnswer } from './digest';

export interface Catchup {
	since: string;
	at: string;
	changed: number;
	created: number;
	finished: number;
	waiting: number;
	errors: number;
}

export interface SyncStatus {
	lastSyncedAt: string | null;
	lastError: string | null;
	running: boolean;
}

let running = false;
let lastError: string | null = null;

export function syncStatus(): SyncStatus {
	return { lastSyncedAt: getMeta<string>('last_synced_at'), lastError, running };
}

/** "owner/repo" from a repository URL, which is how the page groups threads into projects. */
export function projectName(thread: AmpThread): string {
	const url = thread.repositories?.[0]?.url;
	if (!url) return 'No repository';
	try {
		const path = new URL(url.replace(/^git@([^:]+):/, 'https://$1/')).pathname;
		return path.replace(/^\/+|\.git$|\/+$/g, '').replace(/^@/, '') || url;
	} catch {
		return url;
	}
}

interface Row {
	id: string;
	title: string;
	state: string;
	archived: number;
	goal: string;
	goal_history: string;
	first_user_text: string;
	last_assistant_text: string;
	msg_cursor: string | null;
	last_message_id: string | null;
	message_count: number;
	unread: number;
	done: number;
}

function row(id: string): Row | undefined {
	return db.prepare('SELECT * FROM threads WHERE id = ?').get(id) as Row | undefined;
}

/**
 * Reads only the messages after the last one seen. The cursor of the page that held the last
 * message is kept, so the next read starts at that page instead of the start of the thread.
 */
async function readNewMessages(id: string, cursor: string | null, lastID: string | null) {
	const fresh: AmpMessage[] = [];
	let pageCursor = cursor ?? undefined;
	let keptCursor = cursor;
	let seen = lastID === null;
	for (let page = 0; page < 50; page++) {
		const result = await listMessages(id, pageCursor);
		for (const message of result.messages) {
			if (seen) fresh.push(message);
			else if (message.messageID === lastID) seen = true;
		}
		if (result.messages.length > 0) keptCursor = pageCursor ?? null;
		if (!result.nextCursor) break;
		pageCursor = result.nextCursor;
	}
	// The remembered message is gone (edited or rewritten history): read the whole thread again.
	if (!seen && cursor !== null) return readNewMessages(id, null, null);
	return { fresh, cursor: keptCursor, reset: !seen };
}

/** Brings one thread's record up to date from Amp. Returns its state before and after. */
export async function refreshThread(listed: AmpThread): Promise<{ before?: string; after: string }> {
	const meta = await getThread(listed.id);
	const thread = { ...listed, ...meta };
	const old = row(thread.id);
	const { fresh, cursor, reset } = await readNewMessages(
		thread.id,
		old?.msg_cursor ?? null,
		old?.last_message_id ?? null
	);

	let firstUser = reset ? '' : (old?.first_user_text ?? '');
	let lastAssistant = old?.last_assistant_text ?? '';
	let lastUser = '';
	for (const message of fresh) {
		const text = messageText(message.content);
		if (!text.trim()) continue;
		if (message.role === 'user' && !firstUser) firstUser = text;
		if (message.role === 'user') lastUser = text;
		if (message.role === 'assistant') lastAssistant = text;
	}
	const lastID = fresh.at(-1)?.messageID ?? old?.last_message_id ?? null;

	const title = thread.title ?? old?.title ?? '';
	const state = thread.agentState?.state ?? 'idle';
	const archived = Boolean(thread.archived);
	const unread = Boolean(thread.unread);

	const started = startedThreads(fresh);
	const runsSubThreads =
		started.length > 0 || Boolean(db.prepare('SELECT 1 FROM threads WHERE parent_id = ? LIMIT 1').get(thread.id));

	let goal = old?.goal ?? '';
	let history: { goal: string; replacedAt: string }[] = JSON.parse(old?.goal_history ?? '[]');
	const fromFirst = goalFromFirstMessage(firstUser, title);
	if (!goal) goal = fromFirst;
	// A thread that runs sub-threads keeps its goal: new work there is a sub-goal, not a new goal.
	else if (lastUser && !runsSubThreads && looksLikeNewDirection(lastUser)) {
		const next = goalFromFirstMessage(lastUser, title);
		if (next && next !== goal) {
			history = [{ goal, replacedAt: new Date().toISOString() }, ...history].slice(0, 20);
			goal = next;
		}
	}

	const actions = nextActions({ state, unread, lastAssistantText: lastAssistant, archived });
	const parent = thread.parentThreadID ?? thread.mainThreadID ?? null;

	db.prepare(
		`INSERT INTO threads (id, title, project, parent_id, created_at, updated_at, archived, state, unread,
			message_count, msg_cursor, last_message_id, first_user_text, last_assistant_text, goal, goal_history,
			summary, next_actions)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET title = excluded.title, project = excluded.project,
			parent_id = excluded.parent_id, updated_at = excluded.updated_at, archived = excluded.archived,
			state = excluded.state, unread = excluded.unread, message_count = excluded.message_count,
			msg_cursor = excluded.msg_cursor, last_message_id = excluded.last_message_id,
			first_user_text = excluded.first_user_text, last_assistant_text = excluded.last_assistant_text,
			goal = excluded.goal, goal_history = excluded.goal_history, summary = excluded.summary,
			next_actions = excluded.next_actions`
	).run(
		thread.id,
		title,
		projectName(thread),
		parent,
		thread.createdAt ?? new Date().toISOString(),
		thread.updatedAt ?? new Date().toISOString(),
		archived ? 1 : 0,
		state,
		unread ? 1 : 0,
		thread.stats?.messageCount ?? 0,
		cursor,
		lastID,
		firstUser.slice(0, 4000),
		lastAssistant.slice(0, 30000),
		goal,
		JSON.stringify(history),
		summaryFromAnswer(lastAssistant) || (state === 'working' ? 'Working on it now.' : ''),
		JSON.stringify(actions)
	);
	await addStartedThreads(thread.id, started);
	return { before: old?.state, after: state };
}

/** Reads in the sub-threads a thread started that the HQ hasn't seen, such as archived ones. */
async function addStartedThreads(parent: string, ids: string[]): Promise<void> {
	for (const id of ids) {
		if (row(id)) continue;
		await refreshThread({ id, parentThreadID: parent }).catch((error) => {
			if (!(error instanceof AmpError && error.status === 404)) throw error;
		});
	}
}

/**
 * Once per database: reads the whole history of each recent thread for sub-threads it started,
 * because threads read before the HQ looked for them only have their new messages read.
 */
async function findEarlierSubThreads(): Promise<void> {
	if (getMeta<boolean>('scanned_started_threads')) return;
	const since = new Date(Date.now() - config.activeDays * 86_400_000).toISOString();
	const recent = db.prepare('SELECT id FROM threads WHERE updated_at >= ?').all(since) as { id: string }[];
	for (const { id } of recent) {
		const messages: AmpMessage[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < 50; page++) {
			const result = await listMessages(id, cursor);
			messages.push(...result.messages);
			if (!result.nextCursor) break;
			cursor = result.nextCursor;
		}
		await addStartedThreads(id, startedThreads(messages));
	}
	setMeta('scanned_started_threads', true);
}

/** A user message that starts new work rather than answering the agent. */
function looksLikeNewDirection(text: string): boolean {
	const clean = text.replace(/<[^>]+>/g, ' ').trim();
	if (clean.length < 60) return false;
	return /^(now|next|new task|instead|let'?s|change of plan|switch|forget|also build|build|create|implement|add|write|start)\b/i.test(
		clean
	);
}

/**
 * Pulls every thread updated since the last sync, newest first, and stops at the first one that
 * is older. The first run reads the last `activeDays` days. Runs at start (the overnight catch-up)
 * and then every `pollSeconds`.
 */
export async function syncOnce(): Promise<Catchup | null> {
	if (running || !hasToken()) return null;
	running = true;
	const startedAt = new Date().toISOString();
	const last = getMeta<string>('last_synced_at');
	const since = last ?? new Date(Date.now() - config.activeDays * 86_400_000).toISOString();
	// Agent state trails by about 10 seconds, so look back a little past the last sync.
	const cutoff = new Date(Date.parse(since) - 60_000).toISOString();
	const counts: Catchup = { since, at: startedAt, changed: 0, created: 0, finished: 0, waiting: 0, errors: 0 };
	try {
		let cursor: string | undefined;
		const seen = new Set<string>();
		outer: for (let page = 0; page < 100; page++) {
			const result = await listUserThreads(cursor);
			for (const thread of result.threads) {
				if ((thread.updatedAt ?? '') < cutoff) break outer;
				if (seen.has(thread.id)) continue;
				seen.add(thread.id);
				const isNew = !row(thread.id);
				try {
					const { before, after } = await refreshThread(thread);
					counts.changed++;
					if (isNew) counts.created++;
					if (after === 'idle' && before && before !== 'idle') counts.finished++;
					if (after === 'awaiting_approval') counts.waiting++;
					if (after === 'error') counts.errors++;
				} catch (error) {
					if (error instanceof AmpError && error.status === 404) continue;
					throw error;
				}
			}
			if (!result.nextCursor) break;
			cursor = result.nextCursor;
		}
		markArchived(seen, cutoff);
		// A first sync reads every thread from its first message, so it found them all already.
		if (last) await findEarlierSubThreads();
		else setMeta('scanned_started_threads', true);
		setMeta('last_synced_at', startedAt);
		lastError = null;
		return counts;
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
		console.error('sync failed:', lastError);
		return null;
	} finally {
		running = false;
	}
}

/**
 * The list leaves out archived threads, so a stored thread updated recently that no longer shows
 * up there was archived (or deleted): check it directly.
 */
function markArchived(seen: Set<string>, cutoff: string): void {
	const recent = db
		.prepare('SELECT id FROM threads WHERE archived = 0 AND updated_at >= ?')
		.all(cutoff) as { id: string }[];
	for (const { id } of recent) {
		if (seen.has(id)) continue;
		getThread(id)
			.then((t) => {
				if (t.archived) db.prepare('UPDATE threads SET archived = 1, next_actions = ? WHERE id = ?').run('[]', id);
			})
			.catch((error) => {
				if (error instanceof AmpError && error.status === 404) {
					db.prepare('UPDATE threads SET archived = 1 WHERE id = ?').run(id);
				}
			});
	}
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Catch up on what changed while the app was off, then keep checking. */
export function startSync(): void {
	if (timer) return;
	syncOnce().then((catchup) => {
		if (catchup) setMeta('last_catchup', catchup);
	});
	timer = setInterval(() => void syncOnce(), config.pollSeconds * 1000);
	timer.unref?.();
}
