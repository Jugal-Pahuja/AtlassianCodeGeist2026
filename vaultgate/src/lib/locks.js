/**
 * Hard locks — guardrails that NO setting can switch off.
 *
 * Most VaultGate behaviour follows the bank's own policy and is configurable
 * (protected by the two-admin rule, F17). These three are different: they
 * are the foundation every other promise rests on, so they are enforced in
 * code and cannot be changed by anyone, not even two admins together.
 *
 *   FAIL_CLOSED   If VaultGate cannot finish a check (API down, timeout,
 *                 bug), the approval is refused. Never "allow on error".
 *   NO_AI_APPROVE AI agents, bots and app accounts can never approve a
 *                 release, not even with an emergency override.
 *   NO_SILENT_APPROVAL  Every approval leaves a permanent receipt. If a
 *                 ticket reaches an approval status WITHOUT passing
 *                 VaultGate (e.g. the check was removed from the workflow),
 *                 that bypass itself is written into the receipt chain and
 *                 the ticket is flagged.
 *
 * Watch-only mode (F16) is a separate, explicit trial mode: there VaultGate
 * never refuses anything by design, but it still records everything.
 */

export const HARD_LOCKS = [
  {
    id: 'FAIL_CLOSED',
    title: 'Fail-closed',
    detail: 'If VaultGate cannot finish its check, the approval is refused. It never allows on error.',
  },
  {
    id: 'NO_AI_APPROVE',
    title: 'AI and bots never approve',
    detail: 'AI agents, bots and app accounts can never approve a release, not even with an emergency override.',
  },
  {
    id: 'NO_SILENT_APPROVAL',
    title: 'No approval without a receipt',
    detail: 'Every approval writes a permanent receipt. An approval that skipped VaultGate is itself recorded in the chain and flagged.',
  },
];

/**
 * Apply the hard locks to any settings object. Called whenever settings are
 * read or validated, so a value stored by an older version, a manual KVS
 * edit or a bug can never weaken them. Pure.
 */
export function enforceHardLocks(config) {
  return { ...config, failClosed: true };
}
