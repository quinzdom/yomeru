// A worker lives as long as the process: it parses the word list once and then serves one batch per candidate.
import { parentPort } from 'node:worker_threads';
import { runJobs } from './run.js';
parentPort.on('message', async (batch) => {
  try { await runJobs(batch, (row) => parentPort.postMessage({ row })); parentPort.postMessage({ end: true }); } catch (e) { parentPort.postMessage({ error: e.stack || String(e) }); }
});
