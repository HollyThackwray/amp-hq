#!/usr/bin/env node
// `npm run deploy`: copies hq.config.json to the Box's HQ_CONFIG setting, then deploys the pushed code.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

if (!existsSync('hq.config.json')) {
	console.error('No hq.config.json yet. Run `npm run setup` first.');
	process.exit(1);
}
const config = JSON.parse(readFileSync('hq.config.json', 'utf8'));
const selector = `${config.box.namespace}/${config.box.name}`;

function amp(args, input) {
	const result = spawnSync('amp', args, { input, stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'] });
	if (result.status !== 0) process.exit(result.status ?? 1);
}

amp(['secrets', 'set', 'HQ_CONFIG', '--box', selector, '--deployment', config.box.deployment, '--env', '--data-file', '-'], JSON.stringify(config));
amp(['boxes', 'deploy', '--on', selector, '--name', config.box.deployment]);
