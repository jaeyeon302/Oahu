import { serveComputeWorkerHost } from './compute-host.js';
import { serveComputeWorker } from './compute-worker.js';
import { attachFcComputeServer } from './fc-compute-server.js';

serveComputeWorkerHost(self, { runner: serveComputeWorker, fc: attachFcComputeServer });
