import { existsSync, readFileSync } from 'node:fs';
import { env } from '$env/dynamic/private';

export interface HQConfig {
	/** IANA time zone used for times on the page, such as the overnight card. */
	timeZone: string;
	/** Projects to show the first time they appear. Empty shows every project. */
	projects: string[];
	/** Threads updated within this many days count as active. */
	activeDays: number;
	/** Seconds between checks for changed threads while the app runs. */
	pollSeconds: number;
}

const DEFAULTS: HQConfig = { timeZone: 'UTC', projects: [], activeDays: 14, pollSeconds: 60 };

/**
 * On a Box the settings arrive as the HQ_CONFIG environment variable, which `npm run setup` and
 * `npm run deploy` copy from hq.config.json, because hq.config.json itself is never committed.
 */
function load(): HQConfig {
	let raw: Partial<HQConfig> & Record<string, unknown> = {};
	if (env.HQ_CONFIG?.trim()) raw = JSON.parse(env.HQ_CONFIG);
	else if (existsSync('hq.config.json')) raw = JSON.parse(readFileSync('hq.config.json', 'utf8'));
	const app = (raw.app ?? raw) as Partial<HQConfig>;
	return {
		timeZone: app.timeZone || DEFAULTS.timeZone,
		projects: Array.isArray(app.projects) ? app.projects : DEFAULTS.projects,
		activeDays: Number(app.activeDays) || DEFAULTS.activeDays,
		pollSeconds: Number(app.pollSeconds) || DEFAULTS.pollSeconds
	};
}

export const config = load();
