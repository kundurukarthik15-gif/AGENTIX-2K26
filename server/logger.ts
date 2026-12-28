import { config } from './config.ts';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function enabled(level: Level): boolean {
  return ORDER[level] >= ORDER[config.logLevel];
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}

function emit(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (!enabled(level)) return;
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  if (config.isDev) {
    const extra = fields && Object.keys(fields).length ? ` ${JSON.stringify(fields)}` : '';
    stream.write(`[${level}] ${msg}${extra}\n`);
    return;
  }
  stream.write(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }) + '\n');
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => emit('debug', msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => emit('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit('warn', msg, fields),
  error: (msg: string, err?: unknown, fields?: Record<string, unknown>) =>
    emit('error', msg, { ...(err !== undefined ? { error: serializeError(err) } : {}), ...fields }),
};
