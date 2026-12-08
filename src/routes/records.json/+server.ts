import { json } from '@sveltejs/kit';
import { config } from '$lib/server/config';
import { demoRecords } from '$lib/server/demo';
import { listRecords } from '$lib/server/records';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => json({ version: 1, records: config.demo ? demoRecords() : listRecords() });
