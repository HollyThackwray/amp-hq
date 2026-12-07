import { json } from '@sveltejs/kit';
import { listRecords } from '$lib/server/records';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => json({ version: 1, records: listRecords() });
