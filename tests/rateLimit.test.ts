import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../server/rateLimit.ts';

describe('RateLimiter', () => {
  it('limits hits within a window and recovers after it', async () => {
    const rl = new RateLimiter();
    assert.equal(rl.hit('k', 2, 80), true);
    assert.equal(rl.hit('k', 2, 80), true);
    assert.equal(rl.hit('k', 2, 80), false);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(rl.hit('k', 2, 80), true);
    rl.stop();
  });

  it('counts failures separately from checks and can be reset', () => {
    const rl = new RateLimiter();
    for (let i = 0; i < 3; i += 1) rl.fail('who', 60_000);
    assert.equal(rl.isLimited('who', 3), true);
    assert.equal(rl.isLimited('who', 4), false);
    assert.ok(rl.retryAfterSeconds('who') > 0);
    rl.reset('who');
    assert.equal(rl.isLimited('who', 3), false);
    rl.stop();
  });

  it('stays memory-bounded when flooded with unique keys', () => {
    const rl = new RateLimiter(100);
    for (let i = 0; i < 5_000; i += 1) rl.fail(`attacker-${i}`, 60_000);
    assert.ok(rl.size() <= 100, `size ${rl.size()} exceeded cap`);
    rl.stop();
  });
});
