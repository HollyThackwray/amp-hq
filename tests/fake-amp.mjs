#!/usr/bin/env node
// Stands in for the Amp CLI in tests: records its arguments and the key it was given.
import { appendFileSync } from 'node:fs';

appendFileSync(process.env.FAKE_AMP_LOG, `${JSON.stringify({ args: process.argv.slice(2), key: process.env.AMP_API_KEY })}\n`);
