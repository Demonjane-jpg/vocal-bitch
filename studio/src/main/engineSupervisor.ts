import { ChildProcess, execFile, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import type { EngineStatusPayload, EngineTelemetryPayload } from '../shared/ipcTypes';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function getRpcTimeoutMs(method: string): number {
  if (
    method.startsWith('audio.export') ||
    method === 'audio.batchExportStems' ||
    method === 'audio.denoiseWav' ||
    method === 'audio.analyzeSong' ||
    method === 'audio.measureMixLoudness' ||
    method.startsWith('vocal.') ||
    method.startsWith('midi.')
  ) {
    return 300000; // Long offline DSP operations: 5 min
  }
  if (method === 'telemetry.get') return 5000;
  return 30000;
}

export class EngineSupervisor extends EventEmitter {
  private proc: ChildProcess | null = null;
  private socket: net.Socket | null = null;
  private startPromise: Promise<void> | null = null;
  private token = '';
  private port = 0;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private readBuffer = '';
  private decoder = new StringDecoder('utf8');
  private telemetryTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private telemetryInFlight = false;
  private lastStatus: EngineStatusPayload = { running: false, message: 'Audio engine starting...' };

  public isRunning(): boolean {
    return Boolean(this.proc && this.socket && !this.socket.destroyed);
  }

  public getStatus(): EngineStatusPayload {
    return { ...this.lastStatus };
  }

  private setStatus(status: EngineStatusPayload): void {
    this.lastStatus = status;
    this.emit('status', status);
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

  public start(): Promise<void> {
    if (this.isRunning()) return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<void> {
    this.shuttingDown = false;
    this.readBuffer = '';
    this.decoder = new StringDecoder('utf8');

    const exePath = this.resolveEngineBinary();
    let spawnedChild: ChildProcess | null = null;

    try {
      const readyInfo = await new Promise<{ port: number; token: string }>((resolve, reject) => {
        const child = spawn(exePath, [], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        spawnedChild = child;
        this.proc = child;

        let stdoutBuf = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('Timed out waiting for vb-engine startup readiness.'));
          }
        }, 12000);

        child.stdout?.on('data', (chunk: Buffer) => {
          if (settled) return; // Drain stdout after ready
          stdoutBuf += chunk.toString('utf8');
          if (stdoutBuf.length > 262144) {
            stdoutBuf = stdoutBuf.slice(-65536);
          }
          let nl = stdoutBuf.indexOf('\n');
          while (nl >= 0) {
            const line = stdoutBuf.slice(0, nl).trim();
            stdoutBuf = stdoutBuf.slice(nl + 1);
            if (line.length > 0 && !settled) {
              try {
                const parsed = JSON.parse(line);
                if (parsed?.ready && Number(parsed.port) > 0 && typeof parsed.token === 'string' && parsed.token) {
                  settled = true;
                  stdoutBuf = '';
                  clearTimeout(timer);
                  resolve({ port: Number(parsed.port), token: parsed.token });
                  return;
                }
              } catch {
                // Ignore non-JSON log lines printed before readiness banner
              }
            }
            nl = stdoutBuf.indexOf('\n');
          }
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          const msg = chunk.toString('utf8').trim();
          if (msg) console.error('[vb-engine stderr]', msg);
        });

        child.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
          if (this.proc === child) {
            this.stopTelemetryLoop();
            this.proc = null;
            this.token = '';
            this.port = 0;
            this.setStatus({ running: false, message: `Audio engine error: ${err.message}` });
            this.rejectAllPending(err);
          }
        });

        child.on('exit', (code) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(`vb-engine exited prematurely with code ${code}`));
          }
          if (this.proc === child) {
            this.stopTelemetryLoop();
            this.proc = null;
            this.token = '';
            this.port = 0;
            if (!this.shuttingDown) {
              this.setStatus({ running: false, message: `Audio engine exited (code ${code ?? 'unknown'})` });
            }
            this.rejectAllPending(new Error('Audio engine disconnected'));
          }
        });
      });

      this.port = readyInfo.port;
      this.token = readyInfo.token;

      await new Promise<void>((resolve, reject) => {
        let connected = false;
        const sock = net.createConnection({ host: '127.0.0.1', port: this.port }, () => {
          connected = true;
          sock.setNoDelay(true);
          this.socket = sock;
          resolve();
        });
        sock.on('error', (err) => {
          if (!connected) {
            sock.destroy();
            reject(err);
          } else if (this.socket === sock) {
            this.stopTelemetryLoop();
            this.rejectAllPending(err);
          }
        });
        sock.on('data', (chunk: Buffer) => this.handleSocketData(chunk));
        sock.on('close', () => {
          if (this.socket === sock) {
            this.socket = null;
            this.readBuffer = '';
            this.stopTelemetryLoop();
            this.rejectAllPending(new Error('Audio engine socket closed'));
            if (!this.shuttingDown) {
              this.setStatus({ running: false, message: 'Audio engine connection closed' });
            }
          }
        });
      });

      this.setStatus({ running: true });
      this.startTelemetryLoop();
    } catch (err) {
      const sc = spawnedChild as ChildProcess | null;
      if (sc && !sc.killed) {
        try {
          sc.kill();
        } catch {
          // ignore
        }
      }
      if (this.proc === spawnedChild) {
        this.proc = null;
      }
      this.token = '';
      this.port = 0;
      this.setStatus({
        running: false,
        message: err instanceof Error ? err.message : 'Failed to start audio engine'
      });
      throw err;
    }
  }

  private handleSocketData(chunk: Buffer): void {
    this.readBuffer += this.decoder.write(chunk);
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
            clearTimeout(pending.timer);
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
      clearTimeout(p.timer);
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
    const timeoutMs = getRpcTimeoutMs(method);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Engine RPC '${method}' timed out after ${Math.round(timeoutMs / 1000)}s`));
        }
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.socket!.write(payload, 'utf8', (err) => {
        if (err && this.pending.delete(id)) {
          clearTimeout(timer);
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
    const sock = this.socket;
    const child = this.proc;

    if (sock && !sock.destroyed && child) {
      let timer: NodeJS.Timeout | null = null;
      try {
        await Promise.race([
          this.call('engine.shutdown', {}),
          new Promise<void>((r) => {
            timer = setTimeout(r, 800);
          })
        ]);
      } catch {
        // Ignore shutdown RPC error
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    this.socket = null;
    this.proc = null;
    this.token = '';
    this.port = 0;
    this.readBuffer = '';
    this.decoder.end();
    this.rejectAllPending(new Error('Audio engine stopped'));

    if (sock && !sock.destroyed) {
      sock.destroy();
    }
    if (child && !child.killed) {
      const pid = child.pid;
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (process.platform === 'win32' && pid) {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          // best effort
        });
      }
    }
    this.setStatus({ running: false, message: 'Audio engine stopped' });
  }
}
