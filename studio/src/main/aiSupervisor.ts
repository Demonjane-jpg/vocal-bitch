import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AiHardwareTelemetry } from '../shared/ipcTypes';

export class AiWorkerSupervisor {
  private proc: ChildProcess | null = null;
  private port = 0;
  private token = '';

  private resolvePythonExe(): string | null {
    const envDir = process.env.VB_AI_WORKER_DIR;
    const localApp = process.env.LOCALAPPDATA || '';
    const candidates = [
      ...(envDir ? [path.resolve(envDir, '.venv/Scripts/python.exe')] : []),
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
    const candidates = [
      ...(envDir ? [path.resolve(envDir, 'src')] : []),
      path.resolve(process.resourcesPath || '', 'ai-worker/src'),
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

  public async startIfAvailable(): Promise<boolean> {
    if (this.proc && this.port > 0) return true;
    const pyExe = this.resolvePythonExe();
    const srcDir = this.resolveAiWorkerSrc();
    if (!pyExe || !srcDir) return false;

    try {
      const ready = await new Promise<{ port: number; token: string }>((resolve, reject) => {
        const child = spawn(pyExe, ['-m', 'vb_ai.server'], {
          cwd: path.dirname(srcDir),
          env: { ...process.env, PYTHONPATH: srcDir },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        this.proc = child;
        let buf = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('vb-ai-worker startup timeout'));
          }
        }, 12000);

        child.stdout?.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const nl = buf.indexOf('\n');
          if (nl >= 0 && !settled) {
            const line = buf.slice(0, nl).trim();
            try {
              const obj = JSON.parse(line);
              if (obj.ready && obj.port && obj.token) {
                settled = true;
                clearTimeout(timer);
                resolve({ port: Number(obj.port), token: String(obj.token) });
              }
            } catch {
              // continue
            }
          }
        });

        child.on('exit', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('vb-ai-worker exited early'));
          }
          this.port = 0;
          this.proc = null;
        });
      });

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
        const data = await this.httpGetJson('/hardware');
        return {
          available: true,
          workerOnline: true,
          cpuPercent: Number(data.cpu_percent ?? 0),
          ramUsedGb: Number(data.ram_used_gb ?? 0),
          ramTotalGb: Number(data.ram_total_gb ?? 0),
          cudaAvailable: Boolean(data.cuda_available),
          gpuName: data.gpu_name ? String(data.gpu_name) : null,
          vramUsedMb: data.vram_used_mb != null ? Number(data.vram_used_mb) : null,
          vramTotalMb: data.vram_total_mb != null ? Number(data.vram_total_mb) : null,
          gpuUtilPercent: data.gpu_util_percent != null ? Number(data.gpu_util_percent) : null,
          gpuTempC: data.gpu_temp_c != null ? Number(data.gpu_temp_c) : null
        };
      } catch {
        // Fallback to honest offline OS metrics below
      }
    }

    const totalGb = Number((os.totalmem() / (1024 ** 3)).toFixed(2));
    const freeGb = Number((os.freemem() / (1024 ** 3)).toFixed(2));
    return {
      available: false,
      workerOnline: false,
      cpuPercent: 0,
      ramUsedGb: Number((totalGb - freeGb).toFixed(2)),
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

  private httpGetJson(urlPath: string): Promise<Record<string, unknown>> {
    return this.request('GET', urlPath) as Promise<Record<string, unknown>>;
  }

  public async request(method: 'GET' | 'POST' | 'DELETE', urlPath: string, body?: unknown): Promise<unknown> {
    if (this.port <= 0) {
      const started = await this.startIfAvailable();
      if (!started || this.port <= 0) {
        throw new Error('Local AI worker is offline or unavailable.');
      }
    }

    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: this.port,
          path: urlPath,
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
          },
          timeout: 15000
        },
        (res) => {
          let respBody = '';
          res.on('data', (c) => (respBody += c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(respBody || '{}');
              if (res.statusCode && res.statusCode >= 400) {
                reject(new Error(parsed.detail || `AI worker HTTP ${res.statusCode}`));
              } else {
                resolve(parsed);
              }
            } catch (e) {
              reject(e);
            }
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('AI worker request timeout'));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  public stop(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.port = 0;
  }
}
