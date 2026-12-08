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
	/** The Amp colour palette to match, from Settings, Appearance. Amp's API does not expose it. */
	theme: Theme;
	/** Serve invented data and never call Amp. For the public demo, not a real HQ. */
	demo: boolean;
}

export const THEMES = [
	'daydream',
	'deadpan',
	'reibey-red',
	'remarkable-dusk',
	'downtown',
	'glass-steagall-blue',
	'lights-out'
] as const;
export type Theme = (typeof THEMES)[number];

const DEFAULTS: HQConfig = { timeZone: 'UTC', projects: [], activeDays: 14, pollSeconds: 60, theme: 'daydream', demo: false };

function theme(value: unknown): Theme {
	const slug = String(value ?? '')
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-');
	if (!slug) return DEFAULTS.theme;
	if ((THEMES as readonly string[]).includes(slug)) return slug as Theme;
	throw new Error(`hq.config.json: theme must be one of ${THEMES.join(', ')}; got "${value}".`);
}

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
		pollSeconds: Number(app.pollSeconds) || DEFAULTS.pollSeconds,
		theme: theme(app.theme),
		demo: app.demo === true || env.HQ_DEMO === '1'
	};
}

export const config = load();
