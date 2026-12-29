import { parentPort, workerData } from 'node:worker_threads';
import { loadPatterns } from './core/banner.ts';
import { deepSearch, type DeepOptions } from './core/deep.ts';

const search = deepSearch(loadPatterns(workerData.file), workerData.views);
parentPort!.on('message', (o: DeepOptions) => parentPort!.postMessage(search(o)));
