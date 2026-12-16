#!/usr/bin/env node
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
process.chdir(dirname(fileURLToPath(import.meta.url)));
process.env.INTEGRATED_AUTH_PRODUCT='yourwiki';
await import('./integrated-auth/consumer-install.mjs');
