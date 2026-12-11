import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

mock.module('@forge/kvs', { namedExports: { kvs: {}, WhereConditions: {} } });
const { explainChanges, describeChanges } = await import('../src/lib/record/governance.js');

test('F17: proposed settings changes read as plain words, not JSON', () => {
  const changes = [
    { key: 'freezeWindows', from: [], to: [{ name: 'Test freeze', start: '2026-12-11T18:40:00.000Z', end: '2026-12-11T19:05:00.000Z' }] },
    { key: 'fastLane', from: true, to: false },
    { key: 'expiryDays', from: 14, to: 7 },
    { key: 'contractors', from: ['a'], to: ['b'] },
  ];
  const items = explainChanges(changes);
  assert.deepEqual(items[0], { key: 'freezeWindows', label: 'Freeze windows', kind: 'list', added: ['Test freeze: 11 Dec 2026 18:40 UTC to 11 Dec 2026 19:05 UTC'], removed: [] });
  assert.deepEqual(items[1], { key: 'fastLane', label: 'Fast lane', kind: 'switch', from: 'On', to: 'Off' });
  assert.equal(items[2].to, '7');
  assert.deepEqual([items[3].added, items[3].removed], [['b'], ['a']]);
  const text = describeChanges(changes);
  assert.ok(!text.some((t) => t.includes('{')), 'no JSON in the text');
  assert.equal(text[3], 'Contractors: added 1 person, removed 1 person');
});
