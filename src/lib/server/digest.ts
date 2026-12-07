// Turns a thread's messages into a goal, a summary and next actions without a model call.
// Amp agents open each final answer with its conclusion and end it with suggested replies,
// so the last answer already carries most of what the HQ needs.

export interface NextAction {
	text: string;
	/** A message the HQ can send to the thread for this action, after the user confirms it. */
	send?: string;
}

type Content = string | { type: string; text?: string }[];

export function messageText(content: Content): string {
	if (typeof content === 'string') return content;
	return content
		.filter((part) => part.type === 'text' && part.text)
		.map((part) => part.text)
		.join('\n\n');
}

/**
 * Threads a thread started, from the results of its create_thread calls, which say "Created thread
 * T-...". The parent's history is the only place that still lists children that were archived.
 */
export function startedThreads(messages: { content: Content }[]): string[] {
	const ids = new Set<string>();
	for (const message of messages) {
		if (typeof message.content === 'string') continue;
		for (const part of message.content) {
			if (part.type !== 'tool_result') continue;
			for (const match of JSON.stringify(part).matchAll(/Created thread (T-[0-9a-f-]{36})/g)) ids.add(match[1]);
		}
	}
	return [...ids];
}

const SUGGESTED = /<suggested-replies>([\s\S]*?)<\/suggested-replies>/i;

export function suggestedReplies(text: string): string[] {
	const block = text.match(SUGGESTED)?.[1] ?? '';
	return block
		.split('\n')
		.map((line) => line.replace(/\*\*/g, '').trim())
		.filter(Boolean);
}

/** Markdown and Amp markup reduced to plain sentences. */
export function plain(text: string): string {
	return text
		.replace(SUGGESTED, '')
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/<\/?[a-z_][\w-]*(?:\s[^>]*)?>/gi, ' ')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/@\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\s*\(?@user_\w+\)?/g, '')
		.replace(/https?:\/\/\S+/g, (url) => url.replace(/^https?:\/\/(www\.)?/, '').split(/[?#]/)[0])
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_`]+/g, '')
		.replace(/[ \t]+/g, ' ')
		.trim();
}

function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, max);
	const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '));
	return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}...`;
}

function paragraphs(text: string): string[] {
	return plain(text)
		.split(/\n\s*\n/)
		.map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
		.filter((p) => p.length > 0);
}

/**
 * The whole last answer as plain paragraphs for the details panel. Lists and table rows keep their
 * own lines; code, gallery markers and suggested replies are left out.
 */
export function answerParagraphs(lastAssistantText: string): string[] {
	return plain(lastAssistantText)
		.split(/\n\s*\n/)
		.map((block) =>
			block
				.split('\n')
				.map((line) => line.trim())
				.filter((line) => line && !/^:::/.test(line) && !/^\|?[\s:|-]+\|?$/.test(line))
				.map((line) => (line.startsWith('|') ? line.replace(/^\||\|$/g, '').trim().replace(/\s*\|\s*/g, ' | ') : line))
				.join('\n')
		)
		.filter(Boolean);
}

/** The first sentence of the first message, which states what the thread was started for. */
export function goalFromFirstMessage(firstUserText: string, title: string): string {
	const first = paragraphs(firstUserText)[0] ?? '';
	const sentence = (first.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? first).replace(/:?\s+\d+\.$/, '.');
	return clip(sentence || title || 'Untitled thread', 160);
}

/** The opening of the last answer, which Amp agents write as the result in one or two sentences. */
export function summaryFromAnswer(lastAssistantText: string): string {
	const first = paragraphs(lastAssistantText).find((p) => !/^[-|>]/.test(p)) ?? '';
	return clip(first.replace(/:$/, '.'), 320);
}

function openQuestion(lastAssistantText: string): string | null {
	const parts = paragraphs(lastAssistantText);
	const last = parts[parts.length - 1] ?? '';
	if (!last.includes('?')) return null;
	const question = last.match(/[^.!?]*\?/g)?.pop()?.trim();
	return question ? clip(question, 200) : null;
}

export function nextActions(input: {
	state: string;
	unread: boolean;
	lastAssistantText: string;
	archived: boolean;
}): NextAction[] {
	if (input.archived) return [];
	if (input.state === 'awaiting_approval') return [{ text: 'Approve or reject the waiting tool call in Amp' }];
	if (input.state === 'error') return [{ text: 'Open the thread, read the error and retry', send: 'Retry the last step.' }];
	if (input.state === 'working') return [];
	const actions: NextAction[] = [];
	const question = openQuestion(input.lastAssistantText);
	if (question) actions.push({ text: `Answer: ${question}` });
	for (const reply of suggestedReplies(input.lastAssistantText)) {
		actions.push({ text: reply, send: reply });
	}
	if (actions.length === 0 && input.unread) actions.push({ text: 'Read the latest answer' });
	return actions.slice(0, 4);
}

export function needsYou(state: string, actions: NextAction[]): boolean {
	return state === 'awaiting_approval' || state === 'error' || actions.some((a) => a.text.startsWith('Answer:'));
}

const STOP = new Set(
	`a an and are as at be but by can do for from has have how i in into is it its me my no not of on or our so that the
	their them then there this to up use was we what when where which who why will with you your yes add make
	thread threads amp check build fix new now just also all any each one two get set run see show still them`.split(/\s+/)
);

export function keywords(text: string): Set<string> {
	const words = plain(text)
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((w) => w.length > 3 && !STOP.has(w) && !/^\d+$/.test(w));
	return new Set(words);
}

/** Shared topic words when two threads look like the same work, otherwise null. */
export function overlap(a: Set<string>, b: Set<string>): string[] | null {
	const shared = [...a].filter((w) => b.has(w));
	const smaller = Math.min(a.size, b.size);
	if (shared.length >= 3 && smaller > 0 && shared.length / smaller >= 0.3) return shared.slice(0, 6);
	return null;
}
