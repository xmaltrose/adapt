// mDNS discovery of WLED devices (_wled._tcp), used by the settings UI and by mods via ctx.wled.discover().
// Runs in the main process on demand (a few seconds per scan); results are cached.

import { Bonjour, type Service } from 'bonjour-service';
import type { Logger } from '../logger';

export interface WledDevice {
  name: string;
  /** IPv4 address if known, else the .local hostname. */
  host: string;
  port: number;
  lastSeen: number;
}

const SCAN_MS = 3000;
const FORGET_AFTER_MS = 10 * 60_000;

export class WledDiscovery {
  private readonly devices = new Map<string, WledDevice>();
  private scanning: Promise<WledDevice[]> | null = null;

  constructor(
    private readonly log: Logger,
    private readonly onChange: () => void,
  ) {}

  list(): WledDevice[] {
    const now = Date.now();
    for (const [k, d] of this.devices) if (now - d.lastSeen > FORGET_AFTER_MS) this.devices.delete(k);
    return [...this.devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get isScanning(): boolean {
    return this.scanning !== null;
  }

  /** Browse for a few seconds. Concurrent calls share one scan. Never rejects. */
  scan(): Promise<WledDevice[]> {
    if (this.scanning) return this.scanning;
    this.onChange();
    this.scanning = new Promise<WledDevice[]>((resolve) => {
      let bonjour: Bonjour | null = null;
      const finish = () => {
        try {
          bonjour?.destroy();
        } catch {
          /* ignore */
        }
        this.scanning = null;
        this.onChange();
        resolve(this.list());
      };
      try {
        bonjour = new Bonjour({}, (err: unknown) => this.log.warn('mDNS error', err));
        bonjour.find({ type: 'wled' }, (s: Service) => this.add(s));
        setTimeout(finish, SCAN_MS);
      } catch (err) {
        this.log.warn('mDNS scan failed (enter the WLED IP manually)', err);
        finish();
      }
    });
    return this.scanning;
  }

  private add(s: Service): void {
    const ipv4 = (s.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
    const host = ipv4 ?? s.host?.replace(/\.$/, '');
    if (!host) return;
    const port = s.port || 80;
    const dev: WledDevice = { name: s.name || host, host: port === 80 ? host : `${host}:${port}`, port, lastSeen: Date.now() };
    const isNew = !this.devices.has(dev.host);
    this.devices.set(dev.host, dev);
    if (isNew) this.log.info(`found WLED "${dev.name}" at ${dev.host}`);
  }
}
