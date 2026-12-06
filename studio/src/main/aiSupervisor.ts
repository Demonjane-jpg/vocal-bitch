import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AiHardwareTelemetry } from '../shared/ipcTypes';

function formatApiErrorDetail(parsed: unknown, statusCode: number): string {
  if (parsed && typeof parsed === 'object' && 'detail' in parsed) {
    const d = (parsed as { detail: unknown }).detail;
    if (typeof d === 'string' && d.trim()) return d;
    if (Array.isArray(d)) {
      const parts = d.map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const rec = item as { loc?: unknown[]; msg?: unknown };
          const loc = Array.isArray(rec.loc) ? rec.loc.join('.') : '';
          const msg = typeof rec.msg === 'string' ? rec.msg : JSON.stringify(item);
          return loc ? `${loc}: ${msg}` : msg;
        }
        return String(item);
      });
      if (parts.length > 0) return parts.join('; ');
    }
  }
  return `AI worker HTTP ${statusCode}`;
}

export class AiWorkerSupervisor {
  private proc: ChildProcess | null = null;
  private startPromise: Promise<boolean> | null = null;
  private port = 0;
  private token = '';

  private resolvePythonExe(): string | null {
    const envDir = process.env.VB_AI_WORKER_DIR;
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || '';
    const execDir = process.execPath ? path.dirname(process.execPath) : '';
    const localApp = process.env.LOCALAPPDATA || '';
    const candidates = [
      ...(envDir ? [path.resolve(envDir, '.venv/Scripts/python.exe')] : []),
      ...(portableDir ? [path.resolve(portableDir, 'ai-worker/.venv/Scripts/python.exe')] : []),
      ...(portableDir ? [path.resolve(portableDir, '../ai-worker/.venv/Scripts/python.exe')] : []),
      ...(execDir ? [path.resolve(execDir, 'ai-worker/.venv/Scripts/python.exe')] : []),
      ...(localApp ? [path.resolve(localApp, 'VocalBitch/ai-worker/.venv/Scripts/python.exe')] : []),
      path.resolve(process.cwd(), '../ai-worker/.venv/Scripts/python.exe'),
      path.resolve(process.cwd(), 'ai-worker/.venv/Scripts/python.exe'),
      path.resolve(__dirname, '../../../ai-worker/.venv/Scripts/python.exe'),
      path.resolve(process.resourcesPath || '', '../../../../ai-worker/.venv/Scripts/python.exe')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  private resolveAiWorkerSrc(): string {
    const envDir = process.env.VB_AI_WORKER_DIR;
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || '';
    const candidates = [
      ...(envDir ? [path.resolve(envDir, 'src')] : []),
      path.resolve(process.resourcesPath || '', 'ai-worker/src'),
      ...(portableDir ? [path.resolve(portableDir, 'ai-worker/src')] : []),
      path.resolve(process.cwd(), '../ai-worker/src'),
      path.resolve(process.cwd(), 'ai-worker/src'),
      path.resolve(__dirname, '../../../ai-worker/src'),
      path.resolve(process.resourcesPath || '', '../../../../ai-worker/src')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return '';
  }

  public startIfAvailable(): Promise<boolean> {
    if (this.proc && this.port > 0) return Promise.resolve(true);
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<boolean> {
    const pyExe = this.resolvePythonExe();
    const srcDir = this.resolveAiWorkerSrc();
    if (!pyExe || !srcDir) return false;

    let spawned: ChildProcess | null = null;
    try {
      const ready = await new Promise<{ port: number; token: string }>((resolve, reject) => {
        const child = spawn(pyExe, ['-m', 'vb_ai.server'], {
          cwd: path.dirname(srcDir),
          env: { ...process.env, PYTHONPATH: srcDir },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        spawned = child;
        this.proc = child;
        let buf = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('vb-ai-worker startup timeout'));
          }
        }, 30000);

        child.stdout?.on('data', (chunk: Buffer) => {
          if (settled) return; // Drain stdout after ready without unbounded buffering
          buf += chunk.toString('utf8');
          if (buf.length > 262144) {
            buf = buf.slice(-65536);
          }
          let nl = buf.indexOf('\n');
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line.length > 0 && !settled) {
              try {
                const obj = JSON.parse(line);
                if (obj && obj.ready && Number(obj.port) > 0 && typeof obj.token === 'string' && obj.token) {
                  settled = true;
                  buf = '';
                  clearTimeout(timer);
                  resolve({ port: Number(obj.port), token: obj.token });
                  return;
                }
              } catch {
                // Ignore non-JSON log lines printed before readiness banner
              }
            }
            nl = buf.indexOf('\n');
          }
        });

        // Always drain stderr so child process pipe buffer never fills and deadlocks
        child.stderr?.on('data', (chunk: Buffer) => {
          const msg = chunk.toString('utf8').trim();
          if (msg && process.env.NODE_ENV === 'development') {
            console.error('[vb-ai-worker stderr]', msg);
          }
        });

        child.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
          if (this.proc === child) {
            this.port = 0;
            this.token = '';
            this.proc = null;
          }
        });

        child.on('exit', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('vb-ai-worker exited early'));
          }
          if (this.proc === child) {
            this.port = 0;
            this.token = '';
            this.proc = null;
          }
        });
      });

      if (this.proc !== spawned) {
        return false;
      }
      this.port = ready.port;
      this.token = ready.token;
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  public async getHardwareTelemetry(): Promise<AiHardwareTelemetry> {
    if (this.port > 0) {
      try {
        const data = (await this.request('GET', '/hardware', undefined, 5000)) as Record<string, unknown>;
        return {
          available: true,
          workerOnline: true,
          cpuPercent: Number.isFinite(Number(data.cpu_percent)) ? Number(data.cpu_percent) : 0,
          ramUsedGb: Number.isFinite(Number(data.ram_used_gb)) ? Number(data.ram_used_gb) : 0,
          ramTotalGb: Number.isFinite(Number(data.ram_total_gb)) ? Number(data.ram_total_gb) : 0,
          cudaAvailable: Boolean(data.cuda_available),
          gpuName: data.gpu_name ? String(data.gpu_name) : null,
          vramUsedMb: data.vram_used_mb != null && Number.isFinite(Number(data.vram_used_mb)) ? Number(data.vram_used_mb) : null,
          vramTotalMb: data.vram_total_mb != null && Number.isFinite(Number(data.vram_total_mb)) ? Number(data.vram_total_mb) : null,
          gpuUtilPercent: data.gpu_util_percent != null && Number.isFinite(Number(data.gpu_util_percent)) ? Number(data.gpu_util_percent) : null,
          gpuTempC: data.gpu_temp_c != null && Number.isFinite(Number(data.gpu_temp_c)) ? Number(data.gpu_temp_c) : null
        };
      } catch {
        // Fallback to honest offline OS metrics below
      }
    }

    const totalGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
    const freeGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
    return {
      available: false,
      workerOnline: false,
      cpuPercent: 0,
      ramUsedGb: Number(Math.max(0, totalGb - freeGb).toFixed(2)),
      ramTotalGb: totalGb,
      cudaAvailable: false,
      gpuName: null,
      vramUsedMb: null,
      vramTotalMb: null,
      gpuUtilPercent: null,
      gpuTempC: null,
      note: 'AI worker is offline (start ai-worker venv for live NVML GPU telemetry).'
    };
  }

  public async request(
    method: 'GET' | 'POST' | 'DELETE',
    urlPath: string,
    body?: unknown,
    timeoutMs?: number
  ): Promise<unknown> {
    if (this.port <= 0) {
      const started = await this.startIfAvailable();
      if (!started || this.port <= 0) {
        throw new Error('Local AI worker is offline or unavailable.');
      }
    }

    const activePort = this.port;
    const activeToken = this.token;
    const effectiveTimeout = timeoutMs ?? (method === 'POST' ? 300000 : 25000);
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: activePort,
          path: urlPath,
          method,
          headers: {
            Authorization: `Bearer ${activeToken}`,
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': payload.byteLength }
              : {})
          },
          timeout: effectiveTimeout
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('error', reject);
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode ?? 500;
            let parsed: unknown = {};
            if (rawText.trim().length > 0) {
              try {
                parsed = JSON.parse(rawText);
              } catch {
                if (status >= 400) {
                  reject(new Error(`AI worker HTTP ${status}: ${rawText.slice(0, 240)}`));
                  return;
                }
                reject(new Error('AI worker returned invalid JSON response.'));
                return;
              }
            }
            if (status >= 400) {
              reject(new Error(formatApiErrorDetail(parsed, status)));
            } else {
              resolve(parsed);
            }
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy(new Error(`AI worker request timed out after ${Math.round(effectiveTimeout / 1000)}s`));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  public stop(): void {
    const child = this.proc;
    this.proc = null;
    this.port = 0;
    this.token = '';
    if (child && !child.killed) {
      const pid = child.pid;
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (process.platform === 'win32' && pid) {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          // best-effort tree cleanup
        });
      }
    }
  }
}
