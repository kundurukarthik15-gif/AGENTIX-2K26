import dotenv from 'dotenv';

dotenv.config({ quiet: true });

export type RuntimeEnv = 'development' | 'production' | 'test';

function resolveEnv(): RuntimeEnv {
  const raw = (process.env.NODE_ENV || '').trim().toLowerCase();
  if (raw === 'production' || raw === 'test') return raw;
  return 'development';
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

function parseTrustProxy(): number | boolean | string {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return 1;
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  if (lower === 'true') return true;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  // Anything else is treated as an Express trust-proxy subnet/keyword list (e.g. "loopback, 10.0.0.0/8")
  return raw;
}

const env = resolveEnv();

export const config = {
  env,
  isProd: env === 'production',
  isDev: env === 'development',
  isTest: env === 'test',
  port: intEnv('PORT', 3000, 0, 65535),
  host: process.env.HOST?.trim() || '0.0.0.0',
  trustProxy: parseTrustProxy(),
  /** SameSite policy for the session cookie. "None" is only for embedding the app in a third-party iframe. */
  cookieSameSite: ((): 'Strict' | 'Lax' | 'None' => {
    const raw = process.env.COOKIE_SAMESITE?.trim().toLowerCase();
    if (raw === 'lax') return 'Lax';
    if (raw === 'none') return 'None';
    return 'Strict';
  })(),
  /** "auto" sets Secure when the request arrived over HTTPS (supports plain-HTTP LAN deployments). */
  cookieSecure: ((): 'auto' | 'always' | 'never' => {
    const raw = process.env.COOKIE_SECURE?.trim().toLowerCase();
    if (raw === 'always' || raw === 'true') return 'always';
    if (raw === 'never' || raw === 'false') return 'never';
    return 'auto';
  })(),
  /** Set to true only if the app must be embedded in an iframe on another site. */
  allowEmbedding: boolEnv('ALLOW_EMBEDDING', false),
  logLevel: ((): 'debug' | 'info' | 'warn' | 'error' => {
    const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
    if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw;
    return env === 'test' ? 'warn' : 'info';
  })(),
  backup: {
    enabled: boolEnv('BACKUP_ENABLED', env === 'production'),
    intervalHours: intEnv('BACKUP_INTERVAL_HOURS', 6, 1, 24 * 30),
    keep: intEnv('BACKUP_KEEP', 28, 1, 1000),
  },
  /** Copy the bundled question banks into QUESTION_BANKS_DIR on boot when missing (never overwrites). */
  seedBundledBanks: boolEnv('SEED_BUNDLED_BANKS', env === 'production'),
  /** How long deleted quizzes / participants / attempts stay recoverable in the admin Trash. */
  trashRetentionDays: intEnv('TRASH_RETENTION_DAYS', 30, 1, 3650),
  sessionTtlMs: 1000 * 60 * 60 * 12,
  /** Database driver: 'sqlite' (legacy) or 'supabase' (PostgreSQL). Defaults to sqlite for backward compatibility. */
  dbDriver: ((): 'sqlite' | 'supabase' => {
    const raw = process.env.DB_DRIVER?.trim().toLowerCase();
    if (raw === 'supabase') return 'supabase';
    return 'sqlite';
  })(),
  supabase: {
    url: process.env.SUPABASE_URL?.trim() || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
  },
};

const WEAK_PASSCODES = new Set([
  'admin',
  'admin123',
  'administrator',
  'password',
  'password1',
  'passw0rd',
  'changeme',
  'change-me',
  'letmein',
  'qwerty',
  '12345678',
  '123456789',
  '1234567890',
]);

export const MIN_ADMIN_PASSWORD_LENGTH = 10;

/** Returns a human-readable problem with an admin passcode/password, or null when acceptable. */
export function adminPasswordProblem(value: string): string | null {
  if (value.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`;
  }
  if (WEAK_PASSCODES.has(value.toLowerCase())) {
    return 'is a commonly used password';
  }
  if (/^(my_?|your_?)/i.test(value) && /(passcode|password|secret|key)/i.test(value)) {
    return 'looks like an unreplaced placeholder from .env.example';
  }
  return null;
}

/**
 * Fail fast on unsafe production configuration. `adminConfigured` tells us whether an admin password
 * hash already exists in the database (so existing deployments are not locked out on upgrade).
 */
export function validateRuntimeConfig(adminConfigured: boolean): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();

  if (config.isProd) {
    if (!envPasscode && !adminConfigured) {
      errors.push(
        'ADMIN_PASSCODE is not set. In production the administrator password must be provided through the ' +
          'environment so nobody can claim the admin account through the setup screen first.'
      );
    }
    if (envPasscode) {
      const problem = adminPasswordProblem(envPasscode);
      if (problem) errors.push(`ADMIN_PASSCODE ${problem}.`);
    }
    if (config.cookieSameSite === 'None' && !config.allowEmbedding) {
      warnings.push('COOKIE_SAMESITE=None is set but ALLOW_EMBEDDING is false; the app will still refuse to be framed.');
    }
    if (config.cookieSecure === 'never') {
      warnings.push('COOKIE_SECURE=never: session cookies will be sent over plain HTTP. Use HTTPS in production.');
    }
    if (config.trustProxy === false) {
      warnings.push('TRUST_PROXY is disabled; if a reverse proxy sits in front of this server, client IPs will be wrong.');
    }
  } else if (envPasscode) {
    const problem = adminPasswordProblem(envPasscode);
    if (problem) warnings.push(`ADMIN_PASSCODE ${problem}.`);
  }
  return { errors, warnings };
}
