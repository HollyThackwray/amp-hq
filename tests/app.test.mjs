// Boots the production build (`pnpm build` runs first via `pnpm test`) against a mocked Amp API.
// Plain JavaScript so svelte-check does not need the build output to exist.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Server } from '../.svelte-kit/output/server/index.js';
import { manifest } from '../.svelte-kit/output/server/manifest.js';

const origin = 'https://hq.example.test';
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

// The mocked Amp account: a Space with a child thread, and a thread in another project.
const amp = {
	threads: {
		'T-00000000-0000-4000-8000-000000000001': {
			title: 'Space: product work',
			updatedAt: iso(30),
			createdAt: iso(3000),
			agentState: { state: 'idle' },
			repositories: [{ url: 'https://github.com/acme/web' }],
			messages: [
				{ messageID: 'm1', role: 'user', content: [{ type: 'text', text: 'Coordinate the product work in this order: 1. checkout 2. billing' }] },
				{
					messageID: 'm1a',
					role: 'assistant',
					content: [{ type: 'tool_use', id: 'TU-1', name: 'create_thread', input: { title: 'Billing export' } }]
				},
				{
					messageID: 'm1b',
					role: 'user',
					content: [
						{
							type: 'tool_result',
							toolUseID: 'TU-1',
							run: { status: 'done', result: { message: 'Created thread T-00000000-0000-4000-8000-000000000004 without a project.' } }
						}
					]
				},
				{
					messageID: 'm1c',
					role: 'user',
					content: [{ type: 'text', text: 'Now build the billing export page with a PDF download for every customer invoice.' }]
				},
				{
					messageID: 'm2',
					role: 'assistant',
					content: [{ type: 'text', text: 'Started the checkout thread, with two parts:\n\n- layout\n- errors\n\nShall I start billing too?' }]
				}
			]
		},
		'T-00000000-0000-4000-8000-000000000002': {
			title: 'Checkout redesign',
			updatedAt: iso(10),
			createdAt: iso(600),
			parentThreadID: 'T-00000000-0000-4000-8000-000000000001',
			agentState: { state: 'idle' },
			repositories: [{ url: 'https://github.com/acme/web.git' }],
			messages: [
				{ messageID: 'c1', role: 'user', content: 'Redesign the checkout page so payment errors show inline.' },
				{
					messageID: 'c2',
					role: 'assistant',
					content: [
						{
							type: 'text',
							text: 'Payment errors now show **inline** under the card field.\n\nMore detail here.\n\n<suggested-replies>\n**Deploy it** to staging\nAdd a test\n</suggested-replies>'
						}
					]
				}
			]
		},
		'T-00000000-0000-4000-8000-000000000003': {
			title: 'Docs typo',
			updatedAt: iso(5),
			createdAt: iso(60),
			agentState: { state: 'awaiting_approval' },
			repositories: [{ url: 'git@github.com:acme/docs.git' }],
			messages: [{ messageID: 'd1', role: 'user', content: 'Fix the typo for Sam (@user_01ABCDEF) on the pricing page.' }]
		},
		'T-00000000-0000-4000-8000-000000000004': {
			title: 'Billing export',
			updatedAt: iso(20 * 1440),
			createdAt: iso(21 * 1440),
			archived: true,
			agentState: { state: 'idle' },
			repositories: [{ url: 'https://github.com/acme/web' }],
			messages: [
				{ messageID: 'b1', role: 'user', content: 'Add a CSV export of invoices to the billing page.' },
				{ messageID: 'b2', role: 'assistant', content: 'The CSV export is live on the billing page.' }
			]
		},
		'T-00000000-0000-4000-8000-000000000005': {
			title: 'Launch',
			updatedAt: iso(120),
			createdAt: iso(6000),
			agentState: { state: 'idle' },
			repositories: [{ url: 'https://github.com/acme/web' }],
			messages: [
				{ messageID: 's1', role: 'user', content: 'The user just created this Space, named "Launch", for acme/web. This setup message is not shown to them.' },
				{ messageID: 's2', role: 'assistant', content: 'Welcome to the Launch Space.' }
			]
		},
		'T-00000000-0000-4000-8000-000000000006': {
			title: 'Pricing page',
			updatedAt: iso(3.2 * 1440),
			createdAt: iso(5 * 1440),
			parentThreadID: 'T-00000000-0000-4000-8000-000000000005',
			agentState: { state: 'idle' },
			repositories: [{ url: 'https://github.com/acme/web' }],
			messages: [
				{ messageID: 'p1', role: 'user', content: 'Write the new pricing page.' },
				{ messageID: 'p2', role: 'assistant', content: 'The pricing page draft is ready.' }
			]
		}
	},
	calls: [],
	posted: [],
	archived: []
};

globalThis.fetch = async (input, init = {}) => {
	const url = new URL(String(input instanceof Request ? input.url : input));
	const path = url.pathname.replace('/api/v2', '');
	amp.calls.push(`${init.method ?? 'GET'} ${path}${url.search}`);
	assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
	if (path === '/api/internal' && url.search === '?archiveThread') {
		if (amp.scopedKey) {
			return Response.json({ ok: false, error: { code: 'permission-denied', message: 'Scoped user credentials cannot call internal API methods' } });
		}
		amp.archived.push(JSON.parse(init.body));
		return Response.json({ ok: true, result: {} });
	}
	if (amp.plainText) return new Response(amp.plainText, { headers: { 'content-type': 'text/plain' } });
	if (path === '/user/threads') {
		const threads = Object.entries(amp.threads)
			.filter(([, t]) => !t.archived)
			.map(([id, t]) => ({ id, ...t, messages: undefined }))
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return Response.json({ threads });
	}
	const match = path.match(/^\/threads\/(T-[\w-]+)\/(metadata|messages)$/);
	const thread = match && amp.threads[match[1]];
	if (!thread) return new Response('not found', { status: 404 });
	if (match[2] === 'metadata') return Response.json({ id: match[1], ...thread, messages: undefined });
	if (init.method === 'POST') {
		amp.posted.push({ id: match[1], ...JSON.parse(init.body) });
		return Response.json({ messageID: 'new' }, { status: 202 });
	}
	return Response.json({ messages: thread.messages });
};

const server = new Server(manifest);
await server.init({
	env: {
		NODE_ENV: 'production',
		DATABASE_PATH: ':memory:',
		HQ_AMP_TOKEN: 'test-token',
		HQ_SYNC: 'off',
		HQ_CONFIG: JSON.stringify({ app: { timeZone: 'Europe/Berlin', projects: ['acme/web'], theme: 'Reibey Red' } })
	}
});

function request(path, options = {}) {
	const headers = new Headers(options.headers);
	if (!headers.has('accept')) headers.set('accept', 'text/html');
	if (options.method === 'POST') headers.set('origin', origin);
	return server.respond(new Request(`${origin}${path}`, { ...options, headers }), {
		getClientAddress: () => '127.0.0.1'
	});
}

function post(action, fields) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		for (const v of [].concat(value)) body.append(key, v);
	}
	return request(`/?/${action}`, { method: 'POST', body });
}

const records = async () => (await (await request('/records.json')).json()).records;
const byTitle = async (title) => (await records()).find((r) => r.title === title);

test('first sync builds records with project, parent, goal, summary and next actions', async () => {
	await post('refresh', {});
	const checkout = await byTitle('Checkout redesign');
	assert.equal(checkout.project, 'acme/web');
	assert.equal(checkout.parent, 'T-00000000-0000-4000-8000-000000000001');
	assert.equal(checkout.goal, 'Redesign the checkout page so payment errors show inline.');
	assert.equal(checkout.summary, 'Payment errors now show inline under the card field.');
	assert.deepEqual(
		checkout.answer,
		['Payment errors now show inline under the card field.', 'More detail here.'],
		'the panel gets the whole answer, without the suggested replies'
	);
	assert.deepEqual(
		checkout.next_actions.map((a) => a.send),
		['Deploy it to staging', 'Add a test']
	);
	assert.equal(checkout.status, 'idle');

	const space = await byTitle('Space: product work');
	assert.equal(space.status, 'needs_you', 'an open question in the last answer needs the user');
	assert.equal(space.next_actions[0].text, 'Answer: Shall I start billing too?');
	assert.equal(space.summary, 'Started the checkout thread, with two parts.', 'a summary never ends on a colon');
	assert.equal(space.goal, 'Coordinate the product work in this order.', 'a numbered list does not end the goal at "1."');
	assert.deepEqual(space.goal_history, [], 'new work in a thread that runs sub-threads does not replace its goal');

	const exported = await byTitle('Billing export');
	assert.ok(exported, 'an archived sub-thread the Space started shows up, though the thread list leaves it out');
	assert.equal(exported.parent, 'T-00000000-0000-4000-8000-000000000001');
	assert.equal(exported.status, 'done');
	assert.equal(exported.summary, 'The CSV export is live on the billing page.');

	const docs = await byTitle('Docs typo');
	assert.equal(docs.project, 'acme/docs', 'SSH remotes map to owner/repo');
	assert.equal(docs.status, 'needs_you');
	assert.equal(docs.goal, 'Fix the typo for Sam on the pricing page.', 'mentions leave no empty brackets');
});

test('a second sync reads only threads changed since the last one, and only new messages', async () => {
	amp.calls.length = 0;
	await post('refresh', {});
	assert.ok(!amp.calls.some((c) => c.includes('/messages')), 'nothing changed, so no messages are read');

	const checkout = amp.threads['T-00000000-0000-4000-8000-000000000002'];
	checkout.updatedAt = new Date(Date.now() + 120_000).toISOString();
	checkout.messages.push(
		{ messageID: 'c3', role: 'user', content: 'Deploy it to staging' },
		{ messageID: 'c4', role: 'assistant', content: 'Deployed to staging. It is live at the staging URL.' }
	);
	amp.calls.length = 0;
	await post('refresh', {});
	const reads = amp.calls.filter((c) => c.includes('/messages'));
	assert.deepEqual(reads, ['GET /threads/T-00000000-0000-4000-8000-000000000002/messages?limit=100']);
	const record = await byTitle('Checkout redesign');
	assert.equal(record.summary, 'Deployed to staging. It is live at the staging URL.');
	assert.equal(record.goal, 'Redesign the checkout page so payment errors show inline.', 'a reply is not a new goal');
});

test('the page shows switched-on projects only, and toggles persist', async () => {
	const markup = async () => (await (await request('/')).text()).split('<script>')[0];
	let html = await markup();
	assert.match(html, /Coordinate the product work/);
	assert.doesNotMatch(html, /Docs typo/, 'acme/docs is not in the configured projects');
	await post('project', { name: 'acme/docs', enabled: '1' });
	html = await markup();
	assert.match(html, /Docs typo/);
});

test('each project gets its own colour, and a colour the user picks sticks', async () => {
	const colourOf = async (name) =>
		(await (await request('/')).text()).match(new RegExp(`project-row[^"]*" style="--project: var\\(--project-(\\d)\\)">[\\s\\S]{0,400}?${name}<`))?.[1];
	const web = await colourOf('acme/web');
	const docs = await colourOf('acme/docs');
	assert.ok(web !== undefined && docs !== undefined);
	assert.notEqual(web, docs, 'two projects start with different colours');
	assert.equal((await post('projectColor', { name: 'acme/docs', color: '9' })).status, 400, 'only palette colours');
	await post('projectColor', { name: 'acme/docs', color: '5' });
	assert.equal(await colourOf('acme/docs'), '5');
	assert.equal(await colourOf('acme/web'), web, 'another project keeps its colour');
});

test('the page takes its colour palette from the config, written as Amp names it', async () => {
	const html = await (await request('/')).text();
	assert.match(html, /<html lang="en" data-theme="reibey-red">/);
});

test('a starred goal moves to the full-width list at the top of Goals, and a sync keeps the star', async () => {
	const id = 'T-00000000-0000-4000-8000-000000000001';
	const starredSection = async () => (await (await request('/')).text()).split('aria-label="Starred goals"')[1]?.split('class="grid goals')[0] ?? '';
	assert.equal(await starredSection(), '', 'nothing is starred yet');

	await post('star', { id, starred: '1' });
	assert.equal((await byTitle('Space: product work')).starred, true);
	let section = await starredSection();
	assert.match(section, /Coordinate the product work/);
	assert.match(section, /Sub-thread started/, 'the timeline lists the child thread as a key event');
	assert.doesNotMatch(section, /Docs typo/);

	amp.threads[id].updatedAt = new Date(Date.now() + 240_000).toISOString();
	await post('refresh', {});
	assert.equal((await byTitle('Space: product work')).starred, true, 'a sync does not clear the star');

	await post('star', { id, starred: '0' });
	assert.equal(await starredSection(), '');
});

test('the Needs you order the user drags sticks, and a thread that newly needs you goes first', async () => {
	const order = async () => [...(await (await request('/')).text()).matchAll(/data-need="([^"]+)"/g)].map((m) => m[1]);
	const reversed = (await order()).reverse();
	assert.ok(reversed.length >= 2, 'at least two threads need you');
	await post('order', { id: reversed });
	assert.deepEqual(await order(), reversed);

	await post('order', { id: reversed.slice(0, -1) });
	assert.deepEqual(await order(), [reversed.at(-1), ...reversed.slice(0, -1)]);
});

test('when Amp answers in plain text, the page says what Amp said and HQ changes still save', async () => {
	amp.plainText = 'Machine access denied';
	try {
		const id = 'T-00000000-0000-4000-8000-000000000002';
		assert.equal((await post('refresh', {})).status, 200);
		assert.match(await (await request('/')).text(), /The last sync failed: [^<]*Machine access denied/);
		await post('done', { id, done: '1' });
		assert.equal((await byTitle('Checkout redesign')).status, 'done');
		await post('done', { id, done: '0' });
	} finally {
		amp.plainText = undefined;
		await post('refresh', {});
	}
});

const page = async () => (await (await request('/')).text()).split('<script>')[0];
const between = (html, start, end) => html.split(start)[1]?.split(end)[0] ?? '';

test('goals group under the Space they belong to, and threads outside a Space get their own group', async () => {
	const html = await page();
	const launch = between(html, 'aria-label="Space: Launch"', 'aria-label="Not in a Space"');
	assert.match(launch, /Pricing page/, 'a thread in a Space shows under it');
	assert.doesNotMatch(launch, /Coordinate the product work/);
	const outside = between(html, 'aria-label="Not in a Space"', 'aria-label="Quiet threads"');
	assert.match(outside, /Coordinate the product work/);
	assert.doesNotMatch(outside, /Pricing page/);
});

test('open threads quiet for 3 or more days are listed with a link to Amp and a way to send the next step', async () => {
	const quiet = between(await page(), 'aria-label="Quiet threads"', '</ul>');
	assert.match(quiet, /Pricing page/);
	assert.match(quiet, /href="https:\/\/ampcode\.com\/threads\/T-00000000-0000-4000-8000-000000000006"/);
	assert.match(quiet, /Send next step/);
	assert.doesNotMatch(quiet, /Checkout redesign/, 'a thread active today is not quiet');
	assert.doesNotMatch(quiet, /Billing export/, 'an archived thread is not quiet');
});

test('the morning brief lists what finished, what needs you and what went quiet, and says schedules are left out', async () => {
	const brief = between(await page(), 'aria-label="Morning brief"', 'aria-label="At a glance"');
	assert.match(between(brief, 'Finished', 'Needs you'), /Checkout redesign/);
	assert.match(between(brief, 'Needs you', 'Went quiet'), /Space: product work/);
	assert.match(between(brief, 'Went quiet', 'Schedules'), /Pricing page/);
	assert.match(brief, /Schedules/);
});

test('editing a goal keeps the old one in its history', async () => {
	const id = 'T-00000000-0000-4000-8000-000000000002';
	await post('goal', { id, goal: 'Ship the new checkout' });
	const record = await byTitle('Checkout redesign');
	assert.equal(record.goal, 'Ship the new checkout');
	assert.equal(record.goal_history[0].goal, 'Redesign the checkout page so payment errors show inline.');
});

test('sending needs the confirm flag, and declining sends nothing', async () => {
	const id = 'T-00000000-0000-4000-8000-000000000002';
	const refused = await post('send', { id, message: 'Add a test' });
	assert.equal(refused.status, 400);
	assert.equal(amp.posted.length, 0);
	await post('send', { id, message: 'Add a test', confirmed: '1' });
	assert.deepEqual(amp.posted, [{ id, message: 'Add a test' }]);
});

test('archiving needs the confirm flag, archives in Amp with the key, and undo unarchives', async () => {
	const id = 'T-00000000-0000-4000-8000-000000000003';
	assert.equal((await post('archive', { id })).status, 400);
	assert.equal(amp.archived.length, 0, 'nothing reaches Amp before confirming');

	await post('archive', { id, confirmed: '1' });
	assert.deepEqual(amp.archived.at(-1), { method: 'archiveThread', params: { thread: id, archived: true } });
	let docs = await byTitle('Docs typo');
	assert.equal(docs.archived, true);
	assert.equal(docs.status, 'done');
	assert.deepEqual(docs.next_actions, []);

	await post('archive', { id, archived: '0', confirmed: '1' });
	assert.deepEqual(amp.archived.at(-1).params, { thread: id, archived: false });
	docs = await byTitle('Docs typo');
	assert.equal(docs.archived, false);
	assert.equal(docs.status, 'needs_you');

	amp.scopedKey = true;
	const refused = await post('archive', { id, confirmed: '1' });
	amp.scopedKey = false;
	assert.equal(refused.status, 403);
	assert.match(await refused.text(), /Open the thread in Amp/, 'a key Amp refuses sends the user to Amp instead');
	assert.equal((await byTitle('Docs typo')).archived, false, 'a refused archive changes nothing here');
});

test('link and tell both saves the link and posts one note to each thread', async () => {
	amp.posted.length = 0;
	const a = 'T-00000000-0000-4000-8000-000000000002';
	const b = 'T-00000000-0000-4000-8000-000000000003';
	await post('send', { id: [a, b], message: ['note for a', 'note for b'], linkA: a, linkB: b, confirmed: '1' });
	assert.equal(amp.posted.length, 2);
	assert.deepEqual((await byTitle('Checkout redesign')).links, [b]);
});
