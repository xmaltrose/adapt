// Main window: BaseWindow with the Autodarts view (bottom), an open mod page (middle, optional) and the UI view (top),
// plus layout.

import path from 'node:path';
import { BaseWindow, screen, WebContentsView } from 'electron';
import type { PillCorner, StartMode } from '../shared/ipc';
import type { ConfigStore } from './config';
import { AUTODARTS_PARTITION } from './navigation-policy';

export const BANNER_HEIGHT = 48;
/** The bar above an open mod page ("← Back to Autodarts", title). */
export const PAGE_BAR_HEIGHT = 44;
/** App icon (also shown by Wayland compositors that support xdg-toplevel-icon, e.g. KDE Plasma 6). */
export const APP_ICON = path.join(__dirname, '../ui/icon.png');
const PILL_MARGIN = 12;
const PILL_DEFAULT = { width: 150, height: 36 };

export interface LayoutState {
  drawerOpen: boolean;
  bannerVisible: boolean;
  pillCorner: PillCorner;
}

export class MainWindow {
  readonly win: BaseWindow;
  readonly autodartsView: WebContentsView;
  readonly uiView: WebContentsView;
  private layoutState: LayoutState;
  private pillSize = { ...PILL_DEFAULT };
  private kiosk = false;
  /** A mod page shown in the window (one at a time), between Autodarts and the UI. */
  private pageView: WebContentsView | null = null;

  constructor(
    private readonly config: ConfigStore,
    opts: { show: boolean; dev: boolean; startMode?: StartMode },
  ) {
    const saved = config.get().window;
    const bounds = saved.bounds && MainWindow.isVisible(saved.bounds) ? saved.bounds : null;

    this.win = new BaseWindow({
      width: bounds?.width ?? 1280,
      height: bounds?.height ?? 800,
      ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: 'Adapt',
      backgroundColor: '#16181c',
      autoHideMenuBar: true,
      icon: APP_ICON,
    });

    this.autodartsView = new WebContentsView({
      webPreferences: {
        partition: AUTODARTS_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    this.autodartsView.setBackgroundColor('#16181c');

    this.uiView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../preload/ui-preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: opts.dev,
      },
    });
    this.uiView.setBackgroundColor('#00000000');

    this.win.contentView.addChildView(this.autodartsView);
    this.win.contentView.addChildView(this.uiView); // added last = on top

    this.layoutState = { drawerOpen: false, bannerVisible: false, pillCorner: config.get().ui.pillCorner };

    this.win.on('resize', () => this.layout());
    this.win.on('enter-full-screen', () => this.layout());
    this.win.on('leave-full-screen', () => this.layout());
    this.win.on('close', () => this.saveBounds());
    this.win.on('closed', () => {
      // BaseWindow does not destroy its views' webContents on its own.
      for (const v of [this.autodartsView, this.uiView, this.pageView]) if (v && !v.webContents.isDestroyed()) v.webContents.close();
    });

    this.layout();
    if (opts.show) {
      const mode = opts.startMode ?? 'window';
      if (saved.maximized) this.win.maximize();
      if (mode === 'kiosk') this.setKiosk(true);
      else if (mode === 'fullscreen' || saved.fullscreen) this.win.setFullScreen(true);
      this.win.show();
    }
  }

  /** Show a page in the window above Autodarts (which keeps running underneath). Replaces an open one. */
  openPageView(webPreferences: Electron.WebPreferences): WebContentsView {
    this.closePageView();
    const v = new WebContentsView({ webPreferences });
    v.setBackgroundColor('#16181c');
    this.win.contentView.addChildView(v, 1); // above Autodarts (0), below the UI
    this.pageView = v;
    this.layout();
    return v;
  }

  closePageView(): void {
    const v = this.pageView;
    if (!v) return;
    this.pageView = null;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
    this.layout();
  }

  get pageWebContents(): Electron.WebContents | null {
    return this.pageView && !this.pageView.webContents.isDestroyed() ? this.pageView.webContents : null;
  }

  get isKiosk(): boolean {
    return this.kiosk;
  }

  /**
   * Kiosk: fullscreen and in front of other windows (where the system allows it: Wayland compositors decide that
   * themselves). Never a lock: the Adapt menu, Alt+F4 and the system's own shortcuts keep working.
   */
  setKiosk(on: boolean): void {
    if (on === this.kiosk || this.win.isDestroyed()) return;
    this.kiosk = on;
    this.win.setKiosk(on);
    this.win.setAlwaysOnTop(on);
    if (!on && this.win.isFullScreen()) this.win.setFullScreen(false);
    if (!on) this.win.focus();
    this.layout();
    this.onKioskChange?.(on);
  }

  /** Called when kiosk mode turns on or off (other Adapt windows follow it, so they don't end up hidden). */
  onKioskChange: ((on: boolean) => void) | null = null;

  private static isVisible(b: { x: number; y: number; width: number; height: number }): boolean {
    const d = screen.getDisplayMatching(b).workArea;
    return b.x < d.x + d.width - 50 && b.x + b.width > d.x + 50 && b.y >= d.y - 10 && b.y < d.y + d.height - 50;
  }

  get layoutView(): LayoutState {
    return { ...this.layoutState };
  }

  get isFullScreen(): boolean {
    return this.win.isFullScreen();
  }

  setLayout(patch: Partial<LayoutState>): void {
    this.layoutState = { ...this.layoutState, ...patch };
    this.layout();
  }

  setPillSize(width: number, height: number): void {
    const w = Math.round(Math.max(60, Math.min(360, width)));
    const h = Math.round(Math.max(28, Math.min(64, height)));
    if (w === this.pillSize.width && h === this.pillSize.height) return;
    this.pillSize = { width: w, height: h };
    this.layout();
  }

  /** Fullscreen on/off; in kiosk mode it stays (kiosk is left from the menu). Returns false then. */
  toggleFullScreen(): boolean {
    if (this.kiosk) return false;
    this.win.setFullScreen(!this.win.isFullScreen());
    return true;
  }

  /**
   * - drawer open: UI covers the whole window (backdrop + drawer).
   * - mod page open: UI is the strip at the top (banner, if any, and the page bar); the page fills the rest.
   * - banner visible: UI is a strip at the top and the Autodarts view is pushed down (nothing is covered).
   * - otherwise: UI is just the pill-sized rect in the chosen corner.
   */
  private layout(): void {
    if (this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    const top = this.layoutState.bannerVisible ? BANNER_HEIGHT : 0;
    this.autodartsView.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    const pageTop = top + PAGE_BAR_HEIGHT;
    this.pageView?.setBounds({ x: 0, y: pageTop, width, height: Math.max(0, height - pageTop) });

    if (this.layoutState.drawerOpen) {
      this.uiView.setBounds({ x: 0, y: 0, width, height });
    } else if (this.pageView) {
      this.uiView.setBounds({ x: 0, y: 0, width, height: pageTop });
    } else if (this.layoutState.bannerVisible) {
      this.uiView.setBounds({ x: 0, y: 0, width, height: BANNER_HEIGHT });
    } else {
      const { width: w, height: h } = this.pillSize;
      const c = this.layoutState.pillCorner;
      const x = c.endsWith('left') ? PILL_MARGIN : width - w - PILL_MARGIN;
      const y = c.startsWith('top') ? PILL_MARGIN : height - h - PILL_MARGIN;
      this.uiView.setBounds({ x: Math.max(0, x), y: Math.max(0, y), width: w, height: h });
    }
  }

  private saveBounds(): void {
    const maximized = this.win.isMaximized();
    // Kiosk isn't "fullscreen as you left it": that comes from the start setting.
    const fullscreen = this.kiosk ? this.config.get().window.fullscreen : this.win.isFullScreen();
    const b = this.win.getNormalBounds();
    this.config.update((c) => {
      c.window = { bounds: b, maximized, fullscreen };
    });
  }
}
