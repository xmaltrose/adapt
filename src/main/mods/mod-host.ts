// Entry point of the mod host utilityProcess (bundled to dist/main/mod-host.js).
// It owns all mod worker threads; if it dies, the main process restarts it — the app UI is unaffected.

import path from 'node:path';
import type { MainToHost } from './protocol';
import { ModHostCore, type HostService } from './mod-host-core';
import { createHostServices } from './host-services';

const parentPort = process.parentPort;
if (!parentPort) throw new Error('mod-host must run as an Electron utilityProcess');

const services: Record<string, HostService> = createHostServices();
const core = new ModHostCore((m) => parentPort.postMessage(m), path.join(__dirname, 'mod-worker.js'), services);

parentPort.on('message', (e: { data: MainToHost }) => {
  core.handle(e.data);
  if (e.data.type === 'shutdown') setTimeout(() => process.exit(0), 1500);
});
parentPort.postMessage({ type: 'ready' });
