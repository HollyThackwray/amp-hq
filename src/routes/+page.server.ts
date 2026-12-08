import { fail } from '@sveltejs/kit';
import { db, getMeta, setMeta } from '$lib/server/db';
import { config } from '$lib/server/config';
import { hasToken, postMessage, setArchived, threadURL } from '$lib/server/amp';
import { PROJECT_COLORS, lastCatchup, listRecords, projectToggles, suggestLinks } from '$lib/server/records';
import { demoCatchup, demoRecords, demoSuggestions, demoSync } from '$lib/server/demo';
import { refreshThread, syncOnce, syncStatus } from '$lib/server/sync';
import type { Actions, PageServerLoad } from './$types';

const DEMO_PROJECTS = [
	{ name: 'acme/web', enabled: true, count: 7, color: 0 },
	{ name: 'acme/docs', enabled: true, count: 2, color: 2 },
	{ name: 'acme/brand', enabled: true, count: 3, color: 5 }
];

export const load: PageServerLoad = () => {
	if (config.demo) {
		return {
			records: demoRecords(),
			projects: DEMO_PROJECTS,
			projectColors: PROJECT_COLORS,
			suggestions: demoSuggestions(),
			catchup: demoCatchup(),
			sync: demoSync(),
			configured: true,
			demo: true,
			timeZone: config.timeZone,
			activeDays: config.activeDays,
			needsOrder: []
		};
	}
	const records = listRecords();
	return {
		records,
		projects: projectToggles(records),
		projectColors: PROJECT_COLORS,
		suggestions: suggestLinks(records),
		catchup: lastCatchup(),
		sync: syncStatus(),
		configured: hasToken(),
		demo: false,
		timeZone: config.timeZone,
		activeDays: config.activeDays,
		needsOrder: getMeta<string[]>('needs_order') ?? []
	};
};

function field(data: FormData, name: string, max = 2000): string {
	return String(data.get(name) ?? '')
		.trim()
		.slice(0, max);
}

function threadExists(id: string): boolean {
	return Boolean(db.prepare('SELECT 1 FROM threads WHERE id = ?').get(id));
}

function demoGuard() {
	if (config.demo) return fail(403, { error: 'This is a demo, so nothing is saved or sent.' });
}

export const actions: Actions = {
	project: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const name = field(data, 'name', 300);
		const enabled = data.get('enabled') === '1' ? 1 : 0;
		db.prepare(
			'INSERT INTO projects (name, enabled) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled'
		).run(name, enabled);
	},

	projectColor: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const color = Number(data.get('color'));
		if (!Number.isInteger(color) || color < 0 || color >= PROJECT_COLORS) return fail(400, { error: 'Pick a colour from the list.' });
		db.prepare('UPDATE projects SET color = ? WHERE name = ?').run(color, field(data, 'name', 300));
	},

	order: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const ids = data.getAll('id').map(String).filter(threadExists).slice(0, 500);
		setMeta('needs_order', ids);
	},

	goal: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const id = field(data, 'id', 100);
		const goal = field(data, 'goal', 300);
		if (!goal) return fail(400, { error: 'A goal cannot be empty.' });
		const row = db.prepare('SELECT goal, goal_history FROM threads WHERE id = ?').get(id) as
			| { goal: string; goal_history: string }
			| undefined;
		if (!row) return fail(404, { error: 'Unknown thread.' });
		if (row.goal === goal) return;
		const history = [{ goal: row.goal, replacedAt: new Date().toISOString() }, ...JSON.parse(row.goal_history)];
		db.prepare('UPDATE threads SET goal = ?, goal_history = ? WHERE id = ?').run(
			goal,
			JSON.stringify(history.slice(0, 20)),
			id
		);
	},

	subgoal: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const id = field(data, 'id', 100);
		const text = field(data, 'text', 300);
		if (!text || !threadExists(id)) return fail(400, { error: 'Write the sub-goal first.' });
		db.prepare('INSERT INTO subgoals (thread_id, text) VALUES (?, ?)').run(id, text);
	},

	subgoalDone: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		db.prepare('UPDATE subgoals SET done = ? WHERE id = ?').run(
			data.get('done') === '1' ? 1 : 0,
			Number(data.get('subgoal'))
		);
	},

	subgoalDelete: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		db.prepare('DELETE FROM subgoals WHERE id = ?').run(Number(data.get('subgoal')));
	},

	done: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		db.prepare('UPDATE threads SET done = ? WHERE id = ?').run(data.get('done') === '1' ? 1 : 0, field(data, 'id', 100));
	},

	star: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		db.prepare('UPDATE threads SET starred = ? WHERE id = ?').run(data.get('starred') === '1' ? 1 : 0, field(data, 'id', 100));
	},

	parent: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const id = field(data, 'id', 100);
		const parent = field(data, 'parent', 100).match(/T-[0-9a-f-]{36}/i)?.[0] ?? null;
		if (parent === id) return fail(400, { error: 'A thread cannot be its own parent.' });
		if (parent && !threadExists(parent)) return fail(400, { error: 'That thread is not in the HQ yet.' });
		db.prepare('UPDATE threads SET manual_parent_id = ? WHERE id = ?').run(parent, id);
	},

	link: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const [a, b] = [field(data, 'a', 100), field(data, 'b', 100).match(/T-[0-9a-f-]{36}/i)?.[0] ?? ''].sort();
		const decision = field(data, 'decision', 20);
		if (!a || !b || a === b || !threadExists(a) || !threadExists(b)) {
			return fail(400, { error: 'Pick a thread that is in the HQ.' });
		}
		if (decision === 'remove') {
			db.prepare('DELETE FROM links WHERE a = ? AND b = ?').run(a, b);
			return;
		}
		const status = decision === 'decline' ? 'declined' : 'accepted';
		db.prepare(
			'INSERT INTO links (a, b, status) VALUES (?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET status = excluded.status'
		).run(a, b, status);
	},

	send: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const ids = data.getAll('id').map(String).filter(threadExists);
		const messages = data.getAll('message').map((m) => String(m).trim());
		if (data.get('confirmed') !== '1') return fail(400, { error: 'Confirm before sending.' });
		if (ids.length === 0 || ids.length !== messages.length || messages.some((m) => !m || m.length > 4000)) {
			return fail(400, { error: 'Nothing to send.' });
		}
		const [a, b] = [field(data, 'linkA', 100), field(data, 'linkB', 100)].sort();
		if (a && b && threadExists(a) && threadExists(b)) {
			db.prepare(
				`INSERT INTO links (a, b, status) VALUES (?, ?, 'accepted') ON CONFLICT (a, b) DO UPDATE SET status = 'accepted'`
			).run(a, b);
		}
		try {
			for (let i = 0; i < ids.length; i++) {
				await postMessage(ids[i], messages[i]);
				db.prepare('INSERT INTO sent (thread_id, message) VALUES (?, ?)').run(ids[i], messages[i]);
			}
		} catch (error) {
			return fail(502, { error: `Amp refused the message: ${error instanceof Error ? error.message : error}` });
		}
		return { sent: ids.length };
	},

	archive: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const id = field(data, 'id', 100);
		const archived = data.get('archived') !== '0';
		if (!threadExists(id)) return fail(404, { error: 'Unknown thread.' });
		if (data.get('confirmed') !== '1') return fail(400, { error: 'Confirm before archiving.' });
		try {
			await setArchived(id, archived);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (/permission-denied|^40[13]/.test(message)) {
				return fail(403, {
					error: `Amp doesn't let access keys ${archived ? 'archive' : 'unarchive'} threads, so do it in Amp. The HQ picks it up on its next sync.`,
					openURL: threadURL(id)
				});
			}
			return fail(502, { error: `Amp refused: ${message}` });
		}
		db.prepare('UPDATE threads SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id);
		if (!archived) await refreshThread({ id }).catch(() => undefined);
		return { archived: archived ? id : undefined };
	},

	refresh: async ({ request }) => {
		const blocked = demoGuard();
		if (blocked) return blocked;
		const data = await request.formData();
		const id = field(data, 'id', 100);
		if (id) await refreshThread({ id }).catch(() => undefined);
		else await syncOnce();
	}
};
