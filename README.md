# AMP HQ

One private page that knows all your active Amp threads, Spaces and sub-threads across projects. It tracks a goal for each thread, says in a sentence what happened, suggests the next action, and draws a timeline of the last two weeks. Thread details open in a pop-up, and you can switch projects on and off.

It runs on your own small Amp Box and reads your threads from Amp's API with your own access key. Your threads don't change, and they don't need to report to it. Each morning when the Box starts, it catches up on everything that changed while it was off.

## What you need

1. An Amp account that can pay for a Box. Amp Free's daily credits don't pay for Boxes, and creating one needs at least $2 of credits. In a workspace, the Box is billed to the workspace, and its admins must allow **Allow Users to Create Boxes**.
2. The Amp CLI, installed and signed in with `amp login`, on Linux x64 (Box deploys build there). Without a terminal, an Amp thread can run the setup for you; see "Have Amp set it up" below.
3. Node.js 22.5 or newer (for its built-in SQLite) and pnpm.
4. A GitHub account, to copy this template.

Running costs: a `b1.tiny` Box on 12 hours a day is $9 per 30 days at list price.

## Set it up

1. Click **Use this template** on GitHub and create your own repository. Clone it and run `pnpm install`.
   You should see pnpm finish without errors.
2. Create an access key: in Amp, open [Settings, Security](https://ampcode.com/settings/security#access-token) and create an access token. Keep the page open; you paste the key in step 3.
   The HQ needs to read your threads. The "Send" buttons also post messages to threads for you, after you confirm each one.
3. Run `npm run setup` and answer the questions: your Amp username, the Box name, your time zone, the hours the Box runs, its size, which projects to show (as `owner/repo`), and your Amp colour palette.
   You should see the app build and deploy, then a hidden prompt for the access key, then `Done. Open https://hq--<username>.onamp.dev`.
4. Open that URL.
   You should see Amp's sign-in, then the HQ. The first sync reads the last 14 days of threads, so it can take a minute to fill in.

Setup writes your answers to `hq.config.json`, which stays out of Git. Your access key is stored only as a secret on your Box (`HQ_AMP_TOKEN`); it is never printed or written to the repository.

### Have Amp set it up

In an Amp thread on your copy of this repository, paste:

```text
Set up my AMP HQ from this repo, following its README. Create a personal b1.tiny Box for it, deploy it privately as "hq", ask me for my Amp access key with the secret tool and store it as HQ_AMP_TOKEN on the deployment, store my settings as HQ_CONFIG, and schedule the Box from 07:00 to 19:00 in my time zone.
```

## Update

Pull the template's changes into your copy, push, and run `npm run deploy`. Your settings and database stay as they are.

## What's on the page

- **Menu:** a switch per project and Sync now. On a phone it opens from the Projects button.
- **Morning brief:** one card with what finished, the top 5 threads that need you (in your order) and what went quiet since the HQ last stopped, covering at least the last 12 hours. Schedules aren't in it, because Amp's API can't list them.
- **Top:** how many threads need you, how many are working and how many goals are open.
- **Needs you:** a card per thread waiting on you, with what it's waiting for. Drag the cards, or use the arrow keys, to set their order.
- **Goals:** grouped by Space, with threads outside a Space in their own group. A card per goal with its goal, summary, next step, sub-threads and its own timeline: a bar per thread and a mark where the goal changed. Click a card anywhere to open its details. Star a goal to pin it at the top as a full-width card with numbered key events.
- **Quiet for 3+ days:** open threads with no activity in 3 days or more, quietest first. Each has Open in Amp, to archive or snooze it there, and Send next step.
- **Project colours:** each project gets a colour from a set of eight that go together, shown on its cards, timeline rows and details. Click the dot next to a project in the menu to pick another.
- **These look related:** threads in the same project with overlapping topics. "Link and tell both" saves the link and, after you confirm the text, sends each thread a short note about the other.
- **Last 14 days:** a bar per thread from when it started to its last update, coloured by state.
- **Details:** a panel from the right that fits the window. On the left: the goal (editable), what happened, and the goal timeline with every sub-thread and its key events. On the right: next actions with a Send button, sub-goals (every sub-thread the goal started, finished and archived ones included, each with its outcome, plus ones you add by hand), links, the Space or thread it belongs under, Open in Amp, and Archive in Amp. Archive in Amp asks first. Amp doesn't let access keys archive threads, so when it refuses, the HQ links you to the thread in Amp to archive it there, and shows it as Done after its next sync.

Every section folds, and the HQ remembers which ones you folded.

Nothing is ever sent to a thread without you pressing Send in a confirm step.

## How it works

- **Threads** come from `GET /api/v2/user/threads`, details from `/threads/{id}/metadata`, and messages from `/threads/{id}/messages`. The HQ remembers the last message it read in each thread and reads only newer ones.
- **Projects** come from the repository each thread started in, as `owner/repo`. Threads without one show as "No repository".
- **Spaces and sub-threads** come from each thread's parent. A Space is a thread, so threads it starts sit under it. A thread you moved into a Space by hand can be put under it in its pop-up. Amp's API doesn't mark which threads are Spaces, so the HQ spots one by the setup message Amp sends as its first message.
- **Goal** is the first sentence of the thread's first message. When you start new work in a thread ("Now build...", "Next, add..."), the HQ replaces the goal with the new one and keeps the old one in its history. A thread that starts sub-threads keeps its goal, because new work there is a sub-goal.
- **Sub-goals** come from the threads a thread started. Amp's thread list leaves out archived threads, so the HQ reads each parent's history for the threads it created and fetches those directly.
- **Summary and next actions** come from the thread's last answer: its opening paragraph on cards, the whole answer in the details panel (long ones fold behind Show more), any question it ends on, and its suggested replies. This needs no model call, so it costs nothing.
- **Catching up:** the HQ saves the time of each sync. On start it pages through your threads newest first and stops at the first one older than that time, then checks again every minute.

Settings in `hq.config.json`, under `app`: `timeZone`, `projects` (shown the first time they appear; empty shows all), `activeDays` (default 14), `pollSeconds` (default 60) and `theme` (default `daydream`).

## records.json

`/records.json` returns every thread the page shows, in one plain format, so other tools can read it:

```json
{
	"version": 1,
	"records": [
		{
			"id": "T-...",
			"source": "amp",
			"url": "https://ampcode.com/threads/T-...",
			"title": "Checkout redesign",
			"project": "acme/web",
			"parent": "T-... or null",
			"goal": "Redesign the checkout page so payment errors show inline.",
			"goal_history": [{ "goal": "...", "replacedAt": "2026-12-07T09:00:00.000Z" }],
			"status": "working | needs_you | error | idle | done",
			"summary": "Payment errors now show inline under the card field.",
			"answer": ["Payment errors now show inline under the card field.", "More detail here."],
			"next_actions": [{ "text": "Deploy it to staging", "send": "Deploy it to staging" }],
			"links": ["T-..."],
			"created_at": "...",
			"updated_at": "...",
			"subgoals": [{ "id": 1, "text": "...", "done": false }],
			"unread": false,
			"archived": false,
			"starred": false
		}
	]
}
```

## Design

The look follows the design language of [Foundry](https://github.com/steddle/foundry) (MIT): Spectral for headings and figures, Chivo for text. The fonts in `static/fonts` are under the SIL Open Font License; their licence files sit beside them.

The colours follow your Amp colour palette, which you pick in [Settings, Appearance](https://ampcode.com/settings/appearance#color-palette). Amp's API doesn't share that choice, so set the same one as `theme` in `hq.config.json`: `daydream`, `deadpan`, `reibey-red`, `remarkable-dusk`, `downtown`, `glass-steagall-blue` or `lights-out`. Light or dark follows your device.

## Demo

`HQ_DEMO=1` serves invented threads and never calls Amp, so the page can be shared. Deploy it as its own public app, separate from a private HQ:

```sh
amp boxes deploy --on <namespace>/<box> --name demo --public
```

Then set `HQ_DEMO=1` on that deployment and deploy again. The private HQ is a different deployment and is untouched.

## Develop

```sh
pnpm install
pnpm check
pnpm test
```

`pnpm test` builds the app and runs `tests/app.test.mjs` against the production build with a mocked Amp API. To run it locally against your real threads, put your key in `.env` as `HQ_AMP_TOKEN=...` and run `pnpm dev`.
