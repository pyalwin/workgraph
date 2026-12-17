import assert from 'node:assert/strict';
import { test } from 'node:test';

test('embedding cancels a stalled request and does not loop on 503', async t => {
  process.env.HF_TOKEN = 'hf_test';
  const { embed } = await import('../src/lib/embeddings/huggingface');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let waiting = true;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(init.signal);
    if (waiting) {
      return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        t.mock.timers.tick(30_001);
      });
    }
    if (url.includes('inferenceProviderMapping')) {
      return Response.json({ inferenceProviderMapping: {
        'hf-inference': { task: 'feature-extraction', status: 'live', providerId: 'BAAI/bge-large-en-v1.5' },
      } });
    }
    calls++;
    if (calls > 1) throw new Error('Unexpected retry');
    return Response.json({ error: 'offline' }, { status: 503 });
  });
  await assert.rejects(embed('sample'), /cancelled/);
  waiting = false;
  await assert.rejects(embed('sample'));
  assert.equal(calls, 1);
});
