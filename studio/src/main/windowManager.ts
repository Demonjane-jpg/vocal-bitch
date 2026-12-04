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

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private detachedWindows = new Map<string, BrowserWindow>();
  private metaByWebContentsId = new Map<number, WindowMetadata>();
  private isQuitting = false;

  public registerDisplayWatchers(): void {
    const recoverOffscreenWindows = () => {
      const displays = screen.getAllDisplays();
      if (displays.length === 0) return;

      for (const [windowId, win] of this.detachedWindows.entries()) {
        if (win.isDestroyed()) continue;
        const bounds = win.getBounds();
        const center = {
          x: bounds.x + Math.floor(bounds.width / 2),
          y: bounds.y + Math.floor(bounds.height / 2)
        };
        const visibleOnAny = displays.some((d) => {
          const wa = d.workArea;
          return center.x >= wa.x && center.x <= wa.x + wa.width && center.y >= wa.y && center.y <= wa.y + wa.height;
        });

        if (!visibleOnAny) {
          const targetDisplay = screen.getPrimaryDisplay();
          const wa = targetDisplay.workArea;
          const nextBounds = {
            x: wa.x + 60,
            y: wa.y + 60,
            width: Math.min(bounds.width, wa.width - 100),
            height: Math.min(bounds.height, wa.height - 100)
          };
          win.setBounds(nextBounds);
          this.mainWindow?.webContents.send('vb:window:boundsChanged', windowId, nextBounds, targetDisplay.id);
        }
      }
    };

    screen.on('display-removed', recoverOffscreenWindows);
    screen.on('display-metrics-changed', recoverOffscreenWindows);
  }

  private getRendererUrl(query: Record<string, string>): { isFile: boolean; target: string } {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    const qs = new URLSearchParams(query).toString();
    if (devUrl) {
      return { isFile: false, target: `${devUrl}?${qs}` };
    }
    return { isFile: true, target: path.join(__dirname, '../renderer/index.html') };
  }

  public createMainWindow(): BrowserWindow {
    const primary = screen.getPrimaryDisplay().workAreaSize;
    const win = new BrowserWindow({
      width: Math.min(1600, Math.max(1200, Math.floor(primary.width * 0.9))),
      height: Math.min(980, Math.max(760, Math.floor(primary.height * 0.9))),
      minWidth: 960,
      minHeight: 620,
      title: 'Vocal Bitch',
      backgroundColor: '#1a152e',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    this.mainWindow = win;
    this.metaByWebContentsId.set(win.webContents.id, { windowId: 'main', mode: 'main' });

    const loc = this.getRendererUrl({ windowId: 'main', mode: 'main' });
    if (loc.isFile) {
      win.loadFile(loc.target, { query: { windowId: 'main', mode: 'main' } });
    } else {
      win.loadURL(loc.target);
    }

    win.on('closed', () => {
      this.metaByWebContentsId.delete(win.webContents.id);
      this.mainWindow = null;
      this.closeAllDetached();
    });

    return win;
  }

  public openDetachedWindow(winState: DetachedWindowState): void {
    const existing = this.detachedWindows.get(winState.windowId);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return;
    }

    const displays = screen.getAllDisplays();
    let bounds = { ...winState.bounds };
    // Ensure initial bounds lie inside a connected display
    const targetDisplay =
      displays.find((d) => d.id === winState.displayId) || screen.getPrimaryDisplay();
    const wa = targetDisplay.workArea;
    if (
      bounds.x + bounds.width < wa.x + 40 ||
      bounds.x > wa.x + wa.width - 40 ||
      bounds.y + bounds.height < wa.y + 40 ||
      bounds.y > wa.y + wa.height - 40
    ) {
      bounds = {
        x: wa.x + 80,
        y: wa.y + 80,
        width: Math.min(bounds.width || 640, wa.width - 120),
        height: Math.min(bounds.height || 520, wa.height - 120)
      };
    }

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: 320,
      minHeight: 240,
      title: winState.title ? `Vocal Bitch — ${winState.title}` : 'Vocal Bitch — Detached Panel',
      backgroundColor: '#1a152e',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    this.detachedWindows.set(winState.windowId, win);
    const widgetId = winState.root.kind === 'widget' ? winState.root.id : '';
    this.metaByWebContentsId.set(win.webContents.id, {
      windowId: winState.windowId,
      mode: winState.mode,
      widgetId: widgetId || undefined,
      preferredDisplayId: targetDisplay.id
    });

    const query: Record<string, string> = {
      windowId: winState.windowId,
      mode: winState.mode
    };
    if (widgetId) query.widgetId = widgetId;

    const loc = this.getRendererUrl(query);
    if (loc.isFile) {
      win.loadFile(loc.target, { query });
    } else {
      win.loadURL(loc.target);
    }

    const reportBounds = () => {
      if (win.isDestroyed()) return;
      const b = win.getBounds();
      const disp = screen.getDisplayMatching(b);
      this.mainWindow?.webContents.send('vb:window:boundsChanged', winState.windowId, b, disp.id);
    };
    win.on('moved', reportBounds);
    win.on('resized', reportBounds);

    win.on('closed', () => {
      this.metaByWebContentsId.delete(win.webContents.id);
      this.detachedWindows.delete(winState.windowId);
      if (!this.isQuitting && this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send('vb:window:detachedClosed', winState.windowId);
      }
    });
  }

  public closeDetachedWindow(windowId: string): void {
    const win = this.detachedWindows.get(windowId);
    if (win && !win.isDestroyed()) {
      win.close();
    }
    this.detachedWindows.delete(windowId);
  }

  public closeAllDetached(): void {
    this.isQuitting = true;
    for (const win of this.detachedWindows.values()) {
      if (!win.isDestroyed()) win.close();
    }
    this.detachedWindows.clear();
  }

  public getContextByWebContentsId(id: number): WindowMetadata {
    return this.metaByWebContentsId.get(id) ?? { windowId: 'main', mode: 'main' };
  }

  public broadcastToAll(channel: string, payload: unknown, excludeWebContentsId?: number): void {
    const all = [this.mainWindow, ...this.detachedWindows.values()];
    for (const win of all) {
      if (win && !win.isDestroyed() && win.webContents.id !== excludeWebContentsId) {
        win.webContents.send(channel, payload);
      }
    }
  }

  public broadcastSharedState(state: SharedAppSyncState, excludeWebContentsId?: number): void {
    this.broadcastToAll('vb:state:updated', state, excludeWebContentsId);
  }
}
