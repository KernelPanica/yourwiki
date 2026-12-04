import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { privateState, runId } from './settings.mjs';
export default defineConfig({
  testDir:'./specs', fullyParallel:false, workers:1, retries:0, timeout:30000,
  outputDir:`.private/runs/${runId}`, reporter:[['list'],['json',{outputFile:`.private/runs/${runId}/results.json`}],['html',{outputFolder:'.private/report',open:'never'}]],
  use:{browserName:'chromium',launchOptions:{executablePath:process.env.ACCEPTANCE_CHROMIUM_PATH}, ...(existsSync(privateState)?{storageState:privateState}:{}), trace:'retain-on-failure', screenshot:'only-on-failure', video:'off'},
});
