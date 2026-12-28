import { parentPort, workerData } from 'node:worker_threads';
import { loadPatterns } from './core/banner.ts';
import { fitBanner } from './core/fit.ts';

const set = loadPatterns(workerData);
parentPort!.on('message', ({ id, target, options }) => parentPort!.postMessage({ id, result: fitBanner(set, target, options) }));
