import { BrowserWindow, screen } from 'electron';
import * as path from 'path';
import type { DetachedWindowState } from '../shared/workspaceTypes';
import type { SharedAppSyncState } from '../shared/ipcTypes';

export interface WindowMetadata {
  windowId: string;
  mode: 'main' | 'popout' | 'workspace';
  widgetId?: string;
  preferredDisplayId?: number;
}

const MIN_DETACHED_W = 320;
const MIN_DETACHED_H = 240;

function sanitizeBounds(
  raw: DetachedWindowState['bounds'] | undefined,
  workArea: Electron.Rectangle
): Electron.Rectangle {
  const maxW = Math.max(MIN_DETACHED_W, workArea.width - 40);
  const maxH = Math.max(MIN_DETACHED_H, workArea.height - 40);
  const w = Math.round(
    Math.min(maxW, Math.max(MIN_DETACHED_W, Number.isFinite(raw?.width) ? raw!.width : 640))
  );
  const h = Math.round(
    Math.min(maxH, Math.max(MIN_DETACHED_H, Number.isFinite(raw?.height) ? raw!.height : 520))
  );
  let x = Number.isFinite(raw?.x) ? Math.round(raw!.x) : workArea.x + 80;
  let y = Number.isFinite(raw?.y) ? Math.round(raw!.y) : workArea.y + 80;

  if (
    x + w < workArea.x + 40 ||
    x > workArea.x + workArea.width - 40 ||
    y + h < workArea.y + 40 ||
    y > workArea.y + workArea.height - 40
  ) {
    x = workArea.x + Math.max(20, Math.min(80, workArea.width - w));
    y = workArea.y + Math.max(20, Math.min(80, workArea.height - h));
  }
  return { x, y, width: w, height: h };
}

function attachNavigationGuards(win: BrowserWindow, allowedDevOrigin: string | null): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === 'file:') return;
      if (allowedDevOrigin && parsed.origin === allowedDevOrigin) return;
      event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
}

function safeSend(win: BrowserWindow | null, channel: string, ...args: unknown[]): void {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.send(channel, ...args);
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private detachedWindows = new Map<string, BrowserWindow>();
  private metaByWebContentsId = new Map<number, WindowMetadata>();
  private explicitClosingIds = new Set<string>();
  private boundsTimers = new Map<string, NodeJS.Timeout>();
  private displayWatcher: (() => void) | null = null;
  private isQuitting = false;

  public registerDisplayWatchers(): void {
    if (this.displayWatcher) return;

    const recoverOffscreenWindows = () => {
      const displays = screen.getAllDisplays();
      if (displays.length === 0) return;

      const isVisible = (bounds: Electron.Rectangle) => {
        const cx = bounds.x + Math.floor(bounds.width / 2);
        const cy = bounds.y + Math.floor(bounds.height / 2);
        return displays.some((d) => {
          const wa = d.workArea;
          return cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height;
        });
      };

      const primary = screen.getPrimaryDisplay();

      if (this.mainWindow && !this.mainWindow.isDestroyed() && !this.mainWindow.isMinimized()) {
        const mb = this.mainWindow.getBounds();
        if (!isVisible(mb)) {
          const wa = primary.workArea;
          this.mainWindow.setBounds({
            x: wa.x + 24,
            y: wa.y + 24,
            width: Math.min(mb.width, wa.width - 48),
            height: Math.min(mb.height, wa.height - 48)
          });
        }
      }

      for (const [windowId, win] of this.detachedWindows.entries()) {
        if (win.isDestroyed() || win.isMinimized()) continue;
        const bounds = win.getBounds();
        if (!isVisible(bounds)) {
          const nextBounds = sanitizeBounds(
            { x: primary.workArea.x + 60, y: primary.workArea.y + 60, width: bounds.width, height: bounds.height },
            primary.workArea
          );
          win.setBounds(nextBounds);
          safeSend(this.mainWindow, 'vb:window:boundsChanged', windowId, nextBounds, primary.id);
        }
      }
    };

    this.displayWatcher = recoverOffscreenWindows;
    screen.on('display-removed', recoverOffscreenWindows);
    screen.on('display-metrics-changed', recoverOffscreenWindows);
  }

  public disposeDisplayWatchers(): void {
    if (!this.displayWatcher) return;
    screen.removeListener('display-removed', this.displayWatcher);
    screen.removeListener('display-metrics-changed', this.displayWatcher);
    this.displayWatcher = null;
  }

  public focusMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    if (this.mainWindow.isMinimized()) this.mainWindow.restore();
    this.mainWindow.focus();
  }

  private getRendererUrl(query: Record<string, string>): {
    isFile: boolean;
    target: string;
    devOrigin: string | null;
  } {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl) {
      try {
        const u = new URL(devUrl);
        for (const [k, v] of Object.entries(query)) {
          u.searchParams.set(k, v);
        }
        return { isFile: false, target: u.toString(), devOrigin: u.origin };
      } catch {
        // Fallback below if env var is malformed
      }
    }
    return {
      isFile: true,
      target: path.join(__dirname, '../renderer/index.html'),
      devOrigin: null
    };
  }

  public createMainWindow(): BrowserWindow {
    this.isQuitting = false;
    const primary = screen.getPrimaryDisplay().workAreaSize;
    const win = new BrowserWindow({
      width: Math.min(1600, Math.max(1080, Math.floor(primary.width * 0.9))),
      height: Math.min(980, Math.max(700, Math.floor(primary.height * 0.9))),
      minWidth: 920,
      minHeight: 600,
      title: 'Vocal Bitch',
      backgroundColor: '#1e1b2e',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });

    const wcId = win.webContents.id;
    this.mainWindow = win;
    this.metaByWebContentsId.set(wcId, { windowId: 'main', mode: 'main' });

    const loc = this.getRendererUrl({ windowId: 'main', mode: 'main' });
    attachNavigationGuards(win, loc.devOrigin);
    if (loc.isFile) {
      void win.loadFile(loc.target, { query: { windowId: 'main', mode: 'main' } });
    } else {
      void win.loadURL(loc.target);
    }

    win.on('closed', () => {
      this.metaByWebContentsId.delete(wcId);
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
      this.closeAllDetached();
    });

    return win;
  }

  public openDetachedWindow(winState: DetachedWindowState): void {
    if (!winState || !winState.windowId) return;
    const existing = this.detachedWindows.get(winState.windowId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return;
    }

    const displays = screen.getAllDisplays();
    const targetDisplay =
      displays.find((d) => d.id === winState.displayId) || screen.getPrimaryDisplay();
    const bounds = sanitizeBounds(winState.bounds, targetDisplay.workArea);

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_DETACHED_W,
      minHeight: MIN_DETACHED_H,
      title: winState.title ? `Vocal Bitch — ${winState.title}` : 'Vocal Bitch — Detached Panel',
      backgroundColor: '#1e1b2e',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });

    const wcId = win.webContents.id;
    const windowId = winState.windowId;
    this.detachedWindows.set(windowId, win);
    const widgetId = winState.root?.kind === 'widget' ? winState.root.id : '';
    this.metaByWebContentsId.set(wcId, {
      windowId,
      mode: winState.mode === 'workspace' ? 'workspace' : 'popout',
      widgetId: widgetId || undefined,
      preferredDisplayId: targetDisplay.id
    });

    const query: Record<string, string> = {
      windowId,
      mode: winState.mode === 'workspace' ? 'workspace' : 'popout'
    };
    if (widgetId) query.widgetId = widgetId;

    const loc = this.getRendererUrl(query);
    attachNavigationGuards(win, loc.devOrigin);
    if (loc.isFile) {
      void win.loadFile(loc.target, { query });
    } else {
      void win.loadURL(loc.target);
    }

    const scheduleBoundsReport = () => {
      const prev = this.boundsTimers.get(windowId);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        this.boundsTimers.delete(windowId);
        if (win.isDestroyed()) return;
        const b = win.getBounds();
        const disp = screen.getDisplayMatching(b);
        safeSend(this.mainWindow, 'vb:window:boundsChanged', windowId, b, disp.id);
      }, 150);
      this.boundsTimers.set(windowId, timer);
    };
    win.on('moved', scheduleBoundsReport);
    win.on('resized', scheduleBoundsReport);

    win.on('closed', () => {
      const pendingTimer = this.boundsTimers.get(windowId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        this.boundsTimers.delete(windowId);
      }
      this.metaByWebContentsId.delete(wcId);
      if (this.detachedWindows.get(windowId) === win) {
        this.detachedWindows.delete(windowId);
      }
      const wasExplicit = this.explicitClosingIds.delete(windowId);
      if (!this.isQuitting && !wasExplicit) {
        safeSend(this.mainWindow, 'vb:window:detachedClosed', windowId);
      }
    });
  }

  public closeDetachedWindow(windowId: string): void {
    const win = this.detachedWindows.get(windowId);
    if (win && !win.isDestroyed()) {
      this.explicitClosingIds.add(windowId);
      win.close();
    }
    this.detachedWindows.delete(windowId);
  }

  public closeAllDetached(): void {
    this.isQuitting = true;
    for (const timer of this.boundsTimers.values()) {
      clearTimeout(timer);
    }
    this.boundsTimers.clear();
    for (const [id, win] of this.detachedWindows.entries()) {
      this.explicitClosingIds.add(id);
      if (!win.isDestroyed()) win.close();
    }
    this.detachedWindows.clear();
    this.isQuitting = false;
  }

  public getContextByWebContentsId(id: number): WindowMetadata {
    return this.metaByWebContentsId.get(id) ?? { windowId: 'main', mode: 'main' };
  }

  public broadcastToAll(channel: string, payload: unknown, excludeWebContentsId?: number): void {
    const all = [this.mainWindow, ...this.detachedWindows.values()];
    for (const win of all) {
      if (!win || win.isDestroyed()) continue;
      const wc = win.webContents;
      if (!wc || wc.isDestroyed()) continue;
      if (excludeWebContentsId !== undefined && wc.id === excludeWebContentsId) continue;
      wc.send(channel, payload);
    }
  }

  public broadcastSharedState(state: SharedAppSyncState, excludeWebContentsId?: number): void {
    this.broadcastToAll('vb:state:updated', state, excludeWebContentsId);
  }
}
