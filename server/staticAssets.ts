import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import type express from 'express';

/**
 * Serves the built frontend from memory, gzip-compressed ONCE at boot.
 *
 * Compressing the JS bundle per request costs real CPU: when a whole class opens the page together
 * that work lands in the same second as the sign-in burst. Here every response is a cached buffer.
 */
interface Asset {
  raw: Buffer;
  gzip: Buffer | null;
  type: string;
  etag: string;
  cacheControl: string;
}

const COMPRESSIBLE: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const MAX_PRECOMPRESS_BYTES = 8 * 1024 * 1024;
const HASHED_BUNDLE = /^\/assets\/.+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;

function walk(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export interface StaticAssets {
  middleware: express.RequestHandler;
  /** Sends index.html (SPA fallback) using the same cached, compressed bytes. */
  sendIndex: (req: express.Request, res: express.Response) => void;
}

export function loadStaticAssets(distDir: string): StaticAssets {
  const assets = new Map<string, Asset>();
  for (const rel of walk(distDir)) {
    const type = COMPRESSIBLE[path.extname(rel).toLowerCase()];
    if (!type) continue; // images etc. are already compressed; express.static handles them
    const raw = fs.readFileSync(path.join(distDir, rel));
    if (raw.length > MAX_PRECOMPRESS_BYTES) continue;
    const etag = `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 27)}"`;
    const cacheControl = HASHED_BUNDLE.test(rel)
      ? 'public, max-age=31536000, immutable'
      : rel === '/index.html'
        ? 'no-cache'
        : 'public, max-age=86400';
    assets.set(rel, {
      raw,
      gzip: raw.length >= 512 ? zlib.gzipSync(raw, { level: 9 }) : null,
      type,
      etag,
      cacheControl,
    });
  }
  const index = assets.get('/index.html');
  if (!index) throw new Error('dist/index.html is missing. Run "npm run build" first.');

  const send = (req: express.Request, res: express.Response, asset: Asset, cacheOverride?: string) => {
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', asset.etag);
    res.setHeader('Cache-Control', cacheOverride ?? asset.cacheControl);
    if (req.headers['if-none-match'] === asset.etag) {
      res.status(304).end();
      return;
    }
    res.type(asset.type);
    const wantsGzip = asset.gzip !== null && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    const body = wantsGzip ? asset.gzip! : asset.raw;
    if (wantsGzip) res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(body.length));
    res.end(req.method === 'HEAD' ? undefined : body);
  };

  return {
    middleware: (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      let key = req.path;
      try {
        key = decodeURIComponent(key);
      } catch {
        return next();
      }
      if (key === '/') key = '/index.html';
      const asset = assets.get(key);
      if (!asset) return next();
      send(req, res, asset);
    },
    sendIndex: (req, res) => send(req, res, index, 'no-cache'),
  };
}
