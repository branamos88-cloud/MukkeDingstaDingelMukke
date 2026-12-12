import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTake } from '../frontend/vault.js';

test('only the matching publication releases the live session for the next render', () => {
  const current = { active: 'previous', takes: [{ id: 'previous' }], lyrics: 'Text', job: { id: 'next' }, levels: {} };
  const candidate = withTake(current, { id: 'next' });
  // The live session must be unchanged until the actual storage commit.
  assert.equal(current.takes.length, 1);
  assert.equal(current.job.id, 'next');
  assert.equal(withTake(current, { id: 'import' }).job.id, 'next');
  Object.assign(current, candidate);
  assert.equal(current.job, null);
  assert.equal(current.active, 'next');
  assert.equal(current.lyricDrafts.previous, 'Text');
  assert.deepEqual(current.takes.map(t => t.id), ['previous', 'next']);
  assert.equal(withTake(current, { id: 'next', title: 'Edit' }).takes.length, 2);
});
