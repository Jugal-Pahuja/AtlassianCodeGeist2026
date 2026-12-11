/**
 * Tests for the admin page's row editors: saved settings <-> editable rows,
 * and that every typo is reported instead of being dropped silently.
 *
 * Run with:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRows, fromRows, isoToInput, inputToIso } from '../src/frontend/settingsRows.js';

const strip = (rows) => rows.map(({ _k, ...r }) => r);

test('Dates: typed as "YYYY-MM-DD HH:MM" in UTC and shown back the same way', () => {
  assert.equal(inputToIso('2026-12-30 18:30'), '2026-12-30T18:30:00.000Z');
  assert.equal(inputToIso('2026-12-30T18:30+05:30'), '2026-12-30T13:00:00.000Z');
  assert.equal(isoToInput('2026-12-30T18:30:00.000Z'), '2026-12-30 18:30');
  assert.equal(inputToIso(''), '');
});

test('Round trip: saved lists become rows and back without changing', () => {
  const saved = {
    standardChanges: [{ id: 'copy', name: 'Copy change', maxRisk: 'LOW', description: '' }],
    codeIdentities: [{ accountId: 'acc-1', name: 'Priya', ids: ['github:priya-dev', 'email:priya@bank.example'] }],
    freezeWindows: [{ name: 'Month end', start: '2026-12-30T18:30:00.000Z', end: '2027-01-01T18:30:00.000Z' }],
    freezeMonthDays: [{ name: 'Salary day', days: [1, 30] }],
  };
  for (const key of Object.keys(saved)) {
    const rows = toRows[key](saved[key]);
    assert.ok(rows.every((r) => r._k), 'every row has a stable key');
    assert.deepEqual(fromRows[key](rows), saved[key], key);
  }
});

test('Empty rows are ignored; ids are tidied', () => {
  assert.deepEqual(fromRows.standardChanges([{ _k: 'a', id: '', name: '' }, { _k: 'b', id: ' Copy ', name: 'X', maxRisk: 'CRITICAL' }]), [{ id: 'copy', name: 'X', maxRisk: 'LOW', description: '' }]);
  assert.deepEqual(strip(toRows.freezeMonthDays(undefined)), []);
});

test('Typos are reported with a clear message, never dropped silently', () => {
  const cases = [
    [() => fromRows.standardChanges([{ id: 'Bad Id!', name: 'X' }]), /lowercase letters/],
    [() => fromRows.standardChanges([{ id: 'copy', name: '' }]), /give it a name/],
    [() => fromRows.codeIdentities([{ accountId: '', idsText: 'github:x' }]), /pick the Jira user/],
    [() => fromRows.codeIdentities([{ accountId: 'a', idsText: 'priya' }]), /must start with github:/],
    [() => fromRows.freezeWindows([{ name: 'X', start: 'tomorrow', end: '2027-01-01 10:00' }]), /must look like/],
    [() => fromRows.freezeWindows([{ name: 'X', start: '2027-01-02 10:00', end: '2027-01-01 10:00' }]), /end must be after the start/],
    [() => fromRows.freezeMonthDays([{ name: 'X', daysText: '1, 32' }]), /from 1 to 31/],
    [() => fromRows.freezeMonthDays([{ name: 'X', daysText: 'first' }]), /from 1 to 31/],
  ];
  for (const [fn, why] of cases) assert.throws(fn, why);
});
