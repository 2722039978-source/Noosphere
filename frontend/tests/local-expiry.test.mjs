import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './load-source.mjs';
const { localMinute, expiryInstant } = await loadSource('../src/features/nebula/local-expiry.ts');
test('local expiry rounds trip using the offset of the chosen date', () => {
  for (const month of [0, 6]) {
    const date = new Date(2026, month, 15, 16, 45, 0);
    const wall = month ? '2026-07-15T16:45' : '2026-01-15T16:45';
    assert.equal(localMinute(date.toISOString()), wall);
    assert.equal(expiryInstant(wall), date.toISOString());
  }
  const original = '2026-11-01T09:30:45.123Z';
  assert.equal(expiryInstant(localMinute(original), original), original);
  assert.equal(expiryInstant('garbage'), null);
  assert.equal(expiryInstant(''), '');
});
