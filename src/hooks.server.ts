import type { Handle, ServerInit } from '@sveltejs/kit';
import { building } from '$app/environment';
import { env } from '$env/dynamic/private';
import { startSync } from '$lib/server/sync';
import { config } from '$lib/server/config';

// The app relies on the Box deployment being private (`--private`): Amp signs the visitor in and
// lets only the Box's owner through, so the app itself has no login.
export const init: ServerInit = () => {
	if (!building && env.HQ_SYNC !== 'off' && !config.demo) startSync();
};

export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%hq.theme%', config.theme)
	});
	if (!event.url.pathname.startsWith('/_app/')) {
		response.headers.set('cache-control', 'private, no-store');
	}
	return response;
};
