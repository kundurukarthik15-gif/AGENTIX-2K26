import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { adminClient, startServer, type TestServer } from './helpers.ts';

const dist = path.resolve(import.meta.dirname, '..', 'dist', 'index.html');
const built = fs.existsSync(dist);

describe('production static serving', { skip: built ? false : 'run "npm run build" first' }, () => {
  let server: TestServer;
  let bundle = '';
  before(async () => {
    server = await startServer({ NODE_ENV: 'production', BACKUP_ENABLED: 'false' });
    const html = fs.readFileSync(dist, 'utf8');
    bundle = html.match(/\/assets\/index-[^"]+\.js/)![0];
  });
  after(async () => {
    await server.stop();
  });

  it('serves the hashed bundle gzip-compressed from memory with immutable caching', async () => {
    const res = await fetch(server.base + bundle, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    assert.match(res.headers.get('cache-control') || '', /immutable/);
    assert.match(res.headers.get('content-type') || '', /javascript/);
    assert.match(res.headers.get('vary') || '', /Accept-Encoding/i);
    const original = fs.readFileSync(path.join(path.dirname(dist), bundle));
    // fetch() transparently decodes gzip, so the decoded body must equal the file on disk.
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), original);
  });

  it('seeds the bundled 1,000-question championship bank into an empty data volume on first boot', async () => {
    const admin = await adminClient(server.base, '10.77.0.1');
    const summary = await admin.get('/api/admin/question-bank/summary');
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    const file = (summary.body.summary?.byFile ?? summary.body.byFile).find((f: any) => f.filename === 'agentix_ai_bank.json');
    assert.ok(file, 'bundled bank was not seeded');
    assert.equal(file.count, 1000);
    assert.deepEqual(file.byDifficulty, { basic: 300, intermediate: 350, hard: 200, very_hard: 150 });
  });

  it('serves identity encoding to clients that do not accept gzip', async () => {
    const res = await fetch(server.base + bundle, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(res.headers.get('content-encoding'), null);
    assert.equal(res.status, 200);
  });

  it('supports conditional requests (304) via ETag', async () => {
    const first = await fetch(server.base + bundle);
    const etag = first.headers.get('etag')!;
    assert.ok(etag);
    const second = await fetch(server.base + bundle, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
  });

  it('serves index.html for app routes with revalidation and a CSP, but 404 for missing files', async () => {
    for (const p of ['/', '/admin', '/admin/trash']) {
      const res = await fetch(server.base + p);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      assert.match(res.headers.get('cache-control') || '', /no-cache|no-store/);
      assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
      assert.match(await res.text(), /<div id="root">/);
    }
    assert.equal((await fetch(server.base + '/assets/missing-abcdefgh.js')).status, 404);
    assert.equal((await fetch(server.base + '/nothing.js')).status, 404);
  });

  it('does not let encoded path tricks escape the dist folder', async () => {
    for (const p of ['/..%2Fserver.ts', '/%2e%2e/server.ts', '/assets/..%2f..%2fpackage.json']) {
      const res = await fetch(server.base + p);
      assert.ok(res.status === 404 || res.status === 400 || res.status === 403 || (await res.text()).includes('<div id="root">'), `${p} -> ${res.status}`);
      assert.ok(!(await fetch(server.base + p).then((r) => r.text())).includes('"name": "proctordesk"'), p);
    }
  });
});
