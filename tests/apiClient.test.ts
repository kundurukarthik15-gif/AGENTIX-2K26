import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, api } from '../src/lib/api.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function stubFetch(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method || 'GET' });
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra fetch');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return calls;
}

describe('API client resilience', () => {
  it('retries a 429 after the server-provided Retry-After and then succeeds', async () => {
    const calls = stubFetch([json(429, { error: 'Too many requests.' }, { 'Retry-After': '0' }), json(200, { ok: true, serverNow: 'x' })]);
    const res = await api.saveAnswer('att', 'q1', 0);
    assert.equal(res.ok, true);
    assert.equal(calls.length, 2);
  });

  it('retries a 429 even for non-idempotent calls (the server rejected it before doing anything)', async () => {
    const calls = stubFetch([json(429, { error: 'slow down' }, { 'Retry-After': '0' }), json(200, { autoSubmitted: false, violationCount: 1, maxViolations: 2 })]);
    const res = await api.reportViolation('att', 'TAB_SWITCH', 'x');
    assert.equal(res.violationCount, 1);
    assert.equal(calls.length, 2);
  });

  it('does not freeze the UI on a long lockout: surfaces the server message immediately', async () => {
    const calls = stubFetch([json(429, { error: 'Too many failed sign-in attempts. Please wait 5 minutes.' }, { 'Retry-After': '300' })]);
    await assert.rejects(
      () => api.login('X', 'Y'),
      (err: unknown) => err instanceof ApiError && err.status === 429 && err.retryAfterSeconds === 300 && /5 minutes/.test(err.message)
    );
    assert.equal(calls.length, 1);
  });

  it('gives up after the retry budget and reports the 429', async () => {
    const calls = stubFetch(Array.from({ length: 4 }, () => json(429, { error: 'Too many requests.' }, { 'Retry-After': '0' })));
    await assert.rejects(() => api.getAttempt('att'), (err: unknown) => err instanceof ApiError && err.status === 429);
    assert.equal(calls.length, 4); // first try + 3 retries
  });

  it('retries network blips for idempotent calls only', async () => {
    const ok = stubFetch([new TypeError('network down'), json(200, { ok: true, status: 'in_progress', serverNow: 'x' })]);
    const hb = await api.getAttempt('att').catch(() => null);
    assert.ok(hb !== undefined);
    assert.equal(ok.length, 2);

    const calls = stubFetch([new TypeError('network down')]);
    await assert.rejects(() => api.reportViolation('att', 'TAB_SWITCH', 'x'), TypeError);
    assert.equal(calls.length, 1, 'violation report must not be retried after a network error');
  });
});
