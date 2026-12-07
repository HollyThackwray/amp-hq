<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Rec = (typeof data.records)[number];

	const STATUS_LABEL: Record<string, string> = {
		working: 'Working',
		needs_you: 'Needs you',
		error: 'Error',
		idle: 'Idle',
		done: 'Done'
	};

	let enabled = $derived(new Set(data.projects.filter((p) => p.enabled).map((p) => p.name)));
	let visible = $derived(data.records.filter((r) => enabled.has(r.project)));
	let byID = $derived(new Map(data.records.map((r) => [r.id, r])));
	let visibleIDs = $derived(new Set(visible.map((r) => r.id)));
	let children = $derived.by(() => {
		const map = new Map<string, Rec[]>();
		for (const r of visible) {
			if (!r.parent || !visibleIDs.has(r.parent)) continue;
			map.set(r.parent, [...(map.get(r.parent) ?? []), r]);
		}
		return map;
	});
	let roots = $derived(visible.filter((r) => !r.parent || !visibleIDs.has(r.parent)));
	let needsYou = $derived(visible.filter((r) => r.status === 'needs_you' || r.status === 'error'));
	let suggestions = $derived(data.suggestions.filter((s) => visibleIDs.has(s.a) && visibleIDs.has(s.b)));

	let expanded = $state(new Set<string>());
	let openID = $state<string | null>(null);
	let open = $derived(openID ? byID.get(openID) : undefined);
	let pending = $state<{
		ids: string[];
		messages: string[];
		linkA?: string;
		linkB?: string;
		label: string;
	} | null>(null);
	let dialog = $state<HTMLDialogElement>();
	let confirmDialog = $state<HTMLDialogElement>();

	function toggle(id: string) {
		const next = new Set(expanded);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		expanded = next;
	}

	function show(id: string) {
		openID = id;
		if (!dialog?.open) dialog?.showModal();
	}

	function askSend(p: NonNullable<typeof pending>) {
		pending = p;
		confirmDialog?.showModal();
	}

	function fmt(iso: string) {
		return new Intl.DateTimeFormat('en-GB', {
			timeZone: data.timeZone,
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		}).format(new Date(iso));
	}

	function day(ms: number) {
		return new Intl.DateTimeFormat('en-GB', { timeZone: data.timeZone, day: 'numeric', month: 'short' }).format(
			new Date(ms)
		);
	}

	function ago(iso: string) {
		const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
		if (minutes < 1) return 'just now';
		if (minutes < 60) return `${minutes}m ago`;
		const hours = Math.round(minutes / 60);
		if (hours < 48) return `${hours}h ago`;
		return `${Math.round(hours / 24)}d ago`;
	}

	function linkNote(to: Rec) {
		return `Note from my HQ: "${to.title}" (${to.url}) overlaps with this thread. Its goal: ${to.goal} Keep it in mind and coordinate if your work touches the same code.`;
	}

	const DAY = 86_400_000;
	const now = Date.now();
	let start = $derived(now - data.activeDays * DAY);
	let rows = $derived.by(() => {
		const out: { thread: Rec; depth: number }[] = [];
		const walk = (r: Rec, depth: number) => {
			out.push({ thread: r, depth });
			for (const kid of children.get(r.id) ?? []) walk(kid, depth + 1);
		};
		for (const r of roots) walk(r, 0);
		return out;
	});
	function x(iso: string) {
		return Math.max(0, Math.min(100, ((Date.parse(iso) - start) / (now - start)) * 100));
	}
	let ticks = $derived(
		Array.from({ length: 5 }, (_, i) => start + (i * (now - start)) / 4)
	);
</script>

<svelte:head><title>AMP HQ</title></svelte:head>

<main>
	<header class="top">
		<div class="title">
			<h1>AMP HQ</h1>
			<p class="muted small sync">
				{#if data.sync.running}Syncing now{:else if data.sync.lastSyncedAt}Synced {ago(data.sync.lastSyncedAt)}{:else}Not synced yet{/if}
			</p>
			<form method="POST" action="?/refresh" use:enhance>
				<button class="btn secondary">Sync now</button>
			</form>
		</div>

		{#if !data.configured}
			<p class="notice">No Amp access key yet. Store it as the <code>HQ_AMP_TOKEN</code> secret (see the README), then deploy again.</p>
		{:else if data.sync.lastError}
			<p class="notice">The last sync failed: {data.sync.lastError}</p>
		{/if}

		<div class="stats">
			<div class="card stat" class:hot={needsYou.length > 0}>
				<strong>{needsYou.length}</strong><span>need you</span>
			</div>
			<div class="card stat">
				<strong>{visible.filter((r) => r.status === 'working').length}</strong><span>working</span>
			</div>
			{#if data.catchup}
				<div class="card stat catchup">
					<span class="muted small">Since {fmt(data.catchup.since)}</span>
					<span>
						{data.catchup.changed} changed, {data.catchup.created} new, {data.catchup.finished} finished,
						{data.catchup.waiting} waiting for you, {data.catchup.errors}
						{data.catchup.errors === 1 ? 'error' : 'errors'}
					</span>
				</div>
			{/if}
		</div>

		{#if data.projects.length}
			<nav class="projects" aria-label="Projects">
				{#each data.projects as project (project.name)}
					<form method="POST" action="?/project" use:enhance>
						<input type="hidden" name="name" value={project.name} />
						<input type="hidden" name="enabled" value={project.enabled ? '0' : '1'} />
						<button class="chip" class:on={project.enabled} aria-pressed={project.enabled}>
							{project.name} <span class="count">{project.count}</span>
						</button>
					</form>
				{/each}
			</nav>
		{/if}
	</header>

	{#if form?.error}<p class="notice">{form.error}</p>{/if}
	{#if form?.sent}<p class="notice ok">Sent to {form.sent} {form.sent === 1 ? 'thread' : 'threads'}.</p>{/if}

	{#if needsYou.length > 0}
		<section>
			<h2>Needs you</h2>
			<ul class="card list">
				{#each needsYou as r (r.id)}
					<li>
						<button class="row-btn" onclick={() => show(r.id)}>
							<span class="dot {r.status}" aria-hidden="true"></span>
							<span class="row-text">
								<span class="strong">{r.title}</span>
								<span class="muted small">{r.next_actions[0]?.text ?? STATUS_LABEL[r.status]}</span>
							</span>
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section>
		<h2>Last {data.activeDays} days</h2>
		<div class="card timeline">
			{#if rows.length}
				<div class="tl-grid">
					<div class="axis" aria-hidden="true">
						{#each ticks as t, i (t)}
							<span style="left: {(i / (ticks.length - 1)) * 100}%">{i === ticks.length - 1 ? 'Now' : day(t)}</span>
						{/each}
					</div>
					{#each rows as { thread: t, depth } (t.id)}
						<div class="tl-row">
							<button class="tl-label" class:sub={depth > 0} style="--depth: {depth}" onclick={() => show(t.id)}
								>{t.title}</button
							>
							<div class="tl-track">
								<button
									class="bar {t.status}"
									class:sub={depth > 0}
									style="left: {x(t.created_at)}%; width: max(0.5rem, {x(t.updated_at) - x(t.created_at)}%)"
									title="{t.title}: {STATUS_LABEL[t.status]}"
									aria-label="{t.title}, {STATUS_LABEL[t.status]}"
									onclick={() => show(t.id)}
								></button>
							</div>
						</div>
					{/each}
				</div>
				<p class="legend small muted">
					{#each Object.entries(STATUS_LABEL) as [key, label] (key)}
						<span><span class="dot {key}" aria-hidden="true"></span>{label}</span>
					{/each}
				</p>
			{:else}
				<p class="muted empty">No active threads in the projects you have switched on.</p>
			{/if}
		</div>
	</section>

	{#if suggestions.length > 0}
		<section>
			<h2>These look related</h2>
			<ul class="card list">
				{#each suggestions as s (s.a + s.b)}
					{@const a = byID.get(s.a)!}
					{@const b = byID.get(s.b)!}
					<li class="suggestion">
						<p>
							<button class="link" onclick={() => show(a.id)}>{a.title}</button>
							and
							<button class="link" onclick={() => show(b.id)}>{b.title}</button>
						</p>
						<p class="muted small">Both mention {s.words.join(', ')}.</p>
						<div class="actions">
							<button
								class="btn"
								onclick={() =>
									askSend({
										ids: [a.id, b.id],
										messages: [linkNote(b), linkNote(a)],
										linkA: a.id,
										linkB: b.id,
										label: 'Link these threads and tell both'
									})}>Link and tell both</button
							>
							<form method="POST" action="?/link" use:enhance>
								<input type="hidden" name="a" value={a.id} />
								<input type="hidden" name="b" value={b.id} />
								<button class="btn secondary" name="decision" value="accept">Link only</button>
								<button class="btn secondary" name="decision" value="decline">Not related</button>
							</form>
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section>
		<h2>Goals</h2>
		{#if roots.length}
			<ul class="card list">
				{#each roots as r (r.id)}
					{@render goal(r, 0)}
				{/each}
			</ul>
		{:else}
			<p class="card muted empty">Nothing here yet. Goals appear once the first sync has run.</p>
		{/if}
	</section>
</main>

{#snippet goal(r: Rec, depth: number)}
	{@const kids = children.get(r.id) ?? []}
	{@const isOpen = expanded.has(r.id)}
	<li class="goal" style="--depth: {depth}">
		<div class="goal-head">
			<div class="goal-text">
				<button class="link strong" onclick={() => show(r.id)}>{r.goal || r.title}</button>
				<span class="muted small">
					{r.title}, {r.project}, {ago(r.updated_at)}{kids.length ? `, ${kids.length} ${kids.length === 1 ? 'sub-thread' : 'sub-threads'}` : ''}
				</span>
				{#if r.next_actions[0]}<span class="next small">Next: {r.next_actions[0].text}</span>{/if}
			</div>
			<span class="badge {r.status}">{STATUS_LABEL[r.status]}</span>
			<button class="btn secondary toggle" aria-expanded={isOpen} onclick={() => toggle(r.id)}>
				{isOpen ? 'Hide' : 'Show'}
			</button>
		</div>
		{#if isOpen}
			<div class="goal-body">
				<p>{r.summary || 'Nothing summarised yet.'}</p>
				{#if r.subgoals.length}
					<ul class="subgoals">
						{#each r.subgoals as s (s.id)}
							<li class:done={s.done}>
								{s.text}{#if !s.done}<span class="muted small">: not started, start a thread for this</span>{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</li>
	{#if isOpen}
		{#each kids as kid (kid.id)}
			{@render goal(kid, depth + 1)}
		{/each}
	{/if}
{/snippet}

<dialog bind:this={dialog} onclose={() => (openID = null)} aria-labelledby="detail-title">
	{#if open}
		<div class="detail">
			<div class="detail-head">
				<div class="min">
					<span class="badge {open.status}">{STATUS_LABEL[open.status]}</span>
					<h3 id="detail-title">{open.title}</h3>
					<p class="muted small">{open.project}, updated {fmt(open.updated_at)}</p>
				</div>
				<button class="btn secondary" onclick={() => dialog?.close()}>Close</button>
			</div>

			<h4>Goal</h4>
			<form method="POST" action="?/goal" use:enhance={() => ({ update }) => update({ reset: false })} class="inline">
				<input type="hidden" name="id" value={open.id} />
				<input name="goal" value={open.goal} maxlength="300" aria-label="Goal" />
				<button class="btn secondary">Save goal</button>
			</form>
			{#if open.goal_history.length}
				<details class="history">
					<summary class="small">Earlier goals ({open.goal_history.length})</summary>
					<ul class="plain">
						{#each open.goal_history as h (h.replacedAt)}
							<li class="history-row">
								<span class="min">{h.goal} <span class="muted small">until {fmt(h.replacedAt)}</span></span>
								<form method="POST" action="?/goal" use:enhance>
									<input type="hidden" name="id" value={open.id} />
									<input type="hidden" name="goal" value={h.goal} />
									<button class="btn secondary">Restore</button>
								</form>
							</li>
						{/each}
					</ul>
				</details>
			{/if}

			<h4>What happened</h4>
			<p>{open.summary || 'Nothing summarised yet.'}</p>

			<h4>Next actions</h4>
			{#if open.next_actions.length}
				<ul class="plain">
					{#each open.next_actions as action (action.text)}
						<li class="history-row">
							<span class="min">{action.text}</span>
							{#if action.send}
								<button
									class="btn"
									onclick={() => askSend({ ids: [open!.id], messages: [action.send!], label: 'Send this to the thread' })}
									>Send</button
								>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p class="muted">None right now.</p>
			{/if}
			<button
				class="btn secondary spaced"
				onclick={() => askSend({ ids: [open!.id], messages: [''], label: 'Write to the thread' })}>Write a message</button
			>

			<h4>Sub-goals</h4>
			{#if open.subgoals.length}
				<ul class="plain">
					{#each open.subgoals as s (s.id)}
						<li class="history-row">
							<form method="POST" action="?/subgoalDone" use:enhance>
								<input type="hidden" name="subgoal" value={s.id} />
								<input type="hidden" name="done" value={s.done ? '0' : '1'} />
								<button class="btn secondary">{s.done ? 'Reopen' : 'Done'}</button>
							</form>
							<span class="min" class:done={s.done}>{s.text}</span>
							<form method="POST" action="?/subgoalDelete" use:enhance>
								<input type="hidden" name="subgoal" value={s.id} />
								<button class="btn secondary">Remove</button>
							</form>
						</li>
					{/each}
				</ul>
			{/if}
			<form method="POST" action="?/subgoal" use:enhance class="inline">
				<input type="hidden" name="id" value={open.id} />
				<input name="text" placeholder="Split off a sub-goal" maxlength="300" aria-label="New sub-goal" />
				<button class="btn secondary">Add</button>
			</form>

			{#if (children.get(open.id) ?? []).length}
				<h4>Sub-threads</h4>
				<ul class="plain">
					{#each children.get(open.id) ?? [] as kid (kid.id)}
						<li>
							<button class="row-btn" onclick={() => show(kid.id)}>
								<span class="dot {kid.status}" aria-hidden="true"></span>
								<span class="row-text">{kid.title}</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}

			<h4>Linked threads</h4>
			{#if open.links.length}
				<ul class="plain">
					{#each open.links as id (id)}
						<li class="history-row">
							<button class="link min" onclick={() => show(id)}>{byID.get(id)?.title ?? id}</button>
							<form method="POST" action="?/link" use:enhance>
								<input type="hidden" name="a" value={open.id} />
								<input type="hidden" name="b" value={id} />
								<button class="btn secondary" name="decision" value="remove">Unlink</button>
							</form>
						</li>
					{/each}
				</ul>
			{/if}
			<form method="POST" action="?/link" use:enhance class="inline">
				<input type="hidden" name="a" value={open.id} />
				<input name="b" placeholder="Paste a thread URL or ID" aria-label="Thread to link" />
				<button class="btn secondary" name="decision" value="accept">Link</button>
			</form>

			<h4>Belongs under</h4>
			<form method="POST" action="?/parent" use:enhance={() => ({ update }) => update({ reset: false })} class="inline">
				<input type="hidden" name="id" value={open.id} />
				<input name="parent" value={open.parent ?? ''} placeholder="Paste a Space or thread URL" aria-label="Parent thread" />
				<button class="btn secondary">Save</button>
			</form>

			<div class="detail-foot">
				<a class="btn" href={open.url} target="_blank" rel="noopener">Open in Amp</a>
				<form method="POST" action="?/done" use:enhance>
					<input type="hidden" name="id" value={open.id} />
					<input type="hidden" name="done" value={open.status === 'done' ? '0' : '1'} />
					<button class="btn secondary">{open.status === 'done' ? 'Reopen goal' : 'Mark goal done'}</button>
				</form>
				<form method="POST" action="?/refresh" use:enhance>
					<input type="hidden" name="id" value={open.id} />
					<button class="btn secondary">Refresh</button>
				</form>
			</div>
		</div>
	{/if}
</dialog>

<dialog bind:this={confirmDialog} onclose={() => (pending = null)} aria-labelledby="confirm-title">
	{#if pending}
		<form
			method="POST"
			action="?/send"
			class="detail"
			use:enhance={() =>
				async ({ update }) => {
					confirmDialog?.close();
					await update();
				}}
		>
			<h3 id="confirm-title">{pending.label}</h3>
			<p class="muted small">Nothing is sent until you press Send. You can edit the text first.</p>
			<input type="hidden" name="confirmed" value="1" />
			{#if pending.linkA}<input type="hidden" name="linkA" value={pending.linkA} />{/if}
			{#if pending.linkB}<input type="hidden" name="linkB" value={pending.linkB} />{/if}
			{#each pending.ids as id, i (id)}
				<input type="hidden" name="id" value={id} />
				<label>
					<span class="small">To {byID.get(id)?.title ?? id}</span>
					<textarea name="message" rows="5" maxlength="4000" required bind:value={pending.messages[i]}></textarea>
				</label>
			{/each}
			<div class="detail-foot">
				<button class="btn">Send</button>
				<button type="button" class="btn secondary" onclick={() => confirmDialog?.close()}>Cancel</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	/* Phone first; the min-width query adds the desktop layout. */
	main {
		max-width: 68rem;
		margin: 0 auto;
		padding: 1rem 0.75rem 4rem;
	}
	h1 {
		margin: 0;
		font-size: 1.375rem;
	}
	h2 {
		font-size: 0.8125rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
		margin: 1.75rem 0 0.5rem;
	}
	h3 {
		margin: 0.35rem 0 0;
		font-size: 1.125rem;
		text-wrap: balance;
	}
	h4 {
		margin: 1.25rem 0 0.35rem;
		font-size: 0.875rem;
	}
	p {
		margin: 0;
	}
	.small {
		font-size: 0.8125rem;
	}
	.strong {
		font-weight: 600;
	}
	.min {
		min-width: 0;
		flex: 1;
	}
	.btn {
		min-height: 3rem;
		white-space: nowrap;
	}
	.title {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.sync {
		flex: 1;
	}
	.notice {
		margin-top: 1rem;
		padding: 0.75rem 1rem;
		border-radius: 12px;
		background: #fef2f2;
		color: #7f1d1d;
	}
	.notice.ok {
		background: #f0fdf4;
		color: #14532d;
	}
	.stats {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.75rem;
		margin-top: 1rem;
	}
	.stat {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		padding: 0.75rem 1rem;
	}
	.stat strong {
		font-size: 1.5rem;
		font-variant-numeric: tabular-nums;
	}
	.stat.hot {
		border-color: #f59e0b;
		background: #fffbeb;
	}
	.catchup {
		grid-column: 1 / -1;
		flex-direction: column;
		gap: 0.1rem;
	}
	.projects {
		display: flex;
		gap: 0.5rem;
		overflow-x: auto;
		margin-top: 1rem;
		padding-bottom: 0.25rem;
	}
	.chip {
		font: inherit;
		font-size: 0.875rem;
		min-height: 3rem;
		white-space: nowrap;
		border: 1px solid var(--rule);
		background: var(--card);
		color: var(--muted);
		border-radius: 999px;
		padding: 0 1rem;
		cursor: pointer;
	}
	.chip.on {
		color: var(--ink);
		border-color: var(--accent);
	}
	.chip:not(.on) {
		text-decoration: line-through;
	}
	.count {
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		overflow: hidden;
	}
	.list > li + li {
		border-top: 1px solid var(--rule);
	}
	.plain {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.25rem;
	}
	.empty {
		padding: 1rem 0;
	}
	.row-btn {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		width: 100%;
		min-height: 3rem;
		padding: 0.6rem 1rem;
		font: inherit;
		text-align: left;
		color: inherit;
		background: none;
		border: 0;
		cursor: pointer;
	}
	.row-btn:hover {
		background: var(--bg);
	}
	.row-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.link {
		font: inherit;
		background: none;
		border: 0;
		padding: 0;
		cursor: pointer;
		text-align: left;
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--rule);
		text-underline-offset: 3px;
	}
	.link:hover {
		text-decoration-color: currentColor;
	}
	.dot {
		display: inline-block;
		width: 0.625rem;
		height: 0.625rem;
		border-radius: 50%;
		flex: none;
		background: var(--s);
	}
	.working {
		--s: #2563eb;
	}
	.needs_you {
		--s: #d97706;
	}
	.error {
		--s: #dc2626;
	}
	.idle {
		--s: #a8a29e;
	}
	.done {
		--s: #16a34a;
	}
	.badge {
		display: inline-block;
		font-size: 0.75rem;
		padding: 0.1rem 0.55rem;
		border-radius: 999px;
		border: 1px solid var(--s);
		color: var(--s);
		white-space: nowrap;
		flex: none;
	}
	.timeline {
		padding: 0.75rem 1rem;
	}
	.tl-grid {
		display: grid;
		grid-template-columns: 7rem 1fr;
	}
	.axis {
		grid-column: 2;
		position: relative;
		height: 1.5rem;
		font-size: 0.75rem;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.axis span {
		position: absolute;
		transform: translateX(-50%);
		white-space: nowrap;
	}
	.axis span:first-child {
		transform: none;
	}
	.axis span:last-child {
		transform: translateX(-100%);
	}
	.axis span:nth-child(2),
	.axis span:nth-child(4) {
		display: none;
	}
	.tl-row {
		display: contents;
	}
	.tl-label {
		font: inherit;
		font-size: 0.8125rem;
		min-height: 2.5rem;
		background: none;
		border: 0;
		border-top: 1px solid var(--rule);
		text-align: left;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 0 0.75rem 0 calc(var(--depth) * 1rem);
		color: inherit;
	}
	.tl-label.sub {
		color: var(--muted);
	}
	.tl-track {
		position: relative;
		border-top: 1px solid var(--rule);
	}
	.bar {
		position: absolute;
		top: 0.55rem;
		height: 0.9rem;
		border-radius: 4px;
		border: 0;
		padding: 0;
		background: var(--s);
		cursor: pointer;
	}
	.bar.sub {
		top: 0.75rem;
		height: 0.5rem;
	}
	.bar:hover,
	.bar:focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 1px;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1rem;
		margin-top: 0.75rem;
	}
	.legend .dot {
		margin-right: 0.35rem;
	}
	.suggestion {
		padding: 0.75rem 1rem;
		display: grid;
		gap: 0.35rem;
	}
	.actions,
	.actions form {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.goal {
		padding: 0.75rem 1rem 0.75rem calc(1rem + var(--depth) * 1rem);
	}
	.goal-head {
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.goal-text {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		flex: 1 1 14rem;
		min-width: 0;
	}
	.next {
		color: #92400e;
	}
	.toggle {
		margin-left: auto;
	}
	.goal-body {
		margin-top: 0.5rem;
	}
	.subgoals {
		margin: 0.4rem 0 0;
		padding-left: 1.1rem;
	}
	.done {
		text-decoration: line-through;
		color: var(--muted);
	}
	.badge.done,
	.dot.done {
		text-decoration: none;
	}
	dialog {
		border: 1px solid var(--rule);
		border-radius: 14px;
		padding: 0;
		width: calc(100vw - 1rem);
		max-width: 42rem;
		max-height: calc(100dvh - 1rem);
		box-shadow: 0 20px 40px rgb(28 25 23 / 0.18);
	}
	dialog::backdrop {
		background: rgb(28 25 23 / 0.35);
	}
	.detail {
		padding: 1rem;
	}
	.detail-head {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		align-items: flex-start;
	}
	.detail-foot {
		display: flex;
		gap: 0.5rem;
		margin-top: 1.5rem;
		flex-wrap: wrap;
	}
	.spaced {
		margin-top: 0.5rem;
	}
	.history {
		margin-top: 0.5rem;
	}
	.history summary {
		min-height: 3rem;
		display: flex;
		align-items: center;
		cursor: pointer;
	}
	.history-row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.inline {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.4rem;
	}
	input:not([type='hidden']),
	textarea {
		font: inherit;
		font-size: 1rem;
		min-height: 3rem;
		flex: 1;
		min-width: 0;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--rule);
		border-radius: 8px;
		width: 100%;
		background: var(--card);
		color: var(--ink);
	}
	label {
		display: grid;
		gap: 0.25rem;
		margin-top: 0.75rem;
	}

	@media (min-width: 48rem) {
		main {
			padding: 1.5rem 1.5rem 4rem;
		}
		.btn,
		.chip,
		.row-btn,
		input:not([type='hidden']),
		.history summary {
			min-height: 2.25rem;
		}
		.stats {
			grid-template-columns: auto auto 1fr;
		}
		.catchup {
			grid-column: auto;
		}
		.tl-grid {
			grid-template-columns: 14rem 1fr;
		}
		.axis span:nth-child(2),
		.axis span:nth-child(4) {
			display: inline;
		}
		.detail {
			padding: 1.5rem;
		}
	}
</style>
