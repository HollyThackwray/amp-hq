import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { env } from '$env/dynamic/private';

export type AgentState = 'working' | 'idle' | 'awaiting_approval' | 'error';

export interface AmpThread {
	id: string;
	title?: string;
	createdAt?: string;
	updatedAt?: string;
	archived?: boolean;
	agentState?: { state: AgentState; updatedAt?: string };
	stats?: { messageCount?: number; userMessageCount?: number; lastUserMessageAt?: string };
	unread?: boolean;
	mainThreadID?: string;
	parentThreadID?: string;
	repositories?: { url: string; dir?: string }[];
	subThreads?: AmpThread[];
}

export interface AmpMessage {
	messageID?: string;
	role: 'user' | 'assistant' | string;
	content: string | { type: string; text?: string }[];
	createdAt?: string;
	authorUserID?: string;
}

export class AmpError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
	}
}

/** Where people open a thread. Derived from the API base so tests can point both at a mock. */
export function threadURL(id: string): string {
	return `${new URL(apiBase()).origin}/threads/${id}`;
}

function apiBase(): string {
	return (env.AMP_API_URL?.trim() || 'https://ampcode.com/api/v2').replace(/\/$/, '');
}

export function hasToken(): boolean {
	return Boolean(env.HQ_AMP_TOKEN?.trim());
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
	const token = env.HQ_AMP_TOKEN?.trim();
	if (!token) throw new AmpError(401, 'HQ_AMP_TOKEN is not set');
	const response = await fetch(`${apiBase()}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token}`,
			accept: 'application/json',
			...(init.body ? { 'content-type': 'application/json' } : {})
		},
		signal: AbortSignal.timeout(30_000)
	});
	if (!response.ok) {
		const body = await response.text().catch(() => '');
		throw new AmpError(response.status, `${init.method ?? 'GET'} ${path}: ${response.status} ${body.slice(0, 300)}`);
	}
	return (await response.json()) as T;
}

function query(params: Record<string, string | number | undefined>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== '') search.set(key, String(value));
	}
	const text = search.toString();
	return text ? `?${text}` : '';
}

export function listUserThreads(cursor?: string) {
	return call<{ threads: AmpThread[]; nextCursor?: string }>(
		`/user/threads${query({ limit: 100, cursor })}`
	);
}

export function getThread(id: string) {
	return call<AmpThread>(`/threads/${encodeURIComponent(id)}/metadata`);
}

export function listMessages(id: string, cursor?: string) {
	return call<{ messages: AmpMessage[]; nextCursor?: string }>(
		`/threads/${encodeURIComponent(id)}/messages${query({ limit: 100, cursor })}`
	);
}

/**
 * Amp's API archives threads only for OAuth apps with a scope access keys can't get, so this runs
 * the Amp CLI, which every Box has, signed in with the same key.
 */
export async function setArchived(id: string, archived: boolean) {
	const token = env.HQ_AMP_TOKEN?.trim();
	if (!token) throw new AmpError(401, 'HQ_AMP_TOKEN is not set');
	const args = ['threads', 'archive', ...(archived ? [] : ['--unarchive']), id];
	try {
		await promisify(execFile)(env.HQ_AMP_CLI || 'amp', args, {
			env: {
				...process.env,
				PATH: `${process.env.PATH ?? ''}:${homedir()}/.amp/bin`,
				AMP_API_KEY: token,
				AMP_URL: new URL(apiBase()).origin
			},
			timeout: 60_000
		});
	} catch (error) {
		const detail = (error as { stderr?: string }).stderr?.trim() || (error as Error).message;
		throw new AmpError(502, detail.slice(0, 300));
	}
}

export function postMessage(id: string, message: string) {
	return call<{ messageID?: string }>(`/threads/${encodeURIComponent(id)}/messages`, {
		method: 'POST',
		body: JSON.stringify({ message })
	});
}
