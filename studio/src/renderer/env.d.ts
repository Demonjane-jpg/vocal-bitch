/// <reference types="vite/client" />
import type { VbDesktopApi } from '../shared/ipcTypes';

declare global {
  interface Window {
    vbApi?: VbDesktopApi;
  }
}
