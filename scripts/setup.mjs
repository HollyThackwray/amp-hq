#!/usr/bin/env node
// `npm run setup`: asks six questions, writes hq.config.json, creates the Box, stores the access
// key and settings on it, deploys privately and sets the schedule. Safe to run again.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const CONFIG = 'hq.config.json';
const SIZES = ['b1.tiny', 'b1.small', 'b1.medium', 'b1.large'];
const THEMES = ['daydream', 'deadpan', 'reibey-red', 'remarkable-dusk', 'downtown', 'glass-steagall-blue', 'lights-out'];

function fail(message) {
	console.error(`\n${message}`);
	process.exit(1);
}

function amp(args, { input, quiet } = {}) {
	const result = spawnSync('amp', args, { input, encoding: 'utf8', stdio: [input ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit', 'pipe'] });
	if (result.error) fail('The Amp CLI is not installed. Install it from https://ampcode.com/install, run `amp login`, then run `npm run setup` again.');
	if (result.status !== 0) fail(`amp ${args.join(' ')} failed:\n${result.stderr}`);
	return result.stdout ?? '';
}

async function ask(rl, question, fallback) {
	const answer = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim();
	return answer || fallback || '';
}

/** Reads a line without echoing it, so the access key never shows on screen. */
async function askHidden(question) {
	stdout.write(`${question}: `);
	if (!stdin.isTTY) {
		const rl = createInterface({ input: stdin });
		for await (const line of rl) { rl.close(); return line.trim(); }
		return '';
	}
	stdin.setRawMode(true);
	stdin.resume();
	let value = '';
	return new Promise((resolve) => {
		const onData = (chunk) => {
			for (const char of chunk.toString('utf8')) {
				if (char === '\r' || char === '\n') {
					stdin.setRawMode(false);
					stdin.pause();
					stdin.off('data', onData);
					stdout.write('\n');
					return resolve(value.trim());
				}
				if (char === '\u0003') process.exit(130);
				if (char === '\u007f') value = value.slice(0, -1);
				else value += char;
			}
		};
		stdin.on('data', onData);
	});
}

async function checkToken(token) {
	const response = await fetch('https://ampcode.com/api/v2/user/threads?limit=1', {
		headers: { authorization: `Bearer ${token}` }
	});
	if (response.ok) return;
	fail(`Amp refused the access key (${response.status}). Create a new one in Settings, Security (https://ampcode.com/settings/security#access-token) and run setup again.`);
}

function line(text = '') {
	console.log(text);
}

line('AMP HQ setup\n');
amp(['boxes', 'list'], { quiet: true });

const saved = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : {};
const rl = createInterface({ input: stdin, output: stdout });
const username = await ask(rl, 'Your Amp username (Settings, Profile)', saved.box?.namespace);
if (!/^[\w.-]+$/.test(username)) fail('That does not look like an Amp username.');
const box = await ask(rl, '1. Box name', saved.box?.name ?? 'amp-hq');
const timeZone = await ask(rl, '2. Time zone (IANA, such as Europe/Berlin)', saved.app?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
const hours = await ask(rl, '3. Hours the Box runs each day, HH:MM-HH:MM, or "always"', saved.box?.schedule ? `${saved.box.schedule.on}-${saved.box.schedule.off}` : '07:00-19:00');
const size = await ask(rl, `4. Box size (${SIZES.join(', ')})`, saved.box?.size ?? 'b1.tiny');
const projects = await ask(rl, '5. Projects to show, as owner/repo separated by commas, or empty for all', (saved.app?.projects ?? []).join(', '));
const theme = (
	await ask(rl, `6. Your Amp colour palette, from https://ampcode.com/settings/appearance (${THEMES.join(', ')})`, saved.app?.theme ?? 'daydream')
)
	.toLowerCase()
	.replace(/[\s_]+/g, '-');
rl.close();

if (!SIZES.includes(size)) fail(`Size must be one of ${SIZES.join(', ')}.`);
if (!THEMES.includes(theme)) fail(`Palette must be one of ${THEMES.join(', ')}.`);
let schedule = null;
if (hours !== 'always') {
	const match = hours.match(/^(\d\d:\d\d)\s*-\s*(\d\d:\d\d)$/);
	if (!match) fail('Hours must look like 07:00-19:00, or "always".');
	schedule = { on: match[1], off: match[2] };
}
try {
	new Intl.DateTimeFormat('en', { timeZone });
} catch {
	fail(`${timeZone} is not an IANA time zone.`);
}

const config = {
	box: { namespace: username, name: box, deployment: saved.box?.deployment ?? 'hq', size, schedule },
	app: {
		timeZone,
		projects: projects.split(',').map((p) => p.trim()).filter(Boolean),
		activeDays: saved.app?.activeDays ?? 14,
		pollSeconds: saved.app?.pollSeconds ?? 60,
		theme
	}
};
writeFileSync(CONFIG, `${JSON.stringify(config, null, '\t')}\n`);
line(`\nWrote ${CONFIG}.`);

const selector = `${username}/${box}`;
const deployment = config.box.deployment;

line(`\nCreating ${selector} if needed and deploying (this builds the app first)...`);
const existing = JSON.parse(amp(['boxes', 'list'], { quiet: true }) || '[]');
const boxExists = existing.some((b) => `${b.namespace}/${b.name}` === selector || b.selector === selector);
amp(['boxes', 'deploy', '--on', selector, '--name', deployment, '--private', ...(boxExists ? [] : ['--create', '--size', size])]);

const token = await askHidden('\nPaste your Amp access key (Settings, Security, Access Token); it is not shown');
if (!token) fail('No access key given.');
await checkToken(token);
const dir = mkdtempSync(join(tmpdir(), 'amp-hq-'));
const file = join(dir, 'token');
try {
	writeFileSync(file, token, { mode: 0o600 });
	amp(['secrets', 'set', 'HQ_AMP_TOKEN', '--box', selector, '--deployment', deployment, '--secret', '--data-file', file], { quiet: true });
} finally {
	rmSync(dir, { recursive: true, force: true });
}
amp(['secrets', 'set', 'HQ_CONFIG', '--box', selector, '--deployment', deployment, '--env', '--data-file', '-'], {
	input: JSON.stringify(config),
	quiet: true
});
line('Stored the access key and settings on the Box.');

line('\nDeploying again so the app sees them...');
amp(['boxes', 'deploy']);

if (schedule) {
	amp(['boxes', 'schedule', selector, '--on', schedule.on, '--off', schedule.off, '--tz', timeZone]);
	line(`Scheduled: on at ${schedule.on}, off at ${schedule.off}, ${timeZone}.`);
} else {
	amp(['boxes', 'schedule', selector, '--clear']);
}

const deployments = JSON.parse(amp(['boxes', 'deployments', selector], { quiet: true }) || '[]');
const url = deployments.find((d) => d.name === deployment)?.url ?? `https://${deployment}--${username}.onamp.dev`;
line(`\nDone. Open ${url} and sign in to Amp. Only you can open it.`);
