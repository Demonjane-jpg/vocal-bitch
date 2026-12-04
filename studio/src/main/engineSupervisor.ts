import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import type { EngineTelemetryPayload } from '../shared/ipcTypes';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class EngineSupervisor extends EventEmitter {
  private proc: ChildProcess | null = null;
  private socket: net.Socket | null = null;
  private token = '';
  private port = 0;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private readBuffer = '';
  private telemetryTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private telemetryInFlight = false;

  public isRunning(): boolean {
    return Boolean(this.proc && this.socket && !this.socket.destroyed);
  }

  private resolveEngineBinary(): string {
    const candidates = [
      path.resolve(process.resourcesPath || '', 'vb-engine.exe'),
      path.resolve(process.cwd(), '../engine/build/Release/vb-engine.exe'),
      path.resolve(process.cwd(), 'engine/build/Release/vb-engine.exe'),
      path.resolve(__dirname, '../../../engine/build/Release/vb-engine.exe')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    throw new Error(`vb-engine.exe not found. Looked in:\n${candidates.join('\n')}`);
  }

  public async start(): Promise<void> {
    if (this.isRunning()) return;
    this.shuttingDown = false;

    const exePath = this.resolveEngineBinary();
    const readyInfo = await new Promise<{ port: number; token: string }>((resolve, reject) => {
      const child = spawn(exePath, [], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.proc = child;

      let stdoutBuf = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for vb-engine startup readiness.'));
        }
      }, 10000);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const nl = stdoutBuf.indexOf('\n');
        if (nl >= 0 && !settled) {
          const line = stdoutBuf.slice(0, nl).trim();
          try {
            const parsed = JSON.parse(line);
            if (parsed.ready && parsed.port && parsed.token) {
              settled = true;
              clearTimeout(timer);
              resolve({ port: Number(parsed.port), token: String(parsed.token) });
            }
          } catch {
            // Wait for valid JSON line
          }
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const msg = chunk.toString('utf8').trim();
        if (msg) console.error('[vb-engine stderr]', msg);
      });

      child.on('exit', (code) => {
        this.stopTelemetryLoop();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`vb-engine exited prematurely with code ${code}`));
        }
        this.emit('status', { running: false, message: `Audio engine exited (code ${code})` });
        this.rejectAllPending(new Error('Audio engine disconnected'));
      });
    });

    this.port = readyInfo.port;
    this.token = readyInfo.token;

    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: this.port }, () => {
        this.socket = sock;
        resolve();
      });
      sock.on('error', (err) => reject(err));
      sock.on('data', (chunk: Buffer) => this.handleSocketData(chunk));
      sock.on('close', () => {
        this.stopTelemetryLoop();
        this.rejectAllPending(new Error('Audio engine socket closed'));
      });
    });

    this.emit('status', { running: true });
    this.startTelemetryLoop();
  }

  private handleSocketData(chunk: Buffer): void {
    this.readBuffer += chunk.toString('utf8');
    let nl = this.readBuffer.indexOf('\n');
    while (nl >= 0) {
      const line = this.readBuffer.slice(0, nl).trim();
      this.readBuffer = this.readBuffer.slice(nl + 1);
      if (line.length > 0) {
        try {
          const msg = JSON.parse(line);
          const id = Number(msg.id);
          const pending = this.pending.get(id);
          if (pending) {
            this.pending.delete(id);
            if (msg.ok) {
              pending.resolve(msg.result);
            } else {
              pending.reject(new Error(msg.error?.message || 'Engine RPC error'));
            }
          }
        } catch (err) {
          console.error('[vb-engine RPC parse error]', err);
        }
      }
      nl = this.readBuffer.indexOf('\n');
    }
  }

  private rejectAllPending(err: Error): void {
    for (const p of this.pending.values()) {
      p.reject(err);
    }
    this.pending.clear();
  }

  public call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('vb-engine is not connected.'));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, token: this.token, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket!.write(payload, 'utf8', (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  private startTelemetryLoop(): void {
    this.stopTelemetryLoop();
    this.telemetryTimer = setInterval(async () => {
      if (this.shuttingDown || !this.isRunning() || this.telemetryInFlight) return;
      this.telemetryInFlight = true;
      try {
        const t = (await this.call('telemetry.get', {})) as EngineTelemetryPayload;
        this.emit('telemetry', t);
      } catch {
        // Ignore transient disconnect
      } finally {
        this.telemetryInFlight = false;
      }
    }, 33); // ~30 Hz smooth UI metering
  }

  private stopTelemetryLoop(): void {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  public async stop(): Promise<void> {
    this.shuttingDown = true;
    this.stopTelemetryLoop();
    try {
      if (this.isRunning()) {
        await Promise.race([
          this.call('engine.shutdown', {}),
          new Promise((r) => setTimeout(r, 500))
        ]);
      }
    } catch {
      // Ignore shutdown error
    }
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.socket = null;
  }
}
