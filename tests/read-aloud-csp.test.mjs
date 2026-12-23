import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('production CSP permits only the required voice media sources', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const header = config.headers.flatMap(rule => rule.headers).find(h => h.key === 'Content-Security-Policy');
  assert.ok(header);
  const directives = new Map(header.value.split(';').map(d => {
    const [name, ...sources] = d.trim().split(/\s+/);
    return [name, sources];
  }));
  assert.deepEqual(directives.get('media-src'), [
    "'self'", 'blob:', 'data:', 'https://tekzjuuerbozevmznymd.supabase.co/storage/v1/object/sign/note-audio/',
  ]);
  assert.deepEqual(directives.get('script-src'), ["'self'"]);
  assert.deepEqual(directives.get('object-src'), ["'none'"]);
});
