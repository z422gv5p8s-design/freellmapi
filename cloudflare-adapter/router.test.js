import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRetryAfterMs,
  selectFreeProviders,
  routeFreeProviders
} from './router.js';

const hosts = ['free-one.example', 'free-two.example'];
const provider = (overrides = {}) => ({
  id: 'one',
  baseUrl: 'https://free-one.example/v1',
  model: 'model-a',
  apiKey: 'test-secret',
  enabled: true,
  costClass: 'free',
  freeTierVerified: true,
  requiresPaymentMethod: false,
  requiresCard: false,
  priority: 1,
  ...overrides
});

test('rejects paid, unverified, disabled and card-required providers', () => {
  const selected = selectFreeProviders([
    provider(),
    provider({ id: 'paid', costClass: 'paid' }),
    provider({ id: 'unknown', freeTierVerified: false }),
    provider({ id: 'disabled', enabled: false }),
    provider({ id: 'card', requiresCard: true })
  ], hosts);
  assert.deepEqual(selected.map(item => item.id), ['one']);
});

test('rejects arbitrary or insecure endpoints', () => {
  const selected = selectFreeProviders([
    provider({ id: 'http', baseUrl: 'http://free-one.example/v1' }),
    provider({ id: 'unknown-host', baseUrl: 'https://attacker.example/v1' }),
    provider({ id: 'userinfo', baseUrl: 'https://user:pass@free-one.example/v1' })
  ], hosts);
  assert.equal(selected.length, 0);
});

test('uses the next free provider after a 429 without trying paid providers', async () => {
  const providers = [
    provider(),
    provider({
      id: 'two',
      baseUrl: 'https://free-two.example/v1',
      model: 'model-b',
      priority: 2
    }),
    provider({ id: 'paid', costClass: 'paid', priority: 3 })
  ];
  let calls = 0;
  const result = await routeFreeProviders({
    providers,
    allowedHosts: hosts,
    messages: [{ role: 'user', content: 'hello' }],
    fetchImpl: async url => {
      calls++;
      if (String(url).includes('free-one')) {
        return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
          status: 429,
          headers: { 'Retry-After': '2' }
        });
      }
      return new Response(JSON.stringify({
        model: 'model-b',
        choices: [{ message: { content: 'ok' } }]
      }), { status: 200 });
    }
  });
  assert.equal(result.reply, 'ok');
  assert.equal(result.provider, 'two');
  assert.equal(result.fallbackUsed, true);
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
});

test('stops on a non-retryable malformed request', async () => {
  let calls = 0;
  await assert.rejects(() => routeFreeProviders({
    providers: [provider(), provider({ id: 'two', baseUrl: 'https://free-two.example/v1', priority: 2 })],
    allowedHosts: hosts,
    messages: [{ role: 'user', content: 'hello' }],
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 });
    }
  }), error => error.status === 400);
  assert.equal(calls, 1);
});

test('parses and caps Retry-After values', () => {
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs('999999'), 86400000);
  assert.equal(parseRetryAfterMs('invalid'), undefined);
});

test('does not expose provider credentials in returned attempt diagnostics', async () => {
  const secret = 'never-log-this-secret';
  await assert.rejects(() => routeFreeProviders({
    providers: [provider({ apiKey: secret })],
    allowedHosts: hosts,
    messages: [{ role: 'user', content: 'hello' }],
    fetchImpl: async () => new Response('oops', { status: 503 })
  }), error => !JSON.stringify(error.attempts).includes(secret));
});
