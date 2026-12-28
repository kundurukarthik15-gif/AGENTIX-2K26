import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ADMIN_PASSCODE = 'Correct-Horse-Battery-9';

export interface TestServer {
  base: string;
  dir: string;
  stop: () => Promise<void>;
}

/** Boots the real server (server.ts) as a child process against a throw-away database. */
export async function startServer(
  extraEnv: Record<string, string> = {},
  opts: { copyBanks?: string[] } = {}
): Promise<TestServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctordesk-test-'));
  if (opts.copyBanks?.length) {
    fs.mkdirSync(path.join(dir, 'banks'), { recursive: true });
    for (const file of opts.copyBanks) {
      fs.copyFileSync(file, path.join(dir, 'banks', path.basename(file)));
    }
  }
  const port = 3200 + Math.floor(Math.random() * 2000);
  const proc: ChildProcess = spawn(process.execPath, ['server.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_DRIVER: 'sqlite',
      DB_PATH: path.join(dir, 'test.sqlite'),
      QUESTION_BANKS_DIR: path.join(dir, 'banks'),
      COOKIE_SAMESITE: 'Strict',
      COOKIE_SECURE: 'never',
      ADMIN_PASSCODE,
      ADMIN_LOGIN_ID: 'ADMIN',
      LOG_LEVEL: 'error',
      NODE_NO_WARNINGS: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  proc.stdout?.on('data', (d) => (output += d));
  proc.stderr?.on('data', (d) => (output += d));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`Server exited early (code ${proc.exitCode}):\n${output}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      proc.kill('SIGKILL');
      throw new Error(`Server did not become healthy in time:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  return {
    base,
    dir,
    stop: async () => {
      if (proc.exitCode === null) {
        const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
        proc.kill('SIGTERM');
        await Promise.race([exited, new Promise((r) => setTimeout(r, 8_000))]);
        if (proc.exitCode === null) proc.kill('SIGKILL');
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface ApiResult<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

/** Minimal cookie-aware API client. Each client pretends to come from its own IP via X-Forwarded-For. */
export class Client {
  cookie = '';
  readonly base: string;
  readonly ip: string;

  constructor(base: string, ip: string) {
    this.base = base;
    this.ip = ip;
  }

  async request<T = any>(
    method: string,
    url: string,
    body?: unknown,
    opts: { csrf?: boolean; raw?: string; headers?: Record<string, string> } = {}
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = {
      'x-forwarded-for': this.ip,
      ...(opts.headers || {}),
    };
    if (opts.csrf !== false) headers['x-requested-with'] = 'AgentixQuiz';
    if (this.cookie) headers.cookie = this.cookie;
    let payload: string | undefined;
    if (opts.raw !== undefined) {
      payload = opts.raw;
      headers['content-type'] = 'application/json';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(this.base + url, { method, headers, body: payload });
    const setCookie = res.headers.getSetCookie?.() ?? [];
    for (const c of setCookie) {
      const pair = c.split(';')[0];
      if (pair.endsWith('=')) this.cookie = '';
      else this.cookie = pair;
    }
    let parsed: any = null;
    const text = await res.text();
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  get = <T = any>(url: string) => this.request<T>('GET', url);
  post = <T = any>(url: string, body?: unknown) => this.request<T>('POST', url, body ?? {});
  put = <T = any>(url: string, body?: unknown) => this.request<T>('PUT', url, body ?? {});
  del = <T = any>(url: string) => this.request<T>('DELETE', url);
}

export async function adminClient(base: string, ip: string): Promise<Client> {
  const c = new Client(base, ip);
  const res = await c.post('/api/auth/admin/login', { password: ADMIN_PASSCODE });
  if (res.status !== 200) throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return c;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
