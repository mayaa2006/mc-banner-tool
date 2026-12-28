import { parentPort, workerData } from 'node:worker_threads';
import { loadPatterns } from './core/banner.ts';
import { perform } from './core/pipeline.ts';

const set = loadPatterns(workerData);
parentPort!.on('message', ({ id, task }) => parentPort!.postMessage({ id, result: perform(set, task) }));
