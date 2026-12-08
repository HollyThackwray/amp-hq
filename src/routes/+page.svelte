<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { flip as reflow } from 'svelte/animate';
	import { enhance, expire, session } from '$lib/forms.svelte';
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
	/** The Space a thread sits in, found through its parents, even in a project that is switched off. */
	function spaceOf(r: Rec): Rec | null {
		for (let p = r.parent ? byID.get(r.parent) : undefined, depth = 0; p && depth < 20; depth++) {
			if (p.space) return p;
			p = p.parent ? byID.get(p.parent) : undefined;
		}
		return null;
	}
	// A Space is a group on the board, so the threads directly under it are its goals.
	let goalRoots = $derived(
		visible.filter((r) => !r.space && (!r.parent || !visibleIDs.has(r.parent) || byID.get(r.parent)?.space))
	);
	let openGoals = $derived(goalRoots.filter((r) => r.status !== 'done'));
	let starredGoals = $derived(openGoals.filter((r) => r.starred));
	let otherGoals = $derived(openGoals.filter((r) => !r.starred));
	let doneGoals = $derived(goalRoots.filter((r) => r.status === 'done'));
	let spaceGroups = $derived.by(() => {
		const groups = new Map<string, { space: Rec | null; goals: Rec[] }>();
		for (const s of visible) if (s.space && s.status !== 'done') groups.set(s.id, { space: s, goals: [] });
		for (const r of otherGoals) {
			const s = spaceOf(r);
			const key = s?.id ?? '';
			if (!groups.has(key)) groups.set(key, { space: s, goals: [] });
			groups.get(key)!.goals.push(r);
		}
		return [...groups.values()].sort(
			(a, b) => Number(!a.space) - Number(!b.space) || b.goals.length - a.goals.length
		);
	});

	const QUIET_DAYS = 3;
	const quietFor = (r: Rec) => Math.floor((Date.now() - Date.parse(r.updated_at)) / DAY);
	let quiet = $derived(
		visible
			.filter((r) => r.status !== 'done' && r.status !== 'working' && quietFor(r) >= QUIET_DAYS)
			.sort((a, b) => a.updated_at.localeCompare(b.updated_at))
	);
	let localOrder = $state<string[] | null>(null);
	let needsYou = $derived.by(() => {
		const rank = new Map((localOrder ?? data.needsOrder).map((id, i) => [id, i]));
		// Threads that newly need you have no saved place yet, so they come first.
		return visible
			.filter((r) => r.status === 'needs_you' || r.status === 'error')
			.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
	});
	let working = $derived(visible.filter((r) => r.status === 'working'));
	// The brief covers the time since the last stop (the catch-up at start), and at least 12 hours.
	let brief = $derived.by(() => {
		const at = data.catchup ? Date.parse(data.catchup.at) : Date.now();
		const since = Math.min(data.catchup ? Date.parse(data.catchup.since) : at, at - 12 * 3_600_000);
		return {
			since: new Date(since).toISOString(),
			finished: visible.filter((r) => Date.parse(r.updated_at) >= since && (r.status === 'idle' || r.status === 'done')),
			wentQuiet: quiet.filter((r) => Date.parse(r.updated_at) >= since - QUIET_DAYS * DAY)
		};
	});
	let suggestions = $derived(data.suggestions.filter((s) => visibleIDs.has(s.a) && visibleIDs.has(s.b)));
	let colorOf = $derived(new Map(data.projects.map((p) => [p.name, p.color])));

	function tint(project: string) {
		return `--project: var(--project-${colorOf.get(project) ?? 0})`;
	}

	/** A click anywhere on a card opens its panel, except on the card's own buttons and links. */
	function openCard(e: MouseEvent, id: string) {
		if ((e.target as Element).closest('button, a, form, input, textarea, summary')) return;
		show(id);
	}

	let dragging = $state<string | null>(null);
	let reduceMotion = $state(false);
	onMount(() => {
		reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
	});

	function moveNeed(id: string, to: number) {
		const ids = needsYou.map((r) => r.id).filter((x) => x !== id);
		ids.splice(Math.max(0, Math.min(to, ids.length)), 0, id);
		localOrder = ids;
	}
	function saveNeedsOrder() {
		const body = new FormData();
		for (const r of needsYou) body.append('id', r.id);
		fetch('?/order', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } }).then((response) => {
			if (response.status === 401) expire();
		});
	}
	let pressed: {
		id: string;
		el: HTMLElement;
		pointer: number;
		startX: number;
		startY: number;
		offX: number;
		offY: number;
		x: number;
		y: number;
		ready: boolean;
		timer?: number;
	} | null = null;
	let justDragged = false;

	/** Mouse drags start after a few pixels; touch drags after a short hold, so a swipe still scrolls. */
	function press(e: PointerEvent, id: string) {
		if (e.button !== 0 || dragging) return;
		justDragged = false;
		const el = e.currentTarget as HTMLElement;
		const rect = el.getBoundingClientRect();
		const touch = e.pointerType === 'touch';
		pressed = { id, el, pointer: e.pointerId, startX: e.clientX, startY: e.clientY, offX: e.clientX - rect.left, offY: e.clientY - rect.top, x: e.clientX, y: e.clientY, ready: !touch };
		if (touch) pressed.timer = window.setTimeout(() => pressed && startDrag(), 300);
	}
	function startDrag() {
		if (!pressed) return;
		pressed.ready = true;
		dragging = pressed.id;
		pressed.el.style.transition = '';
		try {
			pressed.el.setPointerCapture(pressed.pointer);
		} catch {
			/* the pointer can already be gone */
		}
	}
	function move(e: PointerEvent) {
		if (!pressed || e.pointerId !== pressed.pointer) return;
		pressed.x = e.clientX;
		pressed.y = e.clientY;
		if (!dragging) {
			const moved = Math.hypot(e.clientX - pressed.startX, e.clientY - pressed.startY);
			if (!pressed.ready) {
				if (moved > 8) release();
				return;
			}
			if (moved < 4) return;
			startDrag();
		}
		e.preventDefault();
		follow();
		const grid = pressed.el.parentElement!.getBoundingClientRect();
		const [px, py] = [e.clientX - grid.left, e.clientY - grid.top];
		// Hit-test layout boxes, not on-screen ones, so a card sliding away can't swap straight back.
		for (const other of pressed.el.parentElement!.querySelectorAll<HTMLElement>('[data-need]')) {
			if (other === pressed.el) continue;
			if (px < other.offsetLeft || px > other.offsetLeft + other.offsetWidth) continue;
			if (py < other.offsetTop || py > other.offsetTop + other.offsetHeight) continue;
			moveNeed(pressed.id, needsYou.findIndex((r) => r.id === other.dataset.need));
			tick().then(follow);
			break;
		}
	}
	/** Keeps the card under the pointer, measured from its slot in the grid. */
	function follow() {
		if (!pressed || !dragging) return;
		const { el } = pressed;
		const grid = el.parentElement!.getBoundingClientRect();
		const x = pressed.x - pressed.offX - grid.left - el.offsetLeft;
		const y = pressed.y - pressed.offY - grid.top - el.offsetTop;
		el.style.translate = `${x}px ${y}px`;
	}
	function release() {
		if (!pressed) return;
		clearTimeout(pressed.timer);
		const { el } = pressed;
		pressed = null;
		if (!dragging) return;
		justDragged = true;
		dragging = null;
		if (!reduceMotion) el.style.transition = 'translate 220ms var(--curve-enter)';
		el.style.translate = '';
		saveNeedsOrder();
	}
	/** Touch scrolling has to be stopped in a non-passive listener, which Svelte's handlers aren't. */
	function holdScroll(grid: HTMLElement) {
		const stop = (e: TouchEvent) => dragging && e.preventDefault();
		grid.addEventListener('touchmove', stop, { passive: false });
		return () => grid.removeEventListener('touchmove', stop);
	}
	function swallowClick(e: MouseEvent) {
		if (!justDragged) return;
		justDragged = false;
		e.stopPropagation();
		e.preventDefault();
	}
	function cardKey(e: KeyboardEvent, id: string) {
		if (e.target !== e.currentTarget) return;
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			show(id);
			return;
		}
		const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
		if (!step) return;
		e.preventDefault();
		moveNeed(id, needsYou.findIndex((r) => r.id === id) + step);
		saveNeedsOrder();
		tick().then(() => document.querySelector<HTMLElement>(`[data-need="${id}"]`)?.focus());
	}

	function family(r: Rec, depth = 0): { thread: Rec; depth: number }[] {
		return [{ thread: r, depth }, ...(children.get(r.id) ?? []).flatMap((kid) => family(kid, depth + 1))];
	}

	let collapsed = $state<Record<string, boolean>>({});
	let railOpen = $state(false);
	onMount(() => {
		try {
			collapsed = JSON.parse(localStorage.getItem('hq-sections') ?? '{}');
		} catch {
			collapsed = {};
		}
	});
	function flip(key: string) {
		collapsed = { ...collapsed, [key]: !collapsed[key] };
		try {
			localStorage.setItem('hq-sections', JSON.stringify(collapsed));
		} catch {
			/* storage can be off; the sections still fold for this visit */
		}
	}

	let openID = $state<string | null>(null);
	let answerOpen = $state(false);
	let open = $derived(openID ? byID.get(openID) : undefined);
	let pending = $state<{
		ids: string[];
		messages: string[];
		linkA?: string;
		linkB?: string;
		label: string;
	} | null>(null);
	let panel = $state<HTMLDialogElement>();
	let confirmDialog = $state<HTMLDialogElement>();
	let archiveDialog = $state<HTMLDialogElement>();
	let archiving = $state<Rec | null>(null);

	function askArchive(r: Rec) {
		archiving = r;
		archiveDialog?.showModal();
	}

	function show(id: string) {
		openID = id;
		answerOpen = false;
		if (!panel?.open) panel?.showModal();
		panel?.querySelector('.panel-body')?.scrollTo({ top: 0 });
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
	function x(iso: string) {
		return Math.max(0, Math.min(100, ((Date.parse(iso) - start) / (now - start)) * 100));
	}
	let ticks = $derived(Array.from({ length: 5 }, (_, i) => start + (i * (now - start)) / 4));
	let rows = $derived(roots.flatMap((r) => family(r)));

	/** A goal's own time scale: from its first thread starting to now, at least an hour wide. */
	function span(fam: { thread: Rec }[]) {
		const from = Math.min(...fam.map((f) => Date.parse(f.thread.created_at)));
		const width = Math.max(now - from, 3_600_000);
		const at = (iso: string) => Math.max(0, Math.min(100, ((Date.parse(iso) - (now - width)) / width) * 100));
		const tick = (ms: number) =>
			now - from < DAY
				? new Intl.DateTimeFormat('en-GB', { timeZone: data.timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(ms))
				: day(ms);
		const ticks = [0, 1, 2].map((i) => tick(now - width + (i * width) / 3));
		return { at, label: ticks[0], ticks };
	}

	/**
	 * A goal's key events, oldest first: its story plus each sub-thread starting and finishing.
	 * Events that land within 3% of each other share one numbered mark, so bursts don't pile up.
	 */
	function events(r: Rec, fam: { thread: Rec }[], at: (iso: string) => number) {
		const list = story(r).map((s) => ({
			at: s.at,
			label: s.current ? `${STATUS_LABEL[r.status]}, last update` : s.label,
			detail: s.current ? r.summary : s.goal
		}));
		for (const { thread: t } of fam.slice(1)) {
			list.push({ at: t.created_at, label: 'Sub-thread started', detail: t.title });
			if (t.status === 'done') list.push({ at: t.updated_at, label: 'Sub-thread done', detail: t.title });
		}
		list.sort((a, b) => a.at.localeCompare(b.at));
		const marks: { x: number; n: number }[] = [];
		const items = list.map((e) => {
			const x = at(e.at);
			const last = marks.at(-1);
			if (!last || x - last.x >= 3) marks.push({ x, n: marks.length + 1 });
			return { ...e, n: marks.length };
		});
		return { marks, items };
	}

	/** A goal's story, oldest first: when it started, each change of goal, and now. */
	function story(r: Rec) {
		const history = [...r.goal_history].reverse();
		const steps: { at: string; label: string; goal: string; current?: boolean }[] = [];
		const goals = [...history.map((h) => h.goal), r.goal];
		steps.push({ at: r.created_at, label: 'Started', goal: goals[0] });
		history.forEach((h, i) => steps.push({ at: h.replacedAt, label: 'Goal changed', goal: goals[i + 1] }));
		steps.push({ at: r.updated_at, label: STATUS_LABEL[r.status], goal: '', current: true });
		return steps;
	}
</script>

<svelte:head><title>AMP HQ</title></svelte:head>

<div class="shell">
	<aside class="rail" class:open={railOpen} aria-label="Projects and sync">
		<div class="rail-head">
			<span class="wordmark">AMP HQ</span>
			<button class="btn ghost rail-close" onclick={() => (railOpen = false)} aria-label="Close menu">Close</button>
		</div>

		<div class="rail-sync">
			<p class="meta">
				{#if data.sync.running}Syncing now{:else if data.sync.lastSyncedAt}Synced {ago(data.sync.lastSyncedAt)}{:else}Not synced yet{/if}
			</p>
			<form method="POST" action="?/refresh" use:enhance>
				<button class="btn">Sync now</button>
			</form>
		</div>

		<nav class="rail-projects" aria-label="Projects">
			<p class="rail-label">Projects</p>
			{#each data.projects as project (project.name)}
				<div class="project-row" style={tint(project.name)}>
					<form method="POST" action="?/project" use:enhance>
						<input type="hidden" name="name" value={project.name} />
						<input type="hidden" name="enabled" value={project.enabled ? '0' : '1'} />
						<button class="project" class:on={project.enabled} aria-pressed={project.enabled}>
							<span class="switch" aria-hidden="true"></span>
							<span class="project-name">{project.name}</span>
							<span class="count">{project.count}</span>
						</button>
					</form>
					<details class="swatch-pick">
						<summary aria-label="Colour for {project.name}"><span class="swatch"></span></summary>
						<div class="swatches">
							{#each Array.from({ length: data.projectColors }, (_, c) => c) as c (c)}
								<form method="POST" action="?/projectColor" use:enhance>
									<input type="hidden" name="name" value={project.name} />
									<input type="hidden" name="color" value={c} />
									<button
										class="swatch"
										class:on={c === project.color}
										style="--project: var(--project-{c})"
										aria-label="Colour {c + 1}"
										onclick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}
									></button>
								</form>
							{/each}
						</div>
					</details>
				</div>
			{:else}
				<p class="meta">Projects appear after the first sync.</p>
			{/each}
		</nav>

		<a class="rail-foot meta" href="/records.json">records.json</a>
	</aside>
	{#if railOpen}<button class="scrim" aria-label="Close menu" onclick={() => (railOpen = false)}></button>{/if}

	<main>
		<header class="topbar">
			<button class="btn menu" onclick={() => (railOpen = true)} aria-expanded={railOpen}>Projects</button>
			<div>
				<h1>Overview</h1>
				<p class="meta">
					{openGoals.length} open {openGoals.length === 1 ? 'goal' : 'goals'} in {enabled.size} of {data.projects.length}
					{data.projects.length === 1 ? 'project' : 'projects'}
				</p>
			</div>
		</header>

		{#if session.expired}
			<p class="notice" role="alert">
				Your sign-in to this page ran out, so your last change wasn't saved.
				<button class="link" onclick={() => location.reload()}>Sign in again</button>, then make the change again.
			</p>
		{/if}
		{#if data.demo}
			<p class="notice demo-banner">
				A demo with invented threads, so you can look around. Nothing here is saved or sent.
				<a href="https://github.com/HollyThackwray/amp-hq">Run your own</a>
			</p>
		{:else if !data.configured}
			<p class="notice">No Amp access key yet. Store it as the <code>HQ_AMP_TOKEN</code> secret (see the README), then deploy again.</p>
		{:else if data.sync.lastError}
			<p class="notice">The last sync failed: {data.sync.lastError}</p>
		{/if}
		{#if form?.error}
			<p class="notice">
				{form.error}
				{#if 'openURL' in form && typeof form.openURL === 'string'}<a href={form.openURL} target="_blank" rel="noopener"
						>Open the thread in Amp</a
					>{/if}
			</p>
		{/if}
		{#if form?.sent}<p class="notice ok">Sent to {form.sent} {form.sent === 1 ? 'thread' : 'threads'}.</p>{/if}
		{#if form?.archived}
			<form method="POST" action="?/archive" use:enhance class="notice ok undo">
				<span>Archived “{byID.get(form.archived)?.title ?? form.archived}” in Amp.</span>
				<input type="hidden" name="id" value={form.archived} />
				<input type="hidden" name="archived" value="0" />
				<input type="hidden" name="confirmed" value="1" />
				<button class="btn ghost">Undo</button>
			</form>
		{/if}

		<section class="section">
			{@render head('brief', 'Morning brief')}
			<div class="fold" class:shut={collapsed.brief} inert={collapsed.brief}>
				<div class="fold-inner">
					<div class="card brief" aria-label="Morning brief">
						<p class="meta">
							Since {fmt(brief.since)}{#if data.catchup}: {data.catchup.changed} threads changed, {data.catchup.created} new{/if}
						</p>
						<div class="brief-cols">
							<div class="brief-col">
								<h3>Finished <span class="count">{brief.finished.length}</span></h3>
								{@render briefList(brief.finished, 'Nothing finished.')}
							</div>
							<div class="brief-col">
								<h3>Needs you <span class="count">{needsYou.length}</span></h3>
								{@render briefList(needsYou, 'Nothing needs you.')}
							</div>
							<div class="brief-col">
								<h3>Went quiet <span class="count">{brief.wentQuiet.length}</span></h3>
								{@render briefList(brief.wentQuiet, 'Nothing went quiet.')}
								{#if quiet.length}<a class="meta" href="#quiet">All {quiet.length} quiet threads</a>{/if}
							</div>
						</div>
						<p class="meta">Schedules aren't shown, because Amp's API can't list them.</p>
					</div>
				</div>
			</div>
		</section>

		<section class="stats" aria-label="At a glance">
			<div class="card stat s-needs_you" class:hot={needsYou.length > 0} style="--i: 0">
				<span class="figure">{needsYou.length}</span>
				<span class="meta">need you</span>
			</div>
			<div class="card stat s-working" style="--i: 1">
				<span class="figure">{working.length}</span>
				<span class="meta">working now</span>
			</div>
			<div class="card stat" style="--i: 2">
				<span class="figure">{openGoals.length}</span>
				<span class="meta">open goals</span>
			</div>
		</section>

		{#if needsYou.length > 0}
			<section class="section">
				{@render head('needs', 'Needs you', needsYou.length)}
				<div class="fold" class:shut={collapsed.needs} inert={collapsed.needs}>
					<div class="fold-inner">
						<p id="needs-hint" class="hidden-hint">Press Enter to open. Drag a card, or use the arrow keys, to change the order.</p>
						<div class="grid needs" {@attach holdScroll}>
							{#each needsYou as r, i (r.id)}
								<div
									class="card tile s-{r.status}"
									class:dragging={dragging === r.id}
									data-need={r.id}
									role="button"
									tabindex="0"
									aria-describedby="needs-hint"
									style="--i: {Math.min(i, 8)}; {tint(r.project)}"
									onclickcapture={swallowClick}
									onclick={(e) => openCard(e, r.id)}
									onkeydown={(e) => cardKey(e, r.id)}
									onpointerdown={(e) => press(e, r.id)}
									onpointermove={move}
									onpointerup={release}
									onpointercancel={release}
									ontransitionend={(e) => e.propertyName === 'translate' && ((e.currentTarget as HTMLElement).style.transition = '')}
									animate:reflow={{ duration: reduceMotion || dragging === r.id ? 0 : 220 }}
								>
									<span class="badge"><span class="dot"></span>{STATUS_LABEL[r.status]}</span>
									<span class="tile-title clamp-2">{r.title}</span>
									<span class="tile-ask small clamp-3">{r.next_actions[0]?.text ?? 'Open the thread to see what it needs.'}</span>
									<span class="meta"><span class="proj-dot"></span>{r.project} | {ago(r.updated_at)}</span>
								</div>
							{/each}
						</div>
					</div>
				</div>
			</section>
		{/if}

		<section class="section">
			{@render head('goals', 'Goals', openGoals.length)}
			<div class="fold" class:shut={collapsed.goals} inert={collapsed.goals}>
				<div class="fold-inner">
					{#if openGoals.length}
						{#if starredGoals.length}
							<div class="starred-list" aria-label="Starred goals">
								{#each starredGoals as r, i (r.id)}
									{@render starredCard(r, i)}
								{/each}
							</div>
						{/if}
						{#each spaceGroups as g (g.space?.id ?? '')}
							<div class="space-group" aria-label={g.space ? `Space: ${g.space.space}` : 'Not in a Space'}>
								{#if g.space}
									{@const s = g.space}
									<div class="space-head" style={tint(s.project)}>
										<button class="space-name" onclick={() => show(s.id)}><h3>{s.space}</h3></button>
										<span class="count">{g.goals.length}</span>
										<span class="badge s-{s.status}"><span class="dot"></span>{STATUS_LABEL[s.status]}</span>
										<a class="meta" href={s.url} target="_blank" rel="noopener">Open in Amp</a>
									</div>
								{:else if spaceGroups.length > 1}
									<div class="space-head">
										<h3>Not in a Space</h3>
										<span class="count">{g.goals.length}</span>
									</div>
								{/if}
								{#if g.goals.length}
									<div class="grid goals">
										{#each g.goals as r, i (r.id)}
											{@render goalCard(r, i)}
										{/each}
									</div>
								{:else}
									<p class="meta">No open threads in this Space yet.</p>
								{/if}
							</div>
						{/each}
					{:else}
						<p class="card empty">
							{#if data.records.length}No open goals in the projects you have switched on. Switch on more projects in the menu.{:else}No goals yet, because the first sync hasn't finished. Press Sync now.{/if}
						</p>
					{/if}
				</div>
			</div>
		</section>

		{#if quiet.length > 0}
			<section class="section" id="quiet">
				{@render head('quiet', `Quiet for ${QUIET_DAYS}+ days`, quiet.length)}
				<div class="fold" class:shut={collapsed.quiet} inert={collapsed.quiet}>
					<div class="fold-inner">
						<p class="meta quiet-intro">Open threads with no activity in {QUIET_DAYS} days or more. Archive or snooze them in Amp, or send the next step.</p>
						<ul class="card quiet-list" aria-label="Quiet threads">
							{#each quiet as r (r.id)}
								<li class="quiet-row" style={tint(r.project)}>
									<button class="quiet-title" onclick={() => show(r.id)}>
										<span class="dot s-{r.status}"></span>
										<span class="quiet-text">
											<span class="quiet-name">{r.title}</span>
											<span class="meta"><span class="proj-dot"></span>{r.project} | quiet for {quietFor(r)} days | {STATUS_LABEL[r.status]}</span>
										</span>
									</button>
									<span class="quiet-actions">
										<a class="btn ghost" href={r.url} target="_blank" rel="noopener" title="Archive or snooze it in Amp">Open in Amp</a>
										<button
											class="btn"
											onclick={() =>
												askSend({ ids: [r.id], messages: [r.next_actions.find((a) => a.send)?.send ?? ''], label: 'Send the next step' })}
											>Send next step</button
										>
									</span>
								</li>
							{/each}
						</ul>
					</div>
				</div>
			</section>
		{/if}

		{#if suggestions.length > 0}
			<section class="section">
				{@render head('related', 'These look related', suggestions.length)}
				<div class="fold" class:shut={collapsed.related} inert={collapsed.related}>
					<div class="fold-inner">
						<div class="grid related">
							{#each suggestions as s, i (s.a + s.b)}
								{@const a = byID.get(s.a)!}
								{@const b = byID.get(s.b)!}
								<article class="card pair" style="--i: {Math.min(i, 8)}">
									<div class="pair-threads">
										<button class="pair-thread" onclick={() => show(a.id)}>
											<span class="dot s-{a.status}"></span><span class="clamp-2">{a.title}</span>
										</button>
										<button class="pair-thread" onclick={() => show(b.id)}>
											<span class="dot s-{b.status}"></span><span class="clamp-2">{b.title}</span>
										</button>
									</div>
									<p class="meta">Both mention {s.words.join(', ')}.</p>
									<div class="actions">
										<button
											class="btn primary"
											onclick={() =>
												askSend({
													ids: [a.id, b.id],
													messages: [linkNote(b), linkNote(a)],
													linkA: a.id,
													linkB: b.id,
													label: 'Link these threads and tell both'
												})}>Link and tell both</button
										>
										<form method="POST" action="?/link" use:enhance class="actions">
											<input type="hidden" name="a" value={a.id} />
											<input type="hidden" name="b" value={b.id} />
											<button class="btn" name="decision" value="accept">Link only</button>
											<button class="btn ghost" name="decision" value="decline">Not related</button>
										</form>
									</div>
								</article>
							{/each}
						</div>
					</div>
				</div>
			</section>
		{/if}

		{#if doneGoals.length > 0}
			<section class="section">
				{@render head('done', 'Done', doneGoals.length, true)}
				<div class="fold" class:shut={collapsed.done ?? true} inert={collapsed.done ?? true}>
					<div class="fold-inner">
						<div class="grid goals">
							{#each doneGoals as r, i (r.id)}
								{@render goalCard(r, i)}
							{/each}
						</div>
					</div>
				</div>
			</section>
		{/if}

		<section class="section">
			{@render head('timeline', `Last ${data.activeDays} days`)}
			<div class="fold" class:shut={collapsed.timeline} inert={collapsed.timeline}>
				<div class="fold-inner">
					<div class="card timeline">
						{#if rows.length}
							<div class="tl-grid">
								<div class="axis" aria-hidden="true">
									{#each ticks as t, i (t)}
										<span style="left: {(i / (ticks.length - 1)) * 100}%">{i === ticks.length - 1 ? 'Now' : day(t)}</span>
									{/each}
								</div>
								{#each rows as { thread: t, depth } (t.id)}
									<button class="tl-label" class:sub={depth > 0} style="--depth: {depth}; {tint(t.project)}" onclick={() => show(t.id)}>{t.title}</button>
									<div class="tl-track">
										<button
											class="bar s-{t.status}"
											class:sub={depth > 0}
											style="left: {x(t.created_at)}%; width: max(0.5rem, {x(t.updated_at) - x(t.created_at)}%)"
											title="{t.title}: {STATUS_LABEL[t.status]}"
											aria-label="{t.title}, {STATUS_LABEL[t.status]}"
											onclick={() => show(t.id)}
										></button>
									</div>
								{/each}
							</div>
							<p class="legend meta">
								{#each Object.entries(STATUS_LABEL) as [key, label] (key)}
									<span><span class="dot s-{key}"></span>{label}</span>
								{/each}
							</p>
						{:else}
							<p class="empty">No active threads in the projects you have switched on. Switch on more projects in the menu.</p>
						{/if}
					</div>
				</div>
			</div>
		</section>

		{#if data.demo}
			<section class="section" id="how">
				{@render head('how', 'How it works')}
				<div class="fold" class:shut={collapsed.how} inert={collapsed.how}>
					<div class="fold-inner">
						<div class="card how">
							<div class="how-col">
								<h3>It runs on a box</h3>
								<p>The HQ runs on a small always-on machine, awake from 07:00 to 19:00. It stays live, so it can catch up each morning and act on a thread when you ask it to.</p>
							</div>
							<div class="how-col">
								<h3>It reads Amp, threads don't report</h3>
								<p>It pulls your threads, their messages and their state from Amp's API, and reads only what's new since the last check. A thread never has to report in.</p>
							</div>
							<div class="how-col">
								<h3>Five things the API won't give it</h3>
								<ul>
									<li>Archiving a thread with an access key, so it links you to Amp for that.</li>
									<li>Who wrote a message, so it can't show profile pictures.</li>
									<li>Your schedules, so the morning brief leaves them out.</li>
									<li>Which threads belong to a Space, so it spots a Space from its first message.</li>
									<li>Your colour theme, so you set it by hand.</li>
								</ul>
							</div>
						</div>
					</div>
				</div>
			</section>
		{/if}
	</main>
</div>

{#snippet head(key: string, title: string, count?: number, startShut = false)}
	{@const shut = collapsed[key] ?? startShut}
	<button class="section-head" aria-expanded={!shut} onclick={() => flip(key)}>
		<span class="chev" class:shut aria-hidden="true"></span>
		<h2>{title}</h2>
		{#if count !== undefined}<span class="count">{count}</span>{/if}
	</button>
{/snippet}

{#snippet briefList(items: Rec[], empty: string)}
	{#if items.length}
		<ul class="brief-list">
			{#each items.slice(0, 5) as r (r.id)}
				<li>
					<button class="brief-item" style={tint(r.project)} onclick={() => show(r.id)}>
						<span class="dot s-{r.status}"></span><span class="brief-name">{r.title}</span>
					</button>
				</li>
			{/each}
		</ul>
		{#if items.length > 5}<p class="meta">and {items.length - 5} more</p>{/if}
	{:else}
		<p class="meta">{empty}</p>
	{/if}
{/snippet}

{#snippet goalCard(r: Rec, i: number)}
	{@const fam = family(r)}
	{@const kids = fam.slice(1)}
	{@const scale = span(fam)}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<article class="card goal s-{r.status}" style="--i: {Math.min(i, 8)}; {tint(r.project)}" onclick={(e) => openCard(e, r.id)}>
		<div class="goal-top">
			<span class="badge"><span class="dot"></span>{STATUS_LABEL[r.status]}</span>
			<span class="goal-top-end">
				<span class="meta">{ago(r.updated_at)}</span>
				{#if r.status !== 'done'}{@render star(r)}{/if}
			</span>
		</div>
		<button class="goal-title" onclick={() => show(r.id)}>
			<h3 class="clamp-2">{r.goal || r.title}</h3>
		</button>
		<p class="meta clamp-2"><span class="proj-dot"></span>{r.project} | {r.title}</p>
		{#if r.summary}<p class="small clamp-3 goal-summary">{r.summary}</p>{/if}

		<div class="mini" aria-label="Timeline of this goal">
			<div class="mini-track">
				{#each fam.slice(0, 5) as { thread: t, depth } (t.id)}
					<span
						class="mini-bar s-{t.status}"
						class:sub={depth > 0}
						style="left: {scale.at(t.created_at)}%; width: max(4px, {scale.at(t.updated_at) - scale.at(t.created_at)}%)"
						title="{t.title}: {STATUS_LABEL[t.status]}"
					></span>
				{/each}
				{#each r.goal_history as h (h.replacedAt)}
					<span class="mini-mark" style="left: {scale.at(h.replacedAt)}%" title="Goal changed {fmt(h.replacedAt)}"></span>
				{/each}
			</div>
			<div class="mini-axis meta"><span>{scale.label}</span><span>Now</span></div>
		</div>

		{#if r.next_actions[0]}
			<p class="next small"><span class="next-label">Next</span> {r.next_actions[0].text}</p>
		{/if}

		{#if kids.length}
			<ul class="kids">
				{#each kids.slice(0, 3) as { thread: kid } (kid.id)}
					<li>
						<button class="kid" onclick={() => show(kid.id)}>
							<span class="dot s-{kid.status}"></span><span class="kid-title">{kid.title}</span>
						</button>
					</li>
				{/each}
				{#if kids.length > 3}<li class="meta">and {kids.length - 3} more</li>{/if}
			</ul>
		{/if}

		<div class="goal-foot">
			{#if r.next_actions[0]?.send}
				<button
					class="btn primary"
					onclick={() => askSend({ ids: [r.id], messages: [r.next_actions[0].send!], label: 'Send this to the thread' })}
					>Send next step</button
				>
			{/if}
		</div>
	</article>
{/snippet}

{#snippet star(r: Rec)}
	<form method="POST" action="?/star" use:enhance>
		<input type="hidden" name="id" value={r.id} />
		<input type="hidden" name="starred" value={r.starred ? '0' : '1'} />
		<button
			class="star"
			class:on={r.starred}
			aria-pressed={r.starred}
			aria-label={r.starred ? 'Unstar this goal' : 'Star as a main goal'}
			title={r.starred ? 'Unstar this goal' : 'Star as a main goal'}
		>
			<svg viewBox="0 0 20 20" aria-hidden="true">
				<path d="M10 2.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z" />
			</svg>
		</button>
	</form>
{/snippet}

{#snippet starredCard(r: Rec, i: number)}
	{@const subDone = r.subgoals.filter((s) => s.done).length}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<article class="card goal wide s-{r.status}" style="--i: {Math.min(i, 8)}; {tint(r.project)}" onclick={(e) => openCard(e, r.id)}>
		<div class="wide-info">
			<div class="goal-top">
				<span class="badge"><span class="dot"></span>{STATUS_LABEL[r.status]}</span>
				<span class="goal-top-end">
					<span class="meta">{ago(r.updated_at)}</span>
					{@render star(r)}
				</span>
			</div>
			<button class="goal-title" onclick={() => show(r.id)}>
				<h3>{r.goal || r.title}</h3>
			</button>
			<p class="meta"><span class="proj-dot"></span>{r.project} | {r.title} | started {fmt(r.created_at)}</p>
			{#if r.summary}<p class="small goal-summary">{r.summary}</p>{/if}

			{#if r.next_actions.length}
				<ul class="wide-next">
					{#each r.next_actions.slice(0, 3) as a, j (j)}
						<li class="next small">
							<span><span class="next-label">Next</span> {a.text}</span>
							{#if a.send}
								<button class="btn" onclick={() => askSend({ ids: [r.id], messages: [a.send!], label: 'Send this to the thread' })}
									>Send</button
								>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}

			{#if r.subgoals.length}
				<div class="wide-subgoals">
					<p class="meta">Sub-goals, {subDone} of {r.subgoals.length} done</p>
					<ul>
						{#each r.subgoals as s (s.id)}
							<li class="small" class:struck={s.done}>{s.text}</li>
						{/each}
					</ul>
				</div>
			{/if}

			<div class="goal-foot">
				<a class="btn ghost" href={r.url} target="_blank" rel="noopener">Open in Amp</a>
			</div>
		</div>

		{@render timeline(r, 6)}
	</article>
{/snippet}

{#snippet timeline(r: Rec, maxLanes: number)}
	{@const fam = family(r)}
	{@const lanes = fam.slice(0, maxLanes)}
	{@const scale = span(fam)}
	{@const ev = events(r, fam, scale.at)}
	<div class="big" aria-label="Timeline of this goal">
		<div class="big-plot">
			<div class="big-guides" aria-hidden="true">
				{#each ev.marks as m (m.n)}
					<span class="big-guide" style="left: {m.x}%"></span>
					<span class="big-mark" style="left: {m.x}%">{m.n}</span>
				{/each}
			</div>
			{#each lanes as { thread: t, depth } (t.id)}
				<button class="big-label meta" class:sub={depth > 0} onclick={() => show(t.id)}>{t.title}</button>
				<div class="big-lane">
					<span
						class="mini-bar s-{t.status}"
						class:sub={depth > 0}
						style="margin-left: {scale.at(t.created_at)}%; width: max(4px, {scale.at(t.updated_at) - scale.at(t.created_at)}%)"
						title="{t.title}: {STATUS_LABEL[t.status]}"
					></span>
				</div>
			{/each}
			<div class="big-axis meta">
				{#each scale.ticks as tick, n (n)}<span>{tick}</span>{/each}<span>Now</span>
			</div>
		</div>
		{#if fam.length > lanes.length}<p class="meta">and {fam.length - lanes.length} more sub-threads, all in the panel</p>{/if}

		<ol class="events">
			{#each ev.items as e, k (k)}
				<li>
					<span class="ev-n" class:repeat={k > 0 && ev.items[k - 1].n === e.n}>{e.n}</span>
					<span class="ev-text">
						<span class="meta">{e.label} | {fmt(e.at)}</span>
						{#if e.detail}<span class="small clamp-2">{e.detail}</span>{/if}
					</span>
				</li>
			{/each}
		</ol>
	</div>
{/snippet}

<dialog class="panel" bind:this={panel} onclose={() => (openID = null)} aria-labelledby="panel-title" onclick={(e) => e.target === panel && panel?.close()}>
	{#if open}
		{@const kids = family(open).slice(1)}
		{@const total = kids.length + open.subgoals.length}
		{@const finished = kids.filter((k) => k.thread.status === 'done').length + open.subgoals.filter((s) => s.done).length}
		<div class="panel-inner s-{open.status}" style={tint(open.project)}>
			<header class="panel-head">
				<div class="panel-title">
					<span class="badge"><span class="dot"></span>{STATUS_LABEL[open.status]}</span>
					<h2 id="panel-title">{open.title}</h2>
					<p class="meta"><span class="proj-dot"></span>{open.project} | updated {fmt(open.updated_at)}</p>
				</div>
				<button class="btn" onclick={() => panel?.close()}>Close</button>
			</header>

			<div class="panel-body">
				<div class="panel-col">
					<section class="block">
						<h3>Goal</h3>
						<form method="POST" action="?/goal" use:enhance={() => ({ update }) => update({ reset: false })} class="inline">
							<input type="hidden" name="id" value={open.id} />
							<input name="goal" value={open.goal} maxlength="300" aria-label="Goal" />
							<button class="btn">Save</button>
						</form>
						{#if open.goal_history.length}
						<ol class="story">
							{#each story(open) as step, i (i)}
								<li class:current={step.current}>
									<span class="story-dot" aria-hidden="true"></span>
									<span class="meta">{step.label} | {fmt(step.at)}</span>
									{#if step.goal}<span class="small">{step.goal}</span>{/if}
									{#if !step.current && step.goal && step.goal !== open.goal}
										<form method="POST" action="?/goal" use:enhance>
											<input type="hidden" name="id" value={open.id} />
											<input type="hidden" name="goal" value={step.goal} />
											<button class="link meta">Restore this goal</button>
										</form>
									{/if}
								</li>
							{/each}
						</ol>
						{/if}
					</section>

					<section class="block">
						<h3>What happened</h3>
						{#if open.answer.length}
							{@const long = open.answer.join(' ').length > 900}
							<div class="answer" class:folded={long && !answerOpen}>
								{#each open.answer as para, k (k)}
									{@const rows = para.split('\n')}
									{#if rows.length > 1 && rows.every((row) => row.includes(' | '))}
										<table class="small">
											<thead><tr>{#each rows[0].split(' | ') as cell, c (c)}<th>{cell}</th>{/each}</tr></thead>
											<tbody>
												{#each rows.slice(1) as row, n (n)}
													<tr>{#each row.split(' | ') as cell, c (c)}<td>{cell}</td>{/each}</tr>
												{/each}
											</tbody>
										</table>
									{:else}
										<p>{para}</p>
									{/if}
								{/each}
							</div>
							{#if long}
								<button class="btn ghost more" aria-expanded={answerOpen} onclick={() => (answerOpen = !answerOpen)}
									>{answerOpen ? 'Show less' : 'Show more'}</button
								>
							{/if}
						{:else}
							<p>{open.summary || 'Nothing to summarise yet, because the thread has no answer. Open it in Amp to see its state.'}</p>
						{/if}
					</section>

					<section class="block">
						<h3>Goal timeline</h3>
						{@render timeline(open, Infinity)}
					</section>
				</div>

				<div class="panel-col">
					<section class="block">
						<h3>Next actions</h3>
						{#if open.next_actions.length}
							<ul class="actions-list">
								{#each open.next_actions as action (action.text)}
									<li>
										<span>{action.text}</span>
										{#if action.send}
											<button class="btn" onclick={() => askSend({ ids: [open!.id], messages: [action.send!], label: 'Send this to the thread' })}>Send</button>
										{/if}
									</li>
								{/each}
							</ul>
						{:else}
							<p class="meta">None right now, because the thread isn't waiting on anything. Write to it if you want it to do more.</p>
						{/if}
						<button class="btn spaced" onclick={() => askSend({ ids: [open!.id], messages: [''], label: 'Write to the thread' })}>Write a message</button>
					</section>

					<section class="block grow">
						<h3>Sub-goals {#if total}<span class="count">{finished} of {total} done</span>{/if}</h3>
						{#if kids.length}
							<ul class="subgoals">
								{#each kids as { thread: kid, depth } (kid.id)}
									<li style="--depth: {depth - 1}">
										<button class="subgoal" onclick={() => show(kid.id)}>
											<span class="dot s-{kid.status}"></span>
											<span class="subgoal-text">
												<span class="subgoal-title">{kid.title}</span>
												{#if kid.summary}<span class="small clamp-2">{kid.summary}</span>{/if}
												<span class="meta"
													>{STATUS_LABEL[kid.status]}{kid.archived ? ', archived' : ''} | {day(Date.parse(kid.created_at))} to {day(
														Date.parse(kid.updated_at)
													)}</span
												>
											</span>
										</button>
									</li>
								{/each}
							</ul>
						{/if}
						{#if open.subgoals.length}
							<ul class="actions-list">
								{#each open.subgoals as s (s.id)}
									<li>
										<span class:struck={s.done}>{s.text}</span>
										<span class="row-btns">
											<form method="POST" action="?/subgoalDone" use:enhance>
												<input type="hidden" name="subgoal" value={s.id} />
												<input type="hidden" name="done" value={s.done ? '0' : '1'} />
												<button class="btn">{s.done ? 'Reopen' : 'Done'}</button>
											</form>
											<form method="POST" action="?/subgoalDelete" use:enhance>
												<input type="hidden" name="subgoal" value={s.id} />
												<button class="btn ghost">Remove</button>
											</form>
										</span>
									</li>
								{/each}
							</ul>
						{/if}
						<form method="POST" action="?/subgoal" use:enhance class="inline">
							<input type="hidden" name="id" value={open.id} />
							<input name="text" placeholder="Split off a sub-goal" maxlength="300" aria-label="New sub-goal" />
							<button class="btn">Add</button>
						</form>
					</section>

					<section class="block">
						<h3>Linked threads</h3>
						{#if open.links.length}
							<ul class="actions-list">
								{#each open.links as id (id)}
									<li>
										<button class="link" onclick={() => show(id)}>{byID.get(id)?.title ?? id}</button>
										<form method="POST" action="?/link" use:enhance>
											<input type="hidden" name="a" value={open.id} />
											<input type="hidden" name="b" value={id} />
											<button class="btn ghost" name="decision" value="remove">Unlink</button>
										</form>
									</li>
								{/each}
							</ul>
						{/if}
						<form method="POST" action="?/link" use:enhance class="inline">
							<input type="hidden" name="a" value={open.id} />
							<input name="b" placeholder="Paste a thread URL or ID" aria-label="Thread to link" />
							<button class="btn" name="decision" value="accept">Link</button>
						</form>
						<p class="meta">Belongs under</p>
						<form method="POST" action="?/parent" use:enhance={() => ({ update }) => update({ reset: false })} class="inline">
							<input type="hidden" name="id" value={open.id} />
							<input name="parent" value={open.parent ?? ''} placeholder="Paste a Space or thread URL" aria-label="Parent thread" />
							<button class="btn">Save</button>
						</form>
					</section>
				</div>
			</div>

			<footer class="panel-foot">
				<a class="btn primary" href={open.url} target="_blank" rel="noopener">Open in Amp</a>
				<form method="POST" action="?/done" use:enhance>
					<input type="hidden" name="id" value={open.id} />
					<input type="hidden" name="done" value={open.status === 'done' ? '0' : '1'} />
					<button class="btn">{open.status === 'done' ? 'Reopen goal' : 'Mark goal done'}</button>
				</form>
				<form method="POST" action="?/refresh" use:enhance>
					<input type="hidden" name="id" value={open.id} />
					<button class="btn ghost">Refresh</button>
				</form>
				{#if open.archived}
					<form method="POST" action="?/archive" use:enhance class="push">
						<input type="hidden" name="id" value={open.id} />
						<input type="hidden" name="archived" value="0" />
						<input type="hidden" name="confirmed" value="1" />
						<button class="btn ghost">Unarchive in Amp</button>
					</form>
				{:else}
					<button class="btn ghost push" onclick={() => askArchive(open)}>Archive in Amp</button>
				{/if}
			</footer>
		</div>
	{/if}
</dialog>

<dialog class="modal" bind:this={confirmDialog} onclose={() => (pending = null)} aria-labelledby="confirm-title">
	{#if pending}
		<form
			method="POST"
			action="?/send"
			class="modal-inner"
			use:enhance={() =>
				async ({ update }) => {
					confirmDialog?.close();
					await update();
				}}
		>
			<h2 id="confirm-title">{pending.label}</h2>
			<p class="meta">Nothing is sent until you press Send. You can edit the text first.</p>
			<input type="hidden" name="confirmed" value="1" />
			{#if pending.linkA}<input type="hidden" name="linkA" value={pending.linkA} />{/if}
			{#if pending.linkB}<input type="hidden" name="linkB" value={pending.linkB} />{/if}
			{#each pending.ids as id, i (id)}
				<input type="hidden" name="id" value={id} />
				<label>
					<span class="meta">To {byID.get(id)?.title ?? id}</span>
					<textarea name="message" rows="4" maxlength="4000" required bind:value={pending.messages[i]}></textarea>
				</label>
			{/each}
			<div class="modal-foot">
				<button type="button" class="btn ghost" onclick={() => confirmDialog?.close()}>Cancel</button>
				<button class="btn primary">Send</button>
			</div>
		</form>
	{/if}
</dialog>

<dialog class="modal" bind:this={archiveDialog} onclose={() => (archiving = null)} aria-labelledby="archive-title">
	{#if archiving}
		<form
			method="POST"
			action="?/archive"
			class="modal-inner"
			use:enhance={() =>
				async ({ update }) => {
					archiveDialog?.close();
					panel?.close();
					await update();
				}}
		>
			<h2 id="archive-title">Archive “{archiving.title}”?</h2>
			<p class="meta">
				It leaves your thread list in Amp and moves to Done here. Its sub-threads stay as they are. You can unarchive it from
				here or in Amp.
			</p>
			<input type="hidden" name="id" value={archiving.id} />
			<input type="hidden" name="confirmed" value="1" />
			<div class="modal-foot">
				<button type="button" class="btn ghost" onclick={() => archiveDialog?.close()}>Cancel</button>
				<button class="btn primary">Archive</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	/* Phone first; the min-width queries add the rail and wider grids. */
	.shell {
		min-height: 100dvh;
	}
	main {
		min-width: 0;
		max-width: 96rem;
		padding: 1.25rem 1rem 4rem;
	}

	.rail {
		position: fixed;
		inset: 0 auto 0 0;
		z-index: 20;
		width: min(18rem, 85vw);
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
		padding: 1rem;
		background: var(--rail);
		color: var(--rail-fg);
		overflow-y: auto;
		transform: translateX(-100%);
		transition: transform 300ms var(--curve-sheet);
	}
	.rail.open {
		transform: none;
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 10;
		border: 0;
		background: var(--scrim);
		animation: fade 200ms ease-out both;
	}
	@keyframes fade {
		from {
			opacity: 0;
		}
	}
	.rail-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.wordmark {
		font-family: var(--font-serif);
		font-weight: 600;
		font-size: 1.25rem;
		color: var(--rail-fg);
		letter-spacing: -0.01em;
	}
	.rail .btn {
		background: var(--rail-wash);
		border-color: var(--rail-rule);
		color: var(--rail-fg);
	}
	.rail .btn.ghost {
		background: transparent;
		border-color: transparent;
	}
	.rail .meta {
		color: var(--rail-muted);
	}
	.rail-sync {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding-bottom: 1.25rem;
		border-bottom: 1px solid var(--rail-rule);
	}
	.rail-label {
		font-size: var(--text-meta);
		font-weight: 500;
		color: var(--rail-muted);
		margin-bottom: 0.25rem;
	}
	.rail-projects {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.125rem;
	}
	.project {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		width: 100%;
		min-height: 3rem;
		padding: 0 0.5rem;
		border: 0;
		border-radius: var(--radius);
		background: transparent;
		color: var(--rail-muted);
		text-align: left;
		cursor: pointer;
		transition: background-color 150ms ease, color 150ms ease;
	}
	.project.on {
		color: var(--rail-fg);
	}
	.project-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-small);
	}
	.switch {
		position: relative;
		flex: none;
		width: 1.75rem;
		height: 1rem;
		border-radius: 999px;
		background: var(--rail-rule);
		transition: background-color 200ms ease;
	}
	.switch::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: var(--rail-fg);
		transition: transform 200ms var(--curve-enter);
	}
	.project.on .switch {
		background: var(--rail-accent);
	}
	.project.on .switch::after {
		transform: translateX(12px);
		background: var(--rail);
	}
	.count {
		font-size: var(--text-meta);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.rail .count {
		color: var(--rail-muted);
	}
	.rail-foot {
		margin-top: auto;
	}
	@media (hover: hover) and (pointer: fine) {
		.project:hover {
			background: var(--rail-wash);
		}
	}

	.topbar {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin-bottom: 1.25rem;
	}

	.notice.demo-banner {
		background: var(--sunken);
		color: var(--body);
	}
	.notice.demo-banner a {
		color: var(--accent);
		font-weight: 600;
	}
	.how {
		display: grid;
		gap: 1.25rem;
		padding: 1.25rem;
	}
	.how-col {
		display: grid;
		gap: 0.4rem;
		align-content: start;
		min-width: 0;
	}
	.how-col ul {
		margin: 0;
		padding-left: 1.1rem;
		display: grid;
		gap: 0.35rem;
	}
	.notice {
		margin-bottom: 1rem;
		padding: 0.75rem 1rem;
		border-radius: var(--radius);
		background: var(--error-wash);
		color: var(--error-text);
		animation: rise-in 300ms var(--curve-enter) both;
	}
	.notice.ok {
		background: var(--done-wash);
		color: var(--done-text);
	}
	.notice.undo {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding-block: 0.25rem;
	}
	.push {
		margin-left: auto;
	}

	.stats {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.75rem;
	}
	.stat {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		padding: 0.875rem 1rem;
		animation: rise-in 400ms var(--curve-enter) both;
		animation-delay: calc(var(--i) * 60ms);
	}
	.figure {
		font-family: var(--font-serif);
		font-weight: 600;
		font-size: var(--text-figure);
		line-height: 1;
		letter-spacing: -0.03em;
		color: var(--strong);
	}
	.stat.hot {
		background: var(--wash);
		border-color: transparent;
	}
	.stat.hot .figure {
		color: var(--text);
	}
	.brief {
		display: grid;
		gap: 0.75rem;
		padding: 1rem 1.25rem;
	}
	.brief-cols {
		display: grid;
		gap: 1rem;
		grid-template-columns: minmax(0, 1fr);
	}
	.brief-col {
		display: grid;
		gap: 0.35rem;
		align-content: start;
		min-width: 0;
	}
	.brief-col h3 {
		font-size: var(--text-body);
	}
	.brief-list {
		display: grid;
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.brief-list li {
		min-width: 0;
	}
	.brief-item,
	.space-name,
	.quiet-title {
		border: 0;
		background: none;
		cursor: pointer;
	}
	.brief-item {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: calc(100% + 0.8rem);
		min-width: 0;
		min-height: 2rem;
		padding: 0.15rem 0.4rem;
		margin-inline: -0.4rem;
		border-radius: 6px;
		text-align: left;
	}
	.brief-name,
	.quiet-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--strong);
	}
	.space-group {
		display: grid;
		gap: 0.75rem;
		margin-top: 1.25rem;
	}
	.space-head {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 0.5rem 0.75rem;
		padding-left: 0.6rem;
		border-left: 3px solid var(--project, var(--rule));
	}
	.space-name {
		padding: 0;
		text-align: left;
	}
	.space-name h3 {
		border-radius: 6px;
	}
	.quiet-intro {
		margin-bottom: 0.5rem;
	}
	.quiet-list {
		list-style: none;
		margin: 0;
		padding: 0.25rem 0;
	}
	.quiet-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		padding: 0.6rem 1rem;
		border-left: 3px solid var(--project, var(--rule));
	}
	.quiet-row + .quiet-row {
		border-top: 1px solid var(--rule);
	}
	.quiet-title {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex: 1 1 18rem;
		min-width: 0;
		padding: 0;
		text-align: left;
	}
	.quiet-text {
		display: grid;
		min-width: 0;
	}
	.quiet-actions {
		display: flex;
		gap: 0.5rem;
	}
	@media (hover: hover) and (pointer: fine) {
		.brief-item:hover,
		.space-name:hover h3 {
			background: var(--rule);
		}
		.quiet-title:hover .quiet-name {
			text-decoration: underline;
		}
	}

	.section {
		margin-top: 2rem;
	}
	.section-head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		min-height: 3rem;
		padding: 0;
		margin-bottom: 0.5rem;
		border: 0;
		background: none;
		cursor: pointer;
	}
	.chev {
		width: 0.5rem;
		height: 0.5rem;
		border-right: 1.5px solid var(--muted);
		border-bottom: 1.5px solid var(--muted);
		transform: rotate(45deg) translate(-2px, -2px);
		transition: transform 200ms var(--curve-enter);
	}
	.chev.shut {
		transform: rotate(-45deg);
	}
	.section-head .count {
		padding: 0 0.45rem;
		border-radius: var(--radius-sm);
		background: var(--sunken);
	}
	.fold {
		display: grid;
		grid-template-rows: 1fr;
		transition: grid-template-rows 250ms var(--curve-enter), opacity 200ms ease;
	}
	.fold.shut {
		grid-template-rows: 0fr;
		opacity: 0;
	}
	.fold-inner {
		min-height: 0;
		overflow: hidden;
		padding: 2px;
		margin: -2px;
	}

	.grid {
		display: grid;
		gap: 0.75rem;
		grid-template-columns: minmax(0, 1fr);
	}
	.grid > :global(*) {
		animation: rise-in 400ms var(--curve-enter) both;
		animation-delay: calc(var(--i) * 50ms);
	}

	.tile {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.4rem;
		padding: 1rem;
		text-align: left;
		cursor: pointer;
		border-top: 3px solid var(--fill);
		transition: transform 200ms var(--curve-enter), box-shadow 200ms ease;
	}
	.grid.needs {
		position: relative;
	}
	.grid.needs .tile {
		user-select: none;
		-webkit-user-select: none;
	}
	.tile.dragging {
		z-index: 2;
		cursor: grabbing;
		box-shadow: var(--shadow-lift);
		transition: box-shadow 200ms ease;
	}
	.hidden-hint {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.tile-title {
		text-align: left;
		font-family: var(--font-serif);
		font-weight: 600;
		font-size: var(--text-h3);
		line-height: 1.3;
		color: var(--strong);
	}
	.tile-ask {
		color: var(--body);
		flex: 1;
	}
	@media (hover: hover) and (pointer: fine) {
		.tile:hover,
		.goal:hover {
			transform: translateY(-2px);
			box-shadow: var(--shadow-lift);
		}
	}

	.goal {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 1.125rem;
		transition: transform 200ms var(--curve-enter), box-shadow 200ms ease;
	}
	.goal-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.goal-title {
		padding: 0;
		border: 0;
		background: none;
		text-align: left;
		cursor: pointer;
	}
	.goal-title h3 {
		text-decoration: underline;
		text-decoration-color: transparent;
		text-underline-offset: 3px;
		transition: text-decoration-color 150ms ease;
	}
	@media (hover: hover) and (pointer: fine) {
		.goal-title:hover h3 {
			text-decoration-color: var(--muted);
		}
	}
	.goal-summary {
		color: var(--body);
	}

	.mini {
		padding: 0.6rem 0.75rem 0.4rem;
		border-radius: var(--radius);
		background: var(--sunken);
	}
	.mini-track {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-height: 6px;
	}
	.mini-bar {
		position: relative;
		display: block;
		height: 6px;
		border-radius: 3px;
		background: var(--fill);
		transform-origin: left;
		animation: grow 600ms var(--curve-enter) both;
		animation-delay: calc(var(--i, 0) * 50ms + 150ms);
	}
	.mini-bar.sub {
		height: 4px;
		opacity: 0.75;
	}
	@keyframes grow {
		from {
			transform: scaleX(0.2);
			opacity: 0;
		}
	}
	.mini-mark {
		position: absolute;
		top: -3px;
		bottom: -3px;
		width: 2px;
		margin-left: -1px;
		background: var(--strong);
		border-radius: 1px;
	}
	.mini-axis {
		display: flex;
		justify-content: space-between;
		margin-top: 0.35rem;
		font-size: 0.75rem;
	}

	.next {
		color: var(--strong);
	}

	.goal-top-end {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}
	.star {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		margin: -0.5rem -0.5rem -0.5rem 0;
		padding: 0;
		border: 0;
		border-radius: var(--radius);
		background: transparent;
		color: var(--muted);
		cursor: pointer;
		transition:
			color 150ms ease,
			transform 150ms ease-out;
	}
	.star:active {
		transform: scale(0.9);
	}
	.star svg {
		width: 1.125rem;
		height: 1.125rem;
		fill: transparent;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linejoin: round;
		transition: fill 150ms ease;
	}
	.star.on {
		color: var(--accent);
	}
	.star.on svg {
		fill: currentColor;
	}
	@media (hover: hover) and (pointer: fine) {
		.star:hover {
			color: var(--strong);
		}
		.star.on:hover {
			color: var(--accent);
		}
		.goal.wide:hover {
			transform: none;
			box-shadow: var(--shadow);
		}
	}

	.starred-list {
		display: grid;
		gap: 1rem;
		margin-bottom: 1rem;
	}
	.goal.wide {
		display: grid;
		gap: 1.25rem;
		padding: 1.25rem;
	}
	.wide-info {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		min-width: 0;
	}
	.wide-next {
		display: grid;
		gap: 0.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.wide-next li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.wide-subgoals ul {
		margin: 0.25rem 0 0;
		padding-left: 1.1rem;
	}

	.big {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		min-width: 0;
		padding: 1rem 1rem 0.75rem;
		border-radius: var(--radius);
		background: var(--sunken);
	}
	.big-plot {
		--label: 6.5rem;
		position: relative;
		display: grid;
		grid-template-columns: var(--label) minmax(0, 1fr);
		column-gap: 0.75rem;
		row-gap: 0.5rem;
		align-items: center;
		padding-top: 1.75rem;
	}
	.big-guides {
		position: absolute;
		inset: 0 0 1.5rem calc(var(--label) + 0.75rem);
		pointer-events: none;
	}
	.big-guide {
		position: absolute;
		top: 0.5rem;
		bottom: 0;
		width: 1px;
		background: var(--rule);
	}
	.big-mark,
	.ev-n {
		min-width: 1.125rem;
		height: 1.125rem;
		padding: 0 0.25rem;
		border-radius: 999px;
		background: var(--strong);
		color: var(--page);
		font-size: 0.6875rem;
		font-weight: 600;
		line-height: 1.125rem;
		text-align: center;
	}
	.big-mark {
		position: absolute;
		top: 0;
		transform: translateX(-50%);
	}
	.ev-n.repeat {
		visibility: hidden;
	}
	.big-label {
		padding: 0;
		border: 0;
		background: none;
		color: var(--body);
		text-align: left;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.big-label.sub {
		padding-left: 0.75rem;
		color: var(--muted);
	}
	.big-lane {
		position: relative;
		display: flex;
	}
	.big .mini-bar {
		height: 8px;
		border-radius: 4px;
	}
	.big .mini-bar.sub {
		height: 6px;
	}
	.big-axis {
		grid-column: 2;
		display: flex;
		justify-content: space-between;
		font-size: 0.75rem;
	}
	.events {
		display: grid;
		gap: 0.5rem 1rem;
		margin: 0;
		padding: 0.75rem 0 0;
		border-top: 1px solid var(--rule);
		list-style: none;
	}
	.events li {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
	}
	.ev-n {
		flex: none;
		margin-top: 0.1rem;
	}
	.ev-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	@media (min-width: 40rem) {
		.big-plot {
			--label: 10rem;
		}
		.events {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (min-width: 64rem) {
		.goal.wide {
			grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
			gap: 2rem;
			padding: 1.5rem;
		}
	}
	.next-label {
		display: inline-block;
		margin-right: 0.35rem;
		padding: 0 0.4rem;
		border-radius: var(--radius-sm);
		background: var(--needs_you-wash);
		color: var(--needs_you-text);
		font-size: var(--text-meta);
		font-weight: 500;
	}

	.kids {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: 1px solid var(--rule);
	}
	.kids li + li {
		border-top: 1px solid var(--rule);
	}
	.kid {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		width: 100%;
		min-height: 2.5rem;
		padding: 0.25rem 0;
		border: 0;
		background: none;
		text-align: left;
		cursor: pointer;
		font-size: var(--text-small);
	}
	.kid-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.goal-foot {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: auto;
		padding-top: 0.25rem;
	}

	.pair {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 1rem;
	}
	.pair-threads {
		display: grid;
		gap: 0.25rem;
	}
	.pair-thread {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
		padding: 0.25rem 0;
		border: 0;
		background: none;
		text-align: left;
		cursor: pointer;
		color: var(--strong);
		font-weight: 500;
	}
	.actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}

	.empty {
		padding: 1rem;
		color: var(--muted);
	}

	.timeline {
		padding: 1rem;
	}
	.tl-grid {
		display: grid;
		grid-template-columns: 7rem minmax(0, 1fr);
	}
	.axis {
		grid-column: 2;
		position: relative;
		height: 1.5rem;
		font-size: 0.75rem;
		color: var(--muted);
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
	.tl-label {
		min-height: 2.25rem;
		padding: 0 0.75rem 0 calc(var(--depth) * 0.75rem);
		border: 0;
		border-top: 1px solid var(--rule);
		background: none;
		text-align: left;
		cursor: pointer;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-meta);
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
		top: 0.7rem;
		height: 0.8rem;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: var(--fill);
		cursor: pointer;
	}
	.bar.sub {
		top: 0.85rem;
		height: 0.5rem;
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

	/* The detail panel: a wide sheet from the right, not a narrow pop-up. */
	.panel {
		margin: 0 0 0 auto;
		padding: 0;
		width: 100%;
		max-width: min(84rem, 100%);
		height: 100dvh;
		max-height: 100dvh;
		border: 0;
		background: var(--page);
		color: var(--body);
		box-shadow: var(--shadow-paper);
	}
	.panel[open] {
		animation: sheet-in 350ms var(--curve-sheet) both;
	}
	.panel::backdrop {
		background: var(--scrim);
		animation: fade 250ms ease-out both;
	}
	@keyframes sheet-in {
		from {
			transform: translateX(6%);
			opacity: 0;
		}
	}
	.panel-inner {
		display: flex;
		flex-direction: column;
		height: 100%;
	}
	.panel-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 1rem;
		padding: 1.25rem 1.25rem 1rem;
		background: var(--card);
		border-bottom: 1px solid var(--rule);
	}
	.panel-title {
		display: grid;
		justify-items: start;
		gap: 0.35rem;
		min-width: 0;
	}
	.panel-body {
		flex: 1;
		overflow-y: auto;
		display: grid;
		gap: 1rem;
		padding: 1.25rem;
		align-content: start;
	}
	.panel-col {
		display: grid;
		gap: 1rem;
		align-content: start;
		min-width: 0;
	}
	.panel-col > :global(*) {
		animation: rise-in 400ms var(--curve-enter) both;
	}
	.panel-col > :global(:nth-child(2)) {
		animation-delay: 60ms;
	}
	.panel-col > :global(:nth-child(3)) {
		animation-delay: 120ms;
	}
	.panel-col > :global(:nth-child(4)) {
		animation-delay: 180ms;
	}
	.block {
		display: grid;
		gap: 0.6rem;
		padding: 1.125rem;
		background: var(--card);
		border: 1px solid var(--rule);
		border-radius: var(--radius);
	}
	.block h3 {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		font-size: var(--text-h3);
	}
	.block {
		padding: 1rem 1.125rem;
	}
	.answer {
		display: grid;
		gap: 0.6rem;
		white-space: pre-line;
	}
	.answer table {
		border-collapse: collapse;
		white-space: normal;
	}
	.answer th,
	.answer td {
		padding: 0.3rem 0.75rem 0.3rem 0;
		border-bottom: 1px solid var(--rule);
		text-align: left;
		vertical-align: top;
	}
	.answer th {
		color: var(--muted);
		font-weight: 500;
	}
	.answer.folded {
		max-height: 14rem;
		overflow: hidden;
		mask-image: linear-gradient(to bottom, #000 70%, transparent);
	}
	.more {
		justify-self: start;
		padding-inline: 0;
	}
	.subgoals {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.subgoals li {
		padding-left: calc(var(--depth, 0) * 1rem);
		border-top: 1px solid var(--rule);
	}
	.subgoals li:first-child {
		border-top: 0;
	}
	.subgoal {
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
		width: 100%;
		padding: 0.6rem 0.25rem;
		border: 0;
		border-radius: var(--radius-sm);
		background: none;
		text-align: left;
		cursor: pointer;
	}
	.subgoal .dot {
		margin-top: 0.45rem;
	}
	.subgoal-text {
		display: grid;
		gap: 0.1rem;
		min-width: 0;
	}
	.subgoal-title {
		color: var(--strong);
		font-weight: 500;
	}
	@media (hover: hover) and (pointer: fine) {
		.subgoal:hover {
			background: var(--sunken);
		}
	}

	.goal,
	.tile {
		border-left: 3px solid var(--project, var(--rule));
	}
	.goal {
		cursor: pointer;
	}
	.proj-dot {
		display: inline-block;
		width: 0.5rem;
		height: 0.5rem;
		margin-right: 0.35rem;
		border-radius: 50%;
		background: var(--project);
	}
	.tl-label::before {
		content: '';
		display: inline-block;
		width: 0.5rem;
		height: 0.5rem;
		margin-right: 0.4rem;
		border-radius: 50%;
		background: var(--project);
	}
	.panel-head {
		border-left: 4px solid var(--project);
	}

	.project-row {
		display: flex;
		align-items: center;
	}
	.project-row > form {
		flex: 1;
		min-width: 0;
	}
	.swatch-pick {
		position: relative;
	}
	.swatch-pick summary {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.75rem;
		list-style: none;
		cursor: pointer;
	}
	.swatch-pick summary::-webkit-details-marker {
		display: none;
	}
	.swatch {
		display: block;
		width: 0.875rem;
		height: 0.875rem;
		padding: 0;
		border: 2px solid transparent;
		border-radius: 50%;
		background: var(--project);
		cursor: pointer;
	}
	.swatches {
		position: absolute;
		right: 0;
		top: 100%;
		z-index: 5;
		display: grid;
		grid-template-columns: repeat(4, 2rem);
		gap: 0.4rem;
		padding: 0.6rem;
		background: var(--card);
		border: 1px solid var(--rule);
		border-radius: var(--radius);
		box-shadow: var(--shadow-lift);
		animation: rise-in 150ms var(--curve-enter) both;
	}
	.swatches .swatch {
		width: 2rem;
		height: 2rem;
	}
	.swatches .swatch.on {
		border-color: var(--strong);
		box-shadow: inset 0 0 0 2px var(--card);
	}
	.panel-foot {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		padding: 0.875rem 1.25rem;
		background: var(--card);
		border-top: 1px solid var(--rule);
	}
	.inline {
		display: flex;
		gap: 0.5rem;
	}
	.story {
		list-style: none;
		margin: 0.25rem 0 0;
		padding: 0 0 0 1.25rem;
		display: grid;
		gap: 0.75rem;
		position: relative;
	}
	.story::before {
		content: '';
		position: absolute;
		left: 0.3rem;
		top: 0.4rem;
		bottom: 0.4rem;
		width: 1px;
		background: var(--rule);
	}
	.story li {
		position: relative;
		display: grid;
		gap: 0.1rem;
		justify-items: start;
	}
	.story-dot {
		position: absolute;
		left: -1.25rem;
		top: 0.3rem;
		width: 0.6rem;
		height: 0.6rem;
		border-radius: 50%;
		background: var(--card);
		border: 2px solid var(--idle);
	}
	.story li.current .story-dot {
		background: var(--fill);
		border-color: var(--fill);
	}
	.actions-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.actions-list li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.5rem 0;
	}
	.actions-list li + li {
		border-top: 1px solid var(--rule);
	}
	.row-btns {
		display: flex;
		gap: 0.25rem;
	}
	.struck {
		text-decoration: line-through;
		color: var(--muted);
	}
	.spaced {
		justify-self: start;
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
		text-align: left;
		text-decoration: underline;
		text-decoration-color: var(--rule);
		text-underline-offset: 3px;
	}

	.modal {
		padding: 0;
		width: calc(100vw - 2rem);
		max-width: 36rem;
		border: 0;
		border-radius: var(--radius);
		background: var(--card);
		color: var(--body);
		box-shadow: var(--shadow-paper);
	}
	.modal[open] {
		animation: pop-in 250ms var(--curve-enter) both;
	}
	.modal::backdrop {
		background: var(--scrim);
		animation: fade 200ms ease-out both;
	}
	@keyframes pop-in {
		from {
			opacity: 0;
			transform: scale(0.96);
		}
	}
	.modal-inner {
		display: grid;
		gap: 0.75rem;
		padding: 1.5rem;
	}
	.modal label {
		display: grid;
		gap: 0.25rem;
	}
	.modal-foot {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}

	@media (min-width: 40rem) {
		.how {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.brief-cols {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.grid.needs,
		.grid.goals,
		.grid.related {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.tl-grid {
			grid-template-columns: 13rem minmax(0, 1fr);
		}
		.axis span:nth-child(2),
		.axis span:nth-child(4) {
			display: inline;
		}
	}
	@media (min-width: 64rem) {
		.shell {
			display: grid;
			grid-template-columns: 16rem minmax(0, 1fr);
			background: linear-gradient(to right, var(--rail) 16rem, transparent 16rem);
		}
		.rail {
			position: sticky;
			top: 0;
			height: 100dvh;
			width: auto;
			transform: none;
			transition: none;
		}
		.rail-close,
		.menu,
		.scrim {
			display: none;
		}
		main {
			padding: 2rem 2.5rem 4rem;
		}
		.grid.needs {
			grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
		}
		.grid.goals {
			grid-template-columns: repeat(auto-fill, minmax(21rem, 1fr));
		}
		.grid.related {
			grid-template-columns: repeat(auto-fill, minmax(24rem, 1fr));
		}
		/* The panel fits the window: each column fills the height and only its long list scrolls. */
		.panel-body {
			grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
			grid-template-rows: minmax(0, 1fr);
			overflow: hidden;
			padding: 1.25rem 1.5rem;
			gap: 1.25rem;
		}
		.panel-col {
			display: flex;
			flex-direction: column;
			min-height: 0;
			overflow-y: auto;
		}
		.panel-col > .block {
			flex: none;
		}
		.panel-col > .block.grow {
			flex: 1 1 0;
			min-height: 12rem;
			overflow-y: auto;
			align-content: start;
		}
		.panel-head,
		.panel-foot {
			padding-inline: 1.5rem;
		}
	}
</style>
