// Services the mod host answers itself. Anything not listed here is forwarded to the main process.

import { WledClient } from '../wled/wled-client';
import type { HostService } from './mod-host-core';

export function createHostServices(wled = new WledClient()): Record<string, HostService> {
  return {
    'wled.triggerPreset': (_mod, [host, preset]) => wled.triggerPreset(host, preset),
    'wled.sendJson': (_mod, [host, payload]) => wled.sendJson(host, payload),
    'wled.getJson': (_mod, [host, path]) => wled.getJson(host, path),
    'wled.status': (_mod, [host]) => Promise.resolve(wled.status(host === undefined ? undefined : host)),
  };
}
