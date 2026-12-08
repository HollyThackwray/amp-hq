import type { HQRecord, Suggestion } from './records';
import type { Catchup, SyncStatus } from './sync';

const DAY = 86_400_000;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function record(partial: Partial<HQRecord> & Pick<HQRecord, 'id' | 'title' | 'project' | 'status'>): HQRecord {
	const created = partial.created_at ?? hoursAgo(72);
	return {
		source: 'amp',
		url: `https://ampcode.com/threads/${partial.id}`,
		parent: null,
		goal: '',
		goal_history: [],
		summary: '',
		answer: [],
		next_actions: [],
		links: [],
		created_at: created,
		updated_at: partial.updated_at ?? created,
		subgoals: [],
		unread: false,
		archived: false,
		starred: false,
		space: null,
		...partial
	};
}

/** A fictional account, so the demo can be shared without anyone's real threads. */
export function demoRecords(): HQRecord[] {
	const launch = record({
		id: 'T-00000000-0000-4000-8000-000000000010',
		title: 'Launch',
		project: 'acme/web',
		status: 'idle',
		space: 'Launch',
		goal: 'Ship the spring release of the shop.',
		summary: 'The release is on track. Checkout and the receipt email are the two open pieces.',
		answer: ['The release is on track. Checkout and the receipt email are the two open pieces.'],
		created_at: hoursAgo(20 * 24),
		updated_at: hoursAgo(6)
	});
	const checkout = record({
		id: 'T-00000000-0000-4000-8000-000000000011',
		title: 'Checkout redesign',
		project: 'acme/web',
		parent: launch.id,
		status: 'needs_you',
		starred: true,
		goal: 'Show payment errors under the card field, not in a banner.',
		goal_history: [{ goal: 'Redesign the checkout page.', replacedAt: hoursAgo(9 * 24) }],
		summary: 'Payment errors now sit under the card field, and the tests pass.',
		answer: [
			'Payment errors now sit under the card field, and the tests pass.',
			'The old banner is gone. A failed payment keeps the form filled in, so the customer only fixes the card.',
			'Shall I deploy it to staging?'
		],
		next_actions: [
			{ text: 'Answer: Shall I deploy it to staging?' },
			{ text: 'Deploy it to staging', send: 'Deploy it to staging' },
			{ text: 'Add a test for a declined card', send: 'Add a test for a declined card' }
		],
		subgoals: [
			{ id: 1, text: 'Move the error under the field', done: true },
			{ id: 2, text: 'Keep the form filled in after a failure', done: true },
			{ id: 3, text: 'Write the declined-card test', done: false }
		],
		created_at: hoursAgo(10 * 24),
		updated_at: hoursAgo(2)
	});
	const payments = record({
		id: 'T-00000000-0000-4000-8000-000000000014',
		title: 'Payment provider',
		project: 'acme/web',
		parent: checkout.id,
		status: 'idle',
		goal: 'Switch the checkout to the new payment provider.',
		summary: 'The new provider is live, and the old one still takes refunds.',
		answer: ['The new provider is live, and the old one still takes refunds.'],
		created_at: hoursAgo(7 * 24),
		updated_at: hoursAgo(3 * 24)
	});
	const receipts = record({
		id: 'T-00000000-0000-4000-8000-000000000012',
		title: 'Receipt email',
		project: 'acme/web',
		parent: checkout.id,
		status: 'working',
		goal: 'Send a receipt email the moment an order is paid.',
		summary: 'Working on it now.',
		created_at: hoursAgo(4 * 24),
		updated_at: hoursAgo(0.2)
	});
	const tax = record({
		id: 'T-00000000-0000-4000-8000-000000000015',
		title: 'Tax on the receipt',
		project: 'acme/web',
		parent: 'T-00000000-0000-4000-8000-000000000012',
		status: 'needs_you',
		goal: 'Show the tax on the receipt, split by rate.',
		summary: 'The tax lines are on the receipt. One rate is still a guess.',
		answer: ['The tax lines are on the receipt.', 'The reduced rate is a guess until finance confirms it. Shall I leave it marked as a guess?'],
		next_actions: [{ text: 'Answer: Shall I leave it marked as a guess?' }],
		created_at: hoursAgo(3 * 24),
		updated_at: hoursAgo(8)
	});
	const pricing = record({
		id: 'T-00000000-0000-4000-8000-000000000013',
		title: 'Pricing page',
		project: 'acme/web',
		parent: checkout.id,
		status: 'idle',
		goal: 'Rewrite the pricing page so the plans compare in one table.',
		summary: 'The pricing table is live, with the annual discount shown per plan.',
		answer: ['The pricing table is live, with the annual discount shown per plan.'],
		created_at: hoursAgo(6 * 24),
		updated_at: hoursAgo(4 * 24 + 4)
	});

	const handbook = record({
		id: 'T-00000000-0000-4000-8000-000000000020',
		title: 'Handbook',
		project: 'acme/docs',
		status: 'idle',
		space: 'Handbook',
		goal: 'Rewrite the staff handbook so a new hire can follow it alone.',
		summary: 'The outline is agreed. The onboarding chapter is the one still open.',
		answer: ['The outline is agreed. The onboarding chapter is the one still open.'],
		created_at: hoursAgo(30 * 24),
		updated_at: hoursAgo(26)
	});
	const onboarding = record({
		id: 'T-00000000-0000-4000-8000-000000000021',
		title: 'Onboarding chapter',
		project: 'acme/docs',
		parent: handbook.id,
		status: 'needs_you',
		goal: 'Write the first-week chapter for a new hire.',
		summary: 'The draft covers day one to day five, and it ends on an open question.',
		answer: [
			'The draft covers day one to day five.',
			'Day one is the laptop and the accounts. Day five is the first small task, shipped.',
			'Shall I add a checklist at the end of each day?'
		],
		next_actions: [{ text: 'Answer: Shall I add a checklist at the end of each day?' }],
		created_at: hoursAgo(8 * 24),
		updated_at: hoursAgo(5)
	});

	const search = record({
		id: 'T-00000000-0000-4000-8000-000000000030',
		title: 'Search index',
		project: 'acme/web',
		status: 'error',
		goal: 'Rebuild the search index so new products show up within a minute.',
		summary: 'The rebuild stopped halfway, and the index is missing everything added this week.',
		answer: ['The rebuild stopped halfway, and the index is missing everything added this week.'],
		next_actions: [{ text: 'Open the thread, read the error and retry', send: 'Retry the last step.' }],
		created_at: hoursAgo(3 * 24),
		updated_at: hoursAgo(1)
	});
	const colours = record({
		id: 'T-00000000-0000-4000-8000-000000000031',
		title: 'Colour palette',
		project: 'acme/brand',
		status: 'idle',
		goal: 'Pick the eight colours the site uses, and name each one.',
		summary: 'The palette is chosen. Each colour has a name and a use.',
		answer: ['The palette is chosen. Each colour has a name and a use.'],
		created_at: hoursAgo(12 * 24),
		updated_at: hoursAgo(11 * 24)
	});
	const newsletter = record({
		id: 'T-00000000-0000-4000-8000-000000000032',
		title: 'Newsletter signup',
		project: 'acme/brand',
		status: 'idle',
		goal: 'Let people sign up for the monthly letter from the footer.',
		summary: 'The form is in the footer, and a signup lands in the list within a minute.',
		answer: ['The form is in the footer, and a signup lands in the list within a minute.'],
		created_at: hoursAgo(9 * 24),
		updated_at: hoursAgo(7 * 24)
	});
	const icons = record({
		id: 'T-00000000-0000-4000-8000-000000000033',
		title: 'Icon set',
		project: 'acme/brand',
		status: 'needs_you',
		goal: 'Draw the twelve icons the site is missing.',
		summary: 'Eleven icons are drawn. The last one, the receipt, needs a decision.',
		answer: ['Eleven icons are drawn.', 'Shall I draw the receipt as a folded page, or as a till roll?'],
		next_actions: [{ text: 'Answer: Shall I draw the receipt as a folded page, or as a till roll?' }],
		created_at: hoursAgo(5 * 24),
		updated_at: hoursAgo(4 * 24 + 2)
	});

	return [launch, checkout, payments, receipts, tax, pricing, handbook, onboarding, search, colours, newsletter, icons];
}

export function demoSuggestions(): Suggestion[] {
	return [{ a: 'T-00000000-0000-4000-8000-000000000032', b: 'T-00000000-0000-4000-8000-000000000033', words: ['footer', 'signup'] }];
}

export function demoCatchup(): Catchup {
	return {
		since: hoursAgo(14),
		at: hoursAgo(2),
		changed: 4,
		created: 1,
		finished: 1,
		waiting: 0,
		errors: 0
	};
}

export function demoSync(): SyncStatus {
	return { lastSyncedAt: hoursAgo(0.05), lastError: null, running: false };
}
