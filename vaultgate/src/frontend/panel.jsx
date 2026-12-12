/**
 * VaultGate issue panel (UI Kit).
 *
 * Layout, top to bottom:
 *
 *   1. Status card   – coloured card with an icon, a headline, one sentence
 *                      and the main action (F28 "Can I approve this?").
 *   2. Alerts        – only when something is really wrong (changed after
 *                      approval, tampered receipt, emergency override).
 *   3. Tab bar       – Overview | Approvers | Readiness | Evidence, drawn with
 *                      Pressable boxes so the active tab gets Jira's blue
 *                      underline and a count badge.
 *   4. Tab content   – cards built from Box + xcss using Atlassian design
 *                      tokens, so colours follow Jira (including dark mode).
 *   5. Footer        – one quiet "Runs on Atlassian" line (F29).
 *
 * Features shown here:
 *  F5  Chain map (boxes joined by lines): Docs → Code → Ticket → Approver
 *  F6  Why you can't approve + independent approver suggestions
 *  F4  Drift: what changed after approval, with a before/after diff
 *  F3  Receipt details and fingerprint check
 *  F2  Buddy-ring / rubber-stamp warnings
 *  Part C/D: F22 incident trace-back view, F23 approver promise checklist,
 *  F26 AI agent badges, F19 approved vs deployed commit, F16 watch-only,
 *  F24 rule tags, F29 "Runs on Atlassian" footer.
 *
 * All data comes from the `getOverview` resolver in one call.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Inline, Stack, Text, Heading, Lozenge, SectionMessage, User, Button,
  LoadingButton, Spinner, DynamicTable, Code, xcss, Tooltip, Icon, Badge, Pressable,
  Modal, ModalTransition, ModalHeader, ModalTitle, ModalBody, ModalFooter, TextArea, Textfield, Label,
  ProgressBar, ButtonGroup, Checkbox, Tag, TagGroup,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { controlFor, FRAMEWORK_NOTE } from '../lib/rules/controls.js';

/* =============================== styles =============================== */
/*
 * Every colour, space and radius below is an Atlassian design token, so the
 * panel matches Jira's own look and switches correctly in dark mode.
 */

// A plain bordered card, the basic building block of every tab.
const cardBase = {
  backgroundColor: 'elevation.surface',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'radius.large',
  padding: 'space.200',
};
const card = xcss(cardBase);

// Two cards side by side, sharing the row equally (Readiness tab).
const halfCard = xcss({ ...cardBase, flexGrow: 1, width: '100%' });

// Fixed-width label column for key/value rows (receipt details).
const fieldLabel = xcss({ width: '140px', minWidth: '140px' });

// One row inside a card list, separated from the next by a thin line.
const listRow = xcss({
  paddingBlock: 'space.150',
  borderBottomWidth: 'border.width',
  borderBottomStyle: 'solid',
  borderBottomColor: 'color.border',
});
const listRowLast = xcss({ paddingBlock: 'space.150' });

// Status card at the top, tinted by tone.
const statusCard = {
  danger: xcss({ ...cardBase, backgroundColor: 'color.background.danger', borderColor: 'color.border.danger' }),
  warning: xcss({ ...cardBase, backgroundColor: 'color.background.warning', borderColor: 'color.border.warning' }),
  success: xcss({ ...cardBase, backgroundColor: 'color.background.success', borderColor: 'color.border.success' }),
  info: xcss({ ...cardBase, backgroundColor: 'color.background.information', borderColor: 'color.border.information' }),
  neutral: xcss({ ...cardBase, backgroundColor: 'color.background.neutral', borderColor: 'color.border' }),
};

// Emergency card: neutral card with a red edge on the left.
const dangerEdgeCard = xcss({
  ...cardBase,
  borderLeftWidth: 'border.width.selected',
  borderLeftColor: 'color.border.danger',
});

// Custom tab bar: a grey baseline with the active tab underlined in blue.
const tabBar = xcss({
  borderBottomWidth: 'border.width',
  borderBottomStyle: 'solid',
  borderBottomColor: 'color.border',
});
const tabBase = {
  paddingBlock: 'space.100',
  paddingInline: 'space.150',
  backgroundColor: 'color.background.neutral.subtle',
  borderBottomWidth: 'border.width.selected',
  borderBottomStyle: 'solid',
  borderTopLeftRadius: 'radius.small',
  borderTopRightRadius: 'radius.small',
};
const tabStyle = {
  active: xcss({ ...tabBase, borderBottomColor: 'color.border.selected' }),
  idle: xcss({
    ...tabBase,
    borderBottomColor: 'color.border.disabled',
    ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered' },
  }),
};

// Chain map: one box per step, joined by short lines.
const stepBase = {
  ...cardBase,
  padding: 'space.150',
  borderTopWidth: 'border.width.selected',
  flexGrow: 1,
  minWidth: '130px',
};
const stepStyle = {
  ok: xcss({ ...stepBase, borderTopColor: 'color.border.success' }),
  bad: xcss({ ...stepBase, borderTopColor: 'color.border.danger', backgroundColor: 'color.background.danger' }),
  warn: xcss({ ...stepBase, borderTopColor: 'color.border.warning', backgroundColor: 'color.background.warning' }),
  neutral: xcss({ ...stepBase, borderTopColor: 'color.border' }),
};
const connectorBase = { height: '2px', width: '24px', minWidth: '24px' };
const connectorStyle = {
  ok: xcss({ ...connectorBase, backgroundColor: 'color.background.success.bold' }),
  bad: xcss({ ...connectorBase, backgroundColor: 'color.background.danger.bold' }),
  warn: xcss({ ...connectorBase, backgroundColor: 'color.background.warning.bold' }),
  neutral: xcss({ ...connectorBase, backgroundColor: 'color.background.neutral' }),
};

// Before/after diff lines (F4).
const diffLine = {
  added: xcss({ backgroundColor: 'color.background.success', paddingInline: 'space.100' }),
  removed: xcss({ backgroundColor: 'color.background.danger', paddingInline: 'space.100' }),
  same: xcss({ paddingInline: 'space.100' }),
};

/* ============================ lookup tables ============================ */

// Per tone: icon, icon colour and text colour, reused across the panel.
const TONE = {
  ok: { glyph: 'check-circle', icon: 'color.icon.success', text: 'color.text.success' },
  bad: { glyph: 'cross-circle', icon: 'color.icon.danger', text: 'color.text.danger' },
  warn: { glyph: 'warning', icon: 'color.icon.warning', text: 'color.text.warning' },
  neutral: { glyph: 'info', icon: 'color.icon.subtle', text: 'color.text.subtlest' },
};

const STATE_LOOK = {
  CLEARED: { tone: 'success', title: 'Cleared to ship', text: 'Approved by an independent person.' },
  DRIFT: { tone: 'danger', title: 'Changed after approval', text: 'Something was edited after sign-off. This release needs re-approval.' },
  REOPENED: { tone: 'warning', title: 'Sent back for re-approval', text: 'Something was edited after sign-off, so the old approval no longer counts.' },
  EXPIRED: { tone: 'warning', title: 'Approval expired', text: 'The approval is too old to ship. Ask for a new approval.' },
  SHIPPED: { tone: 'neutral', title: 'Shipped', text: 'This release has gone live.' },
  TEMPORARY: { tone: 'warning', title: 'Emergency approval', text: 'Approved with an emergency override. A security review is due.' },
  MISMATCH: { tone: 'danger', title: 'Shipped code ≠ approved code', text: 'The code that went live is not the code that was approved.' },
  BYPASSED: { tone: 'danger', title: 'Approved without VaultGate', text: 'This ticket reached an approval status without passing the VaultGate check. It is recorded permanently and must be re-approved.' },
};

// Change Autopilot lanes.
const LANE_LOOK = {
  STANDARD: { appearance: 'success', text: 'Standard change', detail: 'Verified standard change: an independent approver is enough, no CAB meeting needed.' },
  NORMAL: { appearance: 'inprogress', text: 'Normal change · CAB', detail: 'Needs the usual independent approver(s) and a Change Advisory Board member among them.' },
  EMERGENCY: { appearance: 'removed', text: 'Emergency', detail: 'An emergency override is active.' },
};

const BLOCK_LOOK = {
  SOD: { tone: 'danger', title: "You can't approve this release" },
  PRECHECK: { tone: 'warning', title: 'Not ready for approval yet' },
  QUORUM: { tone: 'info', title: 'More sign-offs needed' },
  FREEZE: { tone: 'warning', title: 'Release freeze in force' },
  PROMISE: { tone: 'warning', title: 'Sign the approver promise first' },
  AGENT: { tone: 'danger', title: 'AI agents cannot approve releases' },
  CAB: { tone: 'info', title: 'Waiting for a CAB member' },
  CODE: { tone: 'danger', title: 'Code evidence problem' },
  REVIEW: { tone: 'info', title: 'Open the Review room first' },
  UNCHECKED: { tone: 'warning', title: "Part of this release couldn't be checked" },
};

// Icon and colour for the status card, per tone.
const STATUS_ICON = {
  danger: { glyph: 'cross-circle', color: 'color.icon.danger' },
  warning: { glyph: 'warning', color: 'color.icon.warning' },
  success: { glyph: 'check-circle', color: 'color.icon.success' },
  info: { glyph: 'info', color: 'color.icon.information' },
  neutral: { glyph: 'info', color: 'color.icon.subtle' },
};

const RISK_LOOK = { LOW: 'success', MEDIUM: 'inprogress', HIGH: 'moved', CRITICAL: 'removed' };
const RISK_TONE = { LOW: 'ok', MEDIUM: 'warn', HIGH: 'warn', CRITICAL: 'bad' };

/* ============================ small helpers ============================ */

const shortHash = (hash) => (hash ? `${hash.slice(0, 12)}…` : '—');
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Grey secondary text. */
const Subtle = ({ children, size = 'medium' }) => <Text size={size} color="color.text.subtle">{children}</Text>;

/**
 * Control id badge (e.g. VG-SOD-1). Hovering shows what the control checks
 * and the international frameworks it helps evidence (guidance only).
 */
const ControlBadge = ({ code }) => {
  const c = controlFor(code);
  if (!c) return null;
  const tip = `${c.id} ${c.name}. ${c.what}${c.refs.length ? ` Related: ${c.refs.join('; ')}.` : ''} ${FRAMEWORK_NOTE}`;
  return <Tooltip content={tip}><Code>{c.id}</Code></Tooltip>;
};

/** Heading used at the top of each card. */
const CardTitle = ({ children, extra }) => (
  <Inline space="space.100" alignBlock="center" spread="space-between">
    <Heading as="h4" size="xsmall">{children}</Heading>
    {extra}
  </Inline>
);

/** Rows inside a card, with a thin divider between them. */
const RowList = ({ items, render, empty }) => {
  if (!items.length) return empty || null;
  return (
    <Stack>
      {items.map((item, i) => (
        <Box key={item.key || i} xcss={i === items.length - 1 ? listRowLast : listRow}>{render(item)}</Box>
      ))}
    </Stack>
  );
};

/** One "label: value" row with the labels lined up in a column. */
const Field = ({ label, children }) => (
  <Inline space="space.200" alignBlock="start">
    <Box xcss={fieldLabel}><Subtle>{label}</Subtle></Box>
    {children}
  </Inline>
);

/** F29: data never leaves Atlassian. */
const RunsOnAtlassian = () => (
  <Inline space="space.050" alignBlock="center">
    <Icon glyph="lock" label="" size="small" color="color.icon.subtle" />
    <Text size="small" color="color.text.subtlest">Runs on Atlassian · VaultGate data stays in your Atlassian cloud.</Text>
  </Inline>
);

/** Custom tab bar: blue underline on the active tab, count badge per tab. */
const TabBar = ({ tabs, active, onSelect }) => (
  <Box xcss={tabBar}>
    <Inline space="space.050">
      {tabs.map((t) => (
        <Pressable key={t.id} xcss={t.id === active ? tabStyle.active : tabStyle.idle} onClick={() => onSelect(t.id)}>
          <Inline space="space.075" alignBlock="center">
            <Text weight={t.id === active ? 'semibold' : 'medium'} color={t.id === active ? 'color.text.selected' : 'color.text.subtle'}>{t.label}</Text>
            {t.badge !== undefined && <Badge appearance={t.id === active ? 'primary' : 'default'}>{t.badge}</Badge>}
          </Inline>
        </Pressable>
      ))}
    </Inline>
  </Box>
);

/** One box in the chain map. */
const ChainStep = ({ glyph, title, detail, status, tone }) => (
  <Box xcss={stepStyle[tone]}>
    <Stack space="space.075">
      <Inline space="space.075" alignBlock="center">
        <Icon glyph={glyph} label="" size="small" color="color.icon.subtle" />
        <Text weight="semibold">{title}</Text>
      </Inline>
      <Text size="small" color="color.text.subtle" maxLines={2}>{detail}</Text>
      <Inline space="space.050" alignBlock="center">
        <Icon glyph={TONE[tone].glyph} label="" size="small" color={TONE[tone].icon} />
        <Text size="small" weight="medium" color={TONE[tone].text}>{status}</Text>
      </Inline>
    </Stack>
  </Box>
);

const Connector = ({ tone }) => <Box xcss={connectorStyle[tone]} />;

/* ======================= F22 incident trace-back ======================= */

const IncidentView = ({ data, reload }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const attach = async () => {
    setBusy(true);
    setErr(null);
    try {
      await invoke('attachTrace', { issueKey: data.issueKey });
      reload();
    } catch (e) {
      setErr(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  const rows = (data.trace || []).map((t) => ({
    key: String(t.receipt),
    cells: [
      { key: 'rel', content: <Stack space="space.025"><Text weight="medium">{t.issueKey}</Text><Subtle size="small">{t.summary}</Subtle></Stack> },
      { key: 'when', content: <Subtle size="small">{`#${t.receipt} · ${when(t.approvedAt)}`}</Subtle> },
      { key: 'who', content: <Inline space="space.050" shouldWrap>{(t.approvers || []).map((id) => <User key={id} accountId={id} />)}</Inline> },
      {
        key: 'flags',
        content: (
          <Stack space="space.025">
            <Inline space="space.050" shouldWrap>
              {t.risk && <Lozenge appearance={RISK_LOOK[t.risk]}>{`Risk ${t.risk}`}</Lozenge>}
              {t.kind === 'BREAK_GLASS' && <Lozenge appearance="moved">Emergency override</Lozenge>}
              {(t.changedAfterApproval || []).length > 0 && <Lozenge appearance="removed">Changed after approval</Lozenge>}
            </Inline>
            <Subtle size="small">{(t.why || []).join(' · ')}</Subtle>
          </Stack>
        ),
      },
    ],
  }));
  return (
    <Stack space="space.200">
      <Box xcss={statusCard.info}>
        <Inline space="space.150" alignBlock="center">
          <Icon glyph="issue" label="" size="large" color="color.icon.information" />
          <Stack space="space.050">
            <Heading as="h3" size="small">Incident trace-back</Heading>
            <Text>Recent approved releases that touched the same system, best match first.</Text>
          </Stack>
        </Inline>
      </Box>
      {err && <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage>}
      <DynamicTable
        head={{ cells: [{ key: 'rel', content: 'Release' }, { key: 'when', content: 'Receipt' }, { key: 'who', content: 'Approved by' }, { key: 'flags', content: 'Why it matches' }] }}
        rows={rows}
        emptyView={<Text>No recent approved release matches this incident.</Text>}
      />
      <Inline space="space.100" alignBlock="center">
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!rows.length} onClick={attach}>Attach to incident</LoadingButton>
        {data.attached && <Subtle size="small">{`Attached ${when(data.attached.at)}`}</Subtle>}
      </Inline>
      <RunsOnAtlassian />
    </Stack>
  );
};

/* ================================ panel ================================ */

// F7: shown on VaultGate's own break-glass review ticket (not a release).
const BreakGlassReviewView = ({ data, reload, refreshing }) => {
  const [asking, setAsking] = useState(null);
  const [asked, setAsked] = useState({});
  const [askError, setAskError] = useState(null);
  const ask = async (accountId) => {
    setAsking(accountId);
    setAskError(null);
    try {
      await invoke('requestReview', { issueKey: data.issueKey, accountId });
      setAsked((m) => ({ ...m, [accountId]: true }));
    } catch (e) {
      setAskError(e.message || String(e));
    } finally {
      setAsking(null);
    }
  };
  const reviewers = data.reviewers || [];
  return (
  <Stack space="space.150">
    {data.reviewedAt ? (
      <SectionMessage appearance="success" title="Emergency review done">
        <Text>{`${data.releaseKey} was reviewed on ${when(data.reviewedAt)}. It is no longer temporary.`}</Text>
      </SectionMessage>
    ) : data.viewerBlocked ? (
      <SectionMessage appearance="warning" title="You cannot close this review">
        <Text>{`You used or approved the emergency override on ${data.releaseKey}, so you cannot move this ticket to Done.`}</Text>
        <Text>{`Next: ask an independent person (someone who did not use or approve the override) to review ${data.releaseKey} and move this ticket to Done. Review due: ${when(data.deadline)}.`}</Text>
      </SectionMessage>
    ) : (
      <SectionMessage appearance="information" title={`Emergency review for ${data.releaseKey}`}>
        <Text>{`This ticket is not a release, so it is not approved. Check what was shipped in ${data.releaseKey} under the emergency override, then move this ticket to Done. The person who used or approved the override cannot close this review.`}</Text>
        <Text>{`Review due: ${when(data.deadline)}.`}</Text>
      </SectionMessage>
    )}
    <Text>{`Override used: ${when(data.at)}. Reason: ${(data.reason || '—').replace(/\.+$/, '')}${data.incidentKey ? ` · Incident ${data.incidentKey}` : ''}.`}</Text>
    {data.status && <Text>{`Current status: ${data.status}`}</Text>}
    {!data.reviewedAt && <Text>{`After you move it to Done, VaultGate clears ${data.releaseKey} on its next check.`}</Text>}
    {!data.reviewedAt && data.viewerBlocked && (
      <Stack space="space.100">
        <Heading as="h4" size="xsmall">Find an independent reviewer</Heading>
        {reviewers.length === 0 && <Text>No independent person found among the people who can be assigned this ticket.</Text>}
        {reviewers.map((r) => (
          <Inline key={r.accountId} space="space.100" alignBlock="center" spread="space-between">
            <User accountId={r.accountId} />
            {asked[r.accountId]
              ? <Lozenge appearance="success">Asked</Lozenge>
              : <LoadingButton appearance="primary" isLoading={asking === r.accountId} onClick={() => ask(r.accountId)}>Ask</LoadingButton>}
          </Inline>
        ))}
        {askError && <SectionMessage appearance="error"><Text>{askError}</Text></SectionMessage>}
      </Stack>
    )}
    <Inline>
      <LoadingButton appearance="default" isLoading={refreshing} onClick={reload}>Refresh</LoadingButton>
    </Inline>
  </Stack>
  );
};

const Panel = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [diff, setDiff] = useState(null);
  const [diffLoading, setDiffLoading] = useState(null);
  const [asked, setAsked] = useState({});
  const [asking, setAsking] = useState(null);
  // Which tab is open: overview | review | approvers | readiness | evidence.
  const [tab, setTab] = useState('overview');
  // Review Room: loaded the first time the tab is opened.
  const [rv, setRv] = useState(null); // { pages, review }
  const [rvOpen, setRvOpen] = useState({}); // section -> content
  const [rvBusy, setRvBusy] = useState(null);
  const [rvNote, setRvNote] = useState('');
  const [rvNoteSaved, setRvNoteSaved] = useState(false);
  // F7 break-glass dialog
  const [glassOpen, setGlassOpen] = useState(false);
  const [glassReason, setGlassReason] = useState('');
  const [glassIncident, setGlassIncident] = useState('');
  const [glassBusy, setGlassBusy] = useState(false);
  const [glassError, setGlassError] = useState(null);
  // F23 approver promise
  const [promise, setPromise] = useState({});
  const [promiseBusy, setPromiseBusy] = useState(false);

  // True while a reload is in flight, so the Refresh button can show a spinner.
  const [refreshing, setRefreshing] = useState(false);

  const load = () => {
    setError(null);
    setRefreshing(true);
    invoke('getOverview')
      .then(setData)
      .catch((e) => setError(e.message || String(e)))
      .finally(() => setRefreshing(false));
  };
  // Wrapped so the effect returns nothing (React expects nothing or a cleanup function).
  useEffect(() => { load(); }, []);

  // Review Room: start (once) when the tab is first opened. The server works
  // out what is being approved and notes that the review started.
  useEffect(() => {
    if (tab !== 'review' || rv || !data) return;
    setRvBusy('start');
    invoke('reviewStart', { issueKey: data.issueKey })
      .then((r) => { setRv(r); setRvNote(r.review?.note || ''); })
      .catch((e) => setError(e.message || String(e)))
      .finally(() => setRvBusy(null));
  }, [tab, data]);

  const openSection = async (section) => {
    setRvBusy(section);
    try {
      const r = await invoke('reviewOpen', { issueKey: data.issueKey, section });
      setRvOpen((o) => ({ ...o, [section]: r.content ?? true }));
      setRv((v) => ({ ...v, review: r.review }));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setRvBusy(null);
    }
  };

  const saveNote = async () => {
    setRvBusy('note');
    setRvNoteSaved(false);
    try {
      const r = await invoke('reviewNote', { issueKey: data.issueKey, note: rvNote });
      setRv((v) => ({ ...v, review: r.review }));
      setRvNoteSaved(true);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setRvBusy(null);
    }
  };

  const showDiff = async (d) => {
    setDiffLoading(d.pageId);
    try {
      setDiff(await invoke('getDiff', { issueKey: data.issueKey, pageId: d.pageId, fromVersion: d.approvedVersion, toVersion: d.newVersion }));
      setTab('overview');
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setDiffLoading(null);
    }
  };

  const ask = async (accountId) => {
    setAsking(accountId);
    try {
      await invoke('requestApproval', { issueKey: data.issueKey, accountId });
      setAsked({ ...asked, [accountId]: true });
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setAsking(null);
    }
  };

  const breakGlass = async () => {
    setGlassBusy(true);
    setGlassError(null);
    try {
      await invoke('breakGlass', { issueKey: data.issueKey, reason: glassReason, incidentKey: glassIncident });
      setGlassOpen(false);
      setGlassReason('');
      setGlassIncident('');
      load();
    } catch (e) {
      setGlassError(e.message || String(e));
    } finally {
      setGlassBusy(false);
    }
  };

  const signPromise = async () => {
    setPromiseBusy(true);
    try {
      await invoke('signPromise', { issueKey: data.issueKey, answers: promise });
      load();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setPromiseBusy(false);
    }
  };

  if (error && !data) {
    return (
      <SectionMessage appearance="error" title="VaultGate could not load">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner label="Checking the approval chain" />;
  if (data.mode === 'incident') return <IncidentView data={data} reload={load} />;
  if (data.mode === 'breakGlassReview') return <BreakGlassReviewView data={data} reload={load} refreshing={refreshing} />;

  /* ----------------------- work out what to show ----------------------- */

  const { evidence, viewerDecision, receipt, liveDrift, people, suggestions, state, risk, precheck } = data;
  const aiChanges = data.aiChanges || [];
  const pageDrift = (liveDrift || []).filter((d) => d.type === 'page' || d.type === 'unlinked');
  const ticketDrift = (liveDrift || []).find((d) => d.type === 'ticket');
  const hasDrift = pageDrift.length > 0 || Boolean(ticketDrift);
  const viewerHits = viewerDecision.violations || [];
  const viewerTouchedPage = viewerHits.some((v) => v.refType === 'page');
  const viewerTouchedTicket = viewerHits.some((v) => v.refType === 'issue');
  const approved = Boolean(receipt) && state?.state !== 'SHIPPED';
  const okPages = (evidence.pages || []).filter((p) => p.ok);
  const agentIds = new Set((data.agents || []).map((a) => a.accountId));
  // PROMISE: the viewer may approve once they sign, so the promise card must show.
  const canSignOff = viewerDecision.allowed || ['QUORUM', 'PROMISE'].includes(viewerDecision.reason);
  const receiptBroken = Boolean(receipt) && !receipt.check?.ok;
  const checks = precheck?.checks || [];
  const checksDone = checks.filter((c) => c.ok).length;
  const signoffs = data.signoffs || [];
  const approverList = suggestions || [];

  // 1. Status card: tone, headline and one sentence.
  const autopilot = data.autopilot || { on: false };
  const lane = autopilot.lane;
  let status;
  if (data.bypass && !data.bypass.cleared) {
    status = STATE_LOOK.BYPASSED;
  } else if (receiptBroken) {
    status = { tone: 'danger', title: 'Approval record altered', text: 'This receipt no longer matches its fingerprint. Ask a Jira admin to check the chain.' };
  } else if (hasDrift) {
    status = STATE_LOOK.DRIFT;
  } else if (receipt) {
    status = STATE_LOOK[state?.state] || STATE_LOOK.CLEARED;
  } else if (viewerDecision.allowed) {
    status = { tone: 'success', title: 'You can approve this release', text: "You didn't create, edit or own anything in this release." };
  } else {
    const look = BLOCK_LOOK[viewerDecision.reason] || BLOCK_LOOK.SOD;
    const first = viewerHits[0];
    const more = viewerHits.length > 1 ? ` (and ${plural(viewerHits.length - 1, 'more reason')})` : '';
    const text = viewerDecision.reason === 'SOD' && first
      ? `Because ${lowerFirst(first.detail).replace(/\.$/, '')}${more}. Ask an independent person instead.`
      : viewerDecision.message || 'See the Approvers tab for details.';
    status = { tone: look.tone, title: look.title, text };
  }
  const showFindApprover = !receipt && !viewerDecision.allowed && approverList.length > 0;

  // 2. Chain map tones.
  const unreadablePages = (evidence.pages || []).filter((p) => p.ok === false);
  const docsTone = pageDrift.length ? 'bad' : !approved && viewerTouchedPage ? 'bad' : unreadablePages.length ? 'warn' : okPages.length ? 'ok' : 'neutral';
  const ticketTone = ticketDrift ? 'bad' : !approved && viewerTouchedTicket ? 'bad' : 'ok';
  // Code: from signed attestations (who wrote it, who reviewed it).
  const code = evidence.code || {};
  const prs = code.prs || [];
  const viewerWroteCode = viewerHits.some((v) => v.refType === 'code');
  let codeTone;
  let codeStatus;
  if ((code.rejected || []).length) { codeTone = 'bad'; codeStatus = 'Evidence failed check'; }
  else if ((code.findings || []).length) { codeTone = 'bad'; codeStatus = 'Review not independent'; }
  else if (viewerWroteCode && !approved) { codeTone = 'bad'; codeStatus = 'You wrote code'; }
  else if (code.available && (code.unmapped || []).length) { codeTone = 'warn'; codeStatus = 'Unknown authors'; }
  else if (code.available) { codeTone = 'ok'; codeStatus = 'Independent review'; }
  else if (data.needsCode) { codeTone = 'bad'; codeStatus = 'Evidence required'; }
  else if (aiChanges.length || agentIds.size) { codeTone = 'warn'; codeStatus = aiChanges.length ? 'AI-written' : 'AI agent'; }
  else { codeTone = 'neutral'; codeStatus = 'No PR linked'; }
  const approverTone = receipt ? (receiptBroken ? 'bad' : state?.state === 'EXPIRED' ? 'warn' : 'ok') : viewerDecision.allowed ? 'ok' : 'bad';

  const docsStep = {
    glyph: 'page',
    title: 'Spec docs',
    detail: okPages.length ? okPages.slice(0, 2).map((p) => `${p.title} (v${p.version})`).join(', ') : 'No Confluence spec linked',
    status: pageDrift.length ? 'Edited after approval' : viewerTouchedPage && !approved ? 'You edited a doc' : unreadablePages.length ? `${plural(unreadablePages.length, 'doc')} not checked` : okPages.length ? `${plural(okPages.length, 'doc')} checked` : 'Not linked',
    tone: docsTone,
  };
  const codeStep = {
    glyph: 'code',
    title: 'Code',
    detail: prs.length
      ? `${prs.slice(0, 2).map((p) => p.ref).join(', ')}${prs.length > 2 ? ` +${prs.length - 2}` : ''}`
      : aiChanges.length
        ? `Written with ${[...new Set(aiChanges.map((c) => c.tool || 'AI'))].join(', ')}`
        : agentIds.size ? 'An AI agent worked on this' : (data.needsCode ? 'Signed code evidence is required for this risk level' : 'No signed pull-request evidence yet'),
    status: codeStatus,
    tone: codeTone,
  };
  const ticketStep = {
    glyph: 'issue',
    title: `Ticket ${evidence.root.key}`,
    detail: `${evidence.root.status} · ${plural((evidence.issues || []).length, 'ticket')} checked`,
    status: ticketDrift ? 'Edited after approval' : viewerTouchedTicket && !approved ? 'You worked on it' : 'Checked',
    tone: ticketTone,
  };
  const approverStep = {
    glyph: 'person',
    title: 'Approver',
    detail: receipt ? `Receipt #${receipt.seq}` : 'You, viewing now',
    status: receipt
      ? (receiptBroken ? 'Record altered' : receipt.kind === 'BREAK_GLASS' ? 'Emergency override' : 'Independent')
      : viewerDecision.allowed ? 'You can approve' : "You can't approve",
    tone: approverTone,
  };

  /* ------------------------------ tabs ------------------------------ */

  const myReview = rv?.review || data.review || { opened: false };
  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'review', label: 'Review room', badge: myReview.opened && myReview.current ? `${myReview.sections.length}/6` : undefined },
    { id: 'approvers', label: 'Approvers', badge: receipt ? undefined : approverList.length },
    { id: 'readiness', label: 'Readiness', badge: checks.length ? `${checksDone}/${checks.length}` : undefined },
    { id: 'evidence', label: 'Evidence', badge: (people || []).length },
  ];

  /* ---- Overview ---- */
  const overview = (
    <Stack space="space.200">
      {/* F5 chain map */}
      <Inline space="space.0" alignBlock="center">
        <ChainStep {...docsStep} />
        <Connector tone={docsTone} />
        <ChainStep {...codeStep} />
        <Connector tone={codeTone} />
        <ChainStep {...ticketStep} />
        <Connector tone={ticketTone} />
        <ChainStep {...approverStep} />
      </Inline>

      {/* F4 diff viewer, opened from the alert above */}
      {diff && (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle extra={<Button appearance="subtle" onClick={() => setDiff(null)}>Hide</Button>}>
              {`${diff.title}: v${diff.fromVersion} → v${diff.toVersion}`}
            </CardTitle>
            <Inline space="space.075">
              <Lozenge appearance="success">{`+${diff.added} added`}</Lozenge>
              <Lozenge appearance="removed">{`−${diff.removed} removed`}</Lozenge>
            </Inline>
            {(diff.lines || []).length === 0 && <Subtle>No text changes (formatting only).</Subtle>}
            {(diff.lines || []).map((l, i) => (
              <Box key={i} xcss={diffLine[l.kind]}>
                <Text size="small">{`${l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '− ' : '  '}${l.text}`}</Text>
              </Box>
            ))}
          </Stack>
        </Box>
      )}

      {/* F23 approver promise (high-risk releases) */}
      {!receipt && data.promise?.needed && canSignOff && !data.promise.signedByViewer && (
        <Box xcss={card}>
          <Stack space="space.150">
            <CardTitle>Approver promise</CardTitle>
            <Subtle>This is a high-risk release. Tick all three before you approve. Your promise is saved in the receipt.</Subtle>
            {(data.promise.items || []).map((item) => (
              <Checkbox key={item.id} label={item.text} isChecked={Boolean(promise[item.id])} onChange={(e) => setPromise({ ...promise, [item.id]: e.target.checked })} />
            ))}
            <Inline>
              <LoadingButton appearance="primary" isLoading={promiseBusy}
                isDisabled={!(data.promise.items || []).every((i) => promise[i.id])} onClick={signPromise}>Sign promise</LoadingButton>
            </Inline>
          </Stack>
        </Box>
      )}
      {!receipt && data.promise?.signedByViewer && (
        <Inline space="space.075" alignBlock="center">
          <Icon glyph="check-circle" label="" size="small" color="color.icon.success" />
          <Text>You signed the approver promise.</Text>
        </Inline>
      )}

      {/* F19 approved vs deployed code */}
      {(data.approvedCommit || (data.deploys || []).length > 0) && (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle>Approved = shipped</CardTitle>
            {data.approvedCommit && (
              <Inline space="space.100" alignBlock="center"><Subtle>Approved commit</Subtle><Code>{String(data.approvedCommit).slice(0, 12)}</Code></Inline>
            )}
            {(data.deploys || []).map((d, i) => (
              <Inline key={i} space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={d.verdict === 'MATCH' ? 'success' : d.verdict === 'UNVERIFIED' ? 'moved' : 'removed'}>{d.verdict}</Lozenge>
                <Subtle>{`Deployed ${String(d.sha || '').slice(0, 12)} to ${d.environment || 'production'} · ${when(d.at)}${(d.reports || 1) > 1 ? ` · reported ${d.reports}×` : ''}`}</Subtle>
              </Inline>
            ))}
          </Stack>
        </Box>
      )}

      {/* F4 re-approval: the release changed after approval and was sent back. */}
      {data.reopened?.withdrawn && !receipt && (
        <SectionMessage appearance="warning" title="Approval withdrawn">
          <Inline space="space.050" alignBlock="center" shouldWrap>
            {data.reopened.withdrawn.by ? <User accountId={data.reopened.withdrawn.by} /> : <Text>Someone</Text>}
            <Text>{`moved this ticket back to "${data.reopened.withdrawn.to}" on ${when(data.reopened.withdrawn.at)}.`}</Text>
          </Inline>
          <Text>{`Receipt #${data.reopened.previousSeq} no longer counts. This release needs a fresh independent approval before it can ship.`}</Text>
        </SectionMessage>
      )}
      {data.reopened && !data.reopened.withdrawn && !receipt && (
        <SectionMessage appearance="information" title="Sent back for re-approval">
          <Text>
            {`${data.reopened.reason}. Receipt #${data.reopened.previousSeq} no longer covers this release${data.reopened.movedTo ? `, so VaultGate moved it back to "${data.reopened.movedTo}"` : ''}. Any independent person can approve it again, including the previous approver if they didn't make the change.`}
          </Text>
        </SectionMessage>
      )}

      {/* F2 warnings */}
      {receipt && (receipt.warnings || []).filter((w) => w.rule === 'RS-1').map((w, i) => (
        <SectionMessage key={`rs${i}`} appearance="warning" title="Possible rubber stamp">
          <Text>{w.detail}</Text>
        </SectionMessage>
      ))}
      {(receipt?.ring || data.viewerRing) && (
        <SectionMessage appearance="warning" title="Buddy-approval pattern">
          <Text>
            {(() => {
              const ring = receipt?.ring || data.viewerRing;
              return `These two people have approved each other's work repeatedly (${ring.aApprovedB} and ${ring.bApprovedA} times recently). Consider a third approver.`;
            })()}
          </Text>
        </SectionMessage>
      )}
      {!receipt && data.teamCheck?.shared?.length > 0 && (
        <SectionMessage appearance="information" title="You share a team with someone who worked on this">
          <Inline space="space.050" alignBlock="center" shouldWrap>
            <Text>Atlassian Teams shows you in the same team as</Text>
            {data.teamCheck.shared.map((p) => <User key={p.accountId} accountId={p.accountId} />)}
            <Text>{'. VaultGate does not block this. It is recorded with your approval so auditors can see it.'}</Text>
          </Inline>
        </SectionMessage>
      )}
      {(viewerDecision.warnings || []).filter((w) => w.rule === 'EV-1').map((w, i) => (
        <SectionMessage key={`ev${i}`} appearance="information" title={w.title}>
          <Text>{w.detail}</Text>
        </SectionMessage>
      ))}

      {/* F7 break-glass: only offered when the viewer is blocked */}
      {!receipt && !data.breakGlass && !viewerDecision.allowed && data.breakGlassAvailable?.ok && (
        <Box xcss={dangerEdgeCard}>
          <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
            <Inline space="space.150" alignBlock="start">
              <Icon glyph="warning" label="" size="medium" color="color.icon.danger" />
              <Stack space="space.050">
                <Text weight="semibold">Production outage right now?</Text>
                <Subtle>You can override the rules in a real emergency. VaultGate marks the release temporary, opens a 24-hour security review and records it forever.</Subtle>
              </Stack>
            </Inline>
            <Button appearance="danger" onClick={() => setGlassOpen(true)}>Emergency override</Button>
          </Inline>
        </Box>
      )}
    </Stack>
  );

  /* ---- Review room: see exactly what you are approving ---- */
  const SECTION_INFO = [
    { id: 'summary', glyph: 'issue', title: 'What happens when you approve', hint: 'The ticket, its risk and lane, and the code that will be approved.' },
    { id: 'spec', glyph: 'page', title: 'Spec changes', hint: 'Each linked Confluence page, compared with the version that was last approved.' },
    { id: 'ticket', glyph: 'document', title: 'Ticket', hint: 'The full ticket text as it is now.' },
    { id: 'code', glyph: 'code', title: 'Code', hint: 'Pull requests, who wrote and reviewed them, and the files they change.' },
    { id: 'risk', glyph: 'warning', title: 'Risk and readiness', hint: 'Why it has this risk level, and which checks are done.' },
    { id: 'people', glyph: 'people', title: 'Who was involved', hint: 'Everyone who created, edited or owns something in this release.' },
  ];
  const seen = new Set(myReview.current ? myReview.sections : []);
  const minutes = (sec) => (sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec}s`);

  const sectionBody = (id) => {
    const content = rvOpen[id];
    if (id === 'summary') {
      return (
        <Stack space="space.075">
          <Text>{`${evidence.root.key}: ${evidence.root.summary || ''}`}</Text>
          <Inline space="space.075" shouldWrap>
            {risk && <Lozenge appearance={RISK_LOOK[risk.level]}>{`Risk ${risk.level}`}</Lozenge>}
            {autopilot.on && lane && LANE_LOOK[lane.lane] && <Lozenge appearance={LANE_LOOK[lane.lane].appearance}>{LANE_LOOK[lane.lane].text}</Lozenge>}
            <Lozenge>{`Status: ${evidence.root.status}`}</Lozenge>
          </Inline>
          {code.latestMergeSha
            ? <Inline space="space.100" alignBlock="center"><Subtle>Code that will be approved</Subtle><Code>{code.latestMergeSha.slice(0, 12)}</Code></Inline>
            : <Subtle>No merged commit is linked yet.</Subtle>}
          <Subtle>{viewerDecision.allowed ? 'You are independent of this work.' : (viewerDecision.message || '').split('\n')[0]}</Subtle>
        </Stack>
      );
    }
    if (id === 'spec') {
      if (!Array.isArray(content) || !content.length) return <Subtle>No Confluence spec is linked to this ticket.</Subtle>;
      return (
        <Stack space="space.150">
          {content.map((p) => (
            <Stack key={p.id} space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text weight="semibold">{p.title}</Text>
                {p.mode === 'diff' && <Lozenge appearance="inprogress">{`v${p.approvedVersion} → v${p.version}`}</Lozenge>}
                {p.mode === 'diff' && <Lozenge appearance="success">{`+${p.added}`}</Lozenge>}
                {p.mode === 'diff' && <Lozenge appearance="removed">{`−${p.removed}`}</Lozenge>}
                {p.mode === 'full' && <Lozenge>{`v${p.version} · first approval, full text`}</Lozenge>}
                {p.mode === 'unchanged' && <Lozenge appearance="success">{`v${p.version} · unchanged since last approval`}</Lozenge>}
              </Inline>
              {p.mode === 'error' && <Text color="color.text.danger">{p.error}</Text>}
              {p.mode === 'diff' && (p.lines || []).map((l, i) => (
                <Box key={i} xcss={diffLine[l.kind]}>
                  <Text size="small">{`${l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '− ' : '  '}${l.text}`}</Text>
                </Box>
              ))}
              {(p.mode === 'full' || p.mode === 'unchanged') && String(p.text || '').split('\n').filter(Boolean).slice(0, 80).map((line, i) => (
                <Text key={i} size="small">{line}</Text>
              ))}
            </Stack>
          ))}
        </Stack>
      );
    }
    if (id === 'ticket') {
      const t = content && typeof content === 'object' ? content : null;
      if (!t) return null;
      return (
        <Stack space="space.050">
          <Text weight="semibold">{`${t.key}: ${t.summary || ''}`}</Text>
          {String(t.text || '').split('\n').slice(1).filter(Boolean).slice(0, 120).map((line, i) => <Text key={i}>{line}</Text>)}
        </Stack>
      );
    }
    if (id === 'code') {
      if (!prs.length) return <Subtle>{data.needsCode ? 'No signed code evidence yet, and this release needs it.' : 'No signed pull-request evidence on this ticket.'}</Subtle>;
      return (
        <Stack space="space.100">
          {prs.map((p) => (
            <Stack key={p.ref} space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text weight="semibold">{p.ref}</Text>
                <Lozenge appearance={p.state === 'MERGED' ? 'success' : 'inprogress'}>{p.state}</Lozenge>
                {p.title && <Subtle>{p.title}</Subtle>}
              </Inline>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Subtle size="small">Written by</Subtle>
                {p.author.accountId ? <User accountId={p.author.accountId} /> : <Text>{p.author.label}</Text>}
                <Subtle size="small">· Reviewed by</Subtle>
                {p.approvers.length ? p.approvers.map((x) => (x.accountId ? <User key={x.accountId} accountId={x.accountId} /> : <Text key={x.label}>{x.label}</Text>)) : <Text>nobody</Text>}
              </Inline>
            </Stack>
          ))}
          {(evidence.codeFiles || []).length > 0 && (
            <Stack space="space.025">
              <Subtle size="small">{`Files changed (${evidence.codeFiles.length})`}</Subtle>
              {evidence.codeFiles.slice(0, 60).map((f) => <Code key={f}>{f}</Code>)}
              {evidence.codeFiles.length > 60 && <Subtle size="small">{`…and ${evidence.codeFiles.length - 60} more`}</Subtle>}
            </Stack>
          )}
        </Stack>
      );
    }
    if (id === 'risk') {
      return (
        <Stack space="space.075">
          {risk && <Text>{`Risk ${risk.level}: ${risk.reasons.join(' · ')}`}</Text>}
          {checks.map((c) => (
            <Inline key={c.id} space="space.075" alignBlock="center">
              <Icon glyph={c.ok ? 'check-circle' : c.required ? 'cross-circle' : 'warning'} label="" size="small" color={c.ok ? 'color.icon.success' : c.required ? 'color.icon.danger' : 'color.icon.warning'} />
              <Text>{c.ok ? c.title : `${c.title}: ${c.fix}`}</Text>
            </Inline>
          ))}
          {autopilot.on && lane && (lane.reasons || []).map((r, i) => <Subtle key={i}>{r}</Subtle>)}
        </Stack>
      );
    }
    if (id === 'people') {
      return (
        <Stack space="space.075">
          {(people || []).map((p) => (
            <Inline key={p.accountId} space="space.100" alignBlock="center" shouldWrap>
              <User accountId={p.accountId} />
              <Subtle size="small">{p.entries.slice(0, 3).map((e) => e.label.replace(/^are /, 'is ')).join(' · ')}</Subtle>
            </Inline>
          ))}
          {!(people || []).length && <Subtle>Nobody found in the chain.</Subtle>}
        </Stack>
      );
    }
    return null;
  };

  const reviewTab = (
    <Stack space="space.200">
      <Box xcss={card}>
        <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
          <Inline space="space.150" alignBlock="center">
            <Icon glyph="watch" label="" size="medium" color="color.icon.subtle" />
            <Stack space="space.025">
              <Text weight="semibold">Everything you are approving, in one place</Text>
              <Subtle>Open whatever you need, in any order. Your review is recorded with this approval.</Subtle>
            </Stack>
          </Inline>
          {rvBusy === 'start'
            ? <Spinner size="small" label="Preparing the review" />
            : myReview.opened && (
              <Subtle size="small">{myReview.current ? `Viewed ${myReview.sections.length} of 6 sections · ${minutes(myReview.durationSeconds)}` : 'The work changed since your last review'}</Subtle>
            )}
        </Inline>
      </Box>
      {data.requireReviewRoom && !receipt && (
        <SectionMessage appearance="information">
          <Text>Your bank's policy: the Review Room must be opened for the current version before you approve.</Text>
        </SectionMessage>
      )}

      <Box xcss={card}>
        <RowList
          items={SECTION_INFO.map((x) => ({ ...x, key: x.id }))}
          render={(x) => (
            <Stack space="space.100">
              <Inline space="space.150" alignBlock="center" spread="space-between">
                <Inline space="space.100" alignBlock="center">
                  <Icon glyph={x.glyph} label="" size="small" color="color.icon.subtle" />
                  <Stack space="space.025">
                    <Text weight="semibold">{x.title}</Text>
                    <Subtle size="small">{x.hint}</Subtle>
                  </Stack>
                </Inline>
                <Inline space="space.100" alignBlock="center">
                  {seen.has(x.id) && <Lozenge appearance="success">Viewed</Lozenge>}
                  {rvOpen[x.id] === undefined
                    ? <LoadingButton isLoading={rvBusy === x.id} isDisabled={!rv} onClick={() => openSection(x.id)}>View</LoadingButton>
                    : <Button appearance="subtle" onClick={() => setRvOpen((o) => { const n = { ...o }; delete n[x.id]; return n; })}>Hide</Button>}
                </Inline>
              </Inline>
              {rvOpen[x.id] !== undefined && sectionBody(x.id)}
            </Stack>
          )}
        />
      </Box>

      <Box xcss={card}>
        <Stack space="space.100">
          <CardTitle>Your note (optional)</CardTitle>
          <TextArea value={rvNote} onChange={(e) => { setRvNote(e.target.value); setRvNoteSaved(false); }} placeholder="e.g. Checked the rollback steps with the ops team." />
          <Inline space="space.100" alignBlock="center">
            <LoadingButton isLoading={rvBusy === 'note'} isDisabled={!rv} onClick={saveNote}>Save note</LoadingButton>
            {rvNoteSaved && <Subtle size="small">Saved with your review.</Subtle>}
          </Inline>
        </Stack>
      </Box>
    </Stack>
  );

  /* ---- Approvers (F6 + F11) ---- */
  const approversTab = (
    <Stack space="space.200">
      {!receipt && !viewerDecision.allowed && (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle>{viewerDecision.reason === 'SOD' ? 'Why you are blocked' : (BLOCK_LOOK[viewerDecision.reason]?.title || 'Why you are blocked')}</CardTitle>
            {viewerDecision.reason === 'SOD' ? (
              <RowList
                items={viewerHits.slice(0, 6).map((v, i) => ({ ...v, key: `v${i}` }))}
                render={(v) => (
                  <Inline space="space.150" alignBlock="center" spread="space-between">
                    <Inline space="space.100" alignBlock="center">
                      <Icon glyph={v.refType === 'page' ? 'page' : 'issue'} label="" size="small" color="color.icon.danger" />
                      <Text>{v.detail}</Text>
                    </Inline>
                    <Inline space="space.075" alignBlock="center">
                      <ControlBadge code={v.rule} />
                      <Lozenge appearance={v.hop > 0 ? 'moved' : 'removed'}>{v.hop > 0 ? (v.hopName || `${v.hop} steps back`) : 'Direct'}</Lozenge>
                    </Inline>
                  </Inline>
                )}
              />
            ) : <Text>{viewerDecision.message}</Text>}
          </Stack>
        </Box>
      )}

      {!receipt && viewerDecision.allowed && (
        <Box xcss={statusCard.success}>
          <Inline space="space.100" alignBlock="center">
            <Icon glyph="check-circle" label="" color="color.icon.success" />
            <Text>You are independent of this work. Look through the Review room, then move the ticket to your approval status when you're ready.</Text>
          </Inline>
        </Box>
      )}

      {receipt ? (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle>Approved by</CardTitle>
            <Inline space="space.150" shouldWrap>
              {(receipt.signoffs || [receipt.approverId]).map((id) => <User key={id} accountId={id} />)}
            </Inline>
          </Stack>
        </Box>
      ) : (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle extra={<Badge>{approverList.length}</Badge>}>
              {viewerDecision.reason === 'PRECHECK' ? 'Ask one of these people once it is ready' : 'Independent approvers'}
            </CardTitle>
            <Subtle size="small">Not involved in this work, ranked by project knowledge and current workload.</Subtle>
            <RowList
              items={approverList.map((s) => ({ ...s, key: s.accountId }))}
              empty={<Subtle>No independent approver found among people assignable in this project.</Subtle>}
              render={(s) => (
                <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
                  <Stack space="space.050">
                    <User accountId={s.accountId} />
                    {s.why && <Subtle size="small">{s.why}</Subtle>}
                  </Stack>
                  {asked[s.accountId]
                    ? <Lozenge appearance="success">Asked</Lozenge>
                    : <LoadingButton isLoading={asking === s.accountId} onClick={() => ask(s.accountId)}>Ask to approve</LoadingButton>}
                </Inline>
              )}
            />
          </Stack>
        </Box>
      )}

      <Inline space="space.075" alignBlock="center">
        <Icon glyph="info" label="" size="small" color="color.icon.subtle" />
        <Subtle size="small">VaultGate checks again the moment the ticket moves to Approved, and writes a tamper-proof receipt.</Subtle>
      </Inline>
    </Stack>
  );

  /* ---- Readiness (F10 pre-check, F12 risk, quorum, F14 contractors) ---- */
  const readinessTab = (
    <Stack space="space.200">
      {/* Change Autopilot lane */}
      {autopilot.on && lane && LANE_LOOK[lane.lane] && (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle extra={<Lozenge appearance={LANE_LOOK[lane.lane].appearance} isBold>{LANE_LOOK[lane.lane].text}</Lozenge>}>Change lane</CardTitle>
            <Text>{LANE_LOOK[lane.lane].detail}</Text>
            <RowList
              items={(lane.reasons || []).map((r, i) => ({ key: `r${i}`, text: r }))}
              render={(r) => (
                <Inline space="space.100" alignBlock="center">
                  <Icon glyph={lane.lane === 'STANDARD' ? 'check-circle' : 'info'} label="" size="small" color={lane.lane === 'STANDARD' ? 'color.icon.success' : 'color.icon.subtle'} />
                  <Text>{r.text}</Text>
                </Inline>
              )}
            />
            {lane.lane === 'NORMAL' && (
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Icon glyph={autopilot.cabSigned ? 'check-circle' : 'people'} label="" size="small" color={autopilot.cabSigned ? 'color.icon.success' : 'color.icon.subtle'} />
                {autopilot.cabMembers.length
                  ? <Text>{autopilot.cabSigned ? 'A CAB member has signed off.' : 'Waiting for one of the CAB members:'}</Text>
                  : <Text color="color.text.danger">No CAB members are configured, so this change cannot be approved yet (fail-closed).</Text>}
                {!autopilot.cabSigned && autopilot.cabMembers.slice(0, 5).map((id) => <User key={id} accountId={id} />)}
              </Inline>
            )}
            {lane.lane === 'NORMAL' && <Subtle size="small">Small, low-risk change? Ask an admin which standard-change label (std-…) applies and add it to the ticket.</Subtle>}
          </Stack>
        </Box>
      )}
      {risk && (
        <Inline space="space.200" alignBlock="stretch">
          <Box xcss={halfCard}>
            <Stack space="space.075">
              <Subtle size="small">Risk level</Subtle>
              <Inline space="space.100" alignBlock="center">
                <Icon glyph={TONE[RISK_TONE[risk.level]].glyph} label="" color={TONE[RISK_TONE[risk.level]].icon} />
                <Heading as="h3" size="small">{risk.level.charAt(0) + risk.level.slice(1).toLowerCase()}</Heading>
              </Inline>
              <Subtle size="small">{risk.reasons.join(' · ')}</Subtle>
            </Stack>
          </Box>
          <Box xcss={halfCard}>
            <Stack space="space.075">
              <Subtle size="small">Independent sign-offs</Subtle>
              <Heading as="h3" size="small">{receipt ? 'Complete' : `${signoffs.length} of ${risk.needed}`}</Heading>
              <ProgressBar
                value={receipt ? 1 : Math.min(1, signoffs.length / risk.needed)}
                appearance={receipt || signoffs.length >= risk.needed ? 'success' : 'default'}
              />
              {signoffs.length > 0 && (
                <Inline space="space.100" shouldWrap>{signoffs.map((x) => <User key={x.accountId} accountId={x.accountId} />)}</Inline>
              )}
            </Stack>
          </Box>
        </Inline>
      )}

      {checks.length > 0 && state?.state !== 'SHIPPED' && (
        <Box xcss={card}>
          <Stack space="space.100">
            <CardTitle extra={<Subtle size="small">{`${checksDone} of ${checks.length} done`}</Subtle>}>Before you ask for approval</CardTitle>
            <ProgressBar value={checks.length ? checksDone / checks.length : 0} appearance={checksDone === checks.length ? 'success' : 'default'} />
            <RowList
              items={checks.map((c) => ({ ...c, key: c.id }))}
              render={(c) => {
                const tone = c.ok ? 'ok' : c.required ? 'bad' : 'warn';
                return (
                  <Inline space="space.150" alignBlock="start" spread="space-between">
                    <Inline space="space.100" alignBlock="start">
                      <Icon glyph={TONE[tone].glyph} label="" size="small" color={TONE[tone].icon} />
                      <Stack space="space.025">
                        <Text weight="medium">{c.title}</Text>
                        {!c.ok && c.fix && <Subtle size="small">{c.fix}</Subtle>}
                      </Stack>
                    </Inline>
                    <Lozenge appearance={c.ok ? 'success' : c.required ? 'removed' : 'moved'}>{c.ok ? 'Done' : c.required ? 'Missing' : 'Suggested'}</Lozenge>
                  </Inline>
                );
              }}
            />
          </Stack>
        </Box>
      )}

      {(data.contractors || []).length > 0 && (
        <SectionMessage appearance="warning" title="Contractor work">
          <Text>{data.needsSeniorLead ? 'A contractor worked on sensitive banking code, so a senior full-time lead must be one of the approvers.' : 'A contractor worked on this release. Contractors cannot approve it.'}</Text>
        </SectionMessage>
      )}
      {data.fastLanePinged && (
        <Inline space="space.075" alignBlock="center">
          <Icon glyph="check-circle" label="" size="small" color="color.icon.success" />
          <Subtle>Fast lane: the best approver was pinged automatically.</Subtle>
        </Inline>
      )}
    </Stack>
  );

  /* ---- Evidence (who touched what + F3 receipt) ---- */
  const evidenceTab = (
    <Stack space="space.200">
      <Box xcss={card}>
        <Stack space="space.100">
          <CardTitle extra={<Badge>{(people || []).length}</Badge>}>Who was involved</CardTitle>
          <Subtle size="small">{`Everyone who created, edited or owns something in this release, checked ${plural(data.config.depth, 'step')} back.`}</Subtle>
          <RowList
            items={(people || []).map((p) => ({ ...p, key: p.accountId }))}
            empty={<Subtle>No people found in the chain.</Subtle>}
            render={(p) => (
              <Inline space="space.150" alignBlock="start" spread="space-between">
                <Inline space="space.200" alignBlock="start">
                  <Inline space="space.050" alignBlock="center">
                    <User accountId={p.accountId} />
                    {agentIds.has(p.accountId) && <Lozenge appearance="new">AI agent</Lozenge>}
                  </Inline>
                  <Stack space="space.025">
                    {p.entries.slice(0, 4).map((e, i) => <Text key={i}>{e.label.replace(/^are /, 'is ').replace(/^./, (c) => c.toUpperCase())}</Text>)}
                  </Stack>
                </Inline>
                <Lozenge appearance={p.closestHop === 0 ? 'default' : 'moved'}>{p.closestHop === 0 ? 'Direct' : `${p.closestHop} step${p.closestHop > 1 ? 's' : ''} back`}</Lozenge>
              </Inline>
            )}
          />
        </Stack>
      </Box>

      {/* Code evidence: pull requests from signed attestations */}
      <Box xcss={card}>
        <Stack space="space.100">
          <CardTitle extra={<Badge>{prs.length}</Badge>}>Pull requests</CardTitle>
          <Subtle size="small">{code.available ? 'From signed attestations your CI pipeline wrote to this ticket. Anything not signed with the VaultGate secret is refused.' : (data.needsCode ? 'This release needs signed code evidence before it can be approved. Your CI pipeline writes it to this ticket.' : 'No signed code evidence on this ticket yet. Your CI pipeline can write it here.')}</Subtle>
          {(code.rejected || []).map((r, i) => (
            <Inline key={`rj${i}`} space="space.100" alignBlock="start">
              <Icon glyph="cross-circle" label="" size="small" color="color.icon.danger" />
              <Text color="color.text.danger">{`Attestation ${r.index + 1} failed verification: ${r.reason}`}</Text>
            </Inline>
          ))}
          {(code.findings || []).map((f, i) => (
            <Inline key={`f${i}`} space="space.100" alignBlock="center">
              <Icon glyph="cross-circle" label="" size="small" color="color.icon.danger" />
              <ControlBadge code={f.rule} />
              <Text color="color.text.danger">{f.text}</Text>
            </Inline>
          ))}
          {(code.unmapped || []).length > 0 && (
            <Inline space="space.100" alignBlock="center">
              <Icon glyph="warning" label="" size="small" color="color.icon.warning" />
              <Text>{`Not linked to a Jira user: ${code.unmapped.join(', ')}. Their independence can't be proven until an admin maps them.`}</Text>
            </Inline>
          )}
          <RowList
            items={prs.map((p) => ({ ...p, key: p.ref }))}
            render={(p) => {
              // Mapped people show as Jira users; unmapped ones by their code identity.
              const who = (x) => (x.accountId ? <User key={x.accountId} accountId={x.accountId} /> : <Text key={x.label}>{x.label}</Text>);
              return (
                <Stack space="space.075">
                  <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
                    <Inline space="space.100" alignBlock="center">
                      <Icon glyph="branch" label="" size="small" color="color.icon.subtle" />
                      <Text weight="semibold">{p.ref}</Text>
                      {p.title && <Subtle size="small">{p.title}</Subtle>}
                    </Inline>
                    <Inline space="space.075">
                      <Lozenge appearance={p.state === 'MERGED' ? 'success' : p.state === 'OPEN' ? 'inprogress' : 'default'}>{p.state}</Lozenge>
                      <Lozenge appearance={p.independentApprovals > 0 ? 'success' : 'removed'}>{`${p.independentApprovals} independent review${p.independentApprovals === 1 ? '' : 's'}`}</Lozenge>
                    </Inline>
                  </Inline>
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Subtle size="small">Author</Subtle>{who(p.author)}
                    <Subtle size="small">{`· ${plural(p.commits, 'commit')} · Reviewed by`}</Subtle>
                    {p.approvers.length ? p.approvers.map(who) : <Text>nobody</Text>}
                  </Inline>
                  {p.mergeSha && <Inline space="space.100" alignBlock="center"><Subtle size="small">Merged commit</Subtle><Code>{p.mergeSha.slice(0, 12)}</Code></Inline>}
                </Stack>
              );
            }}
          />
        </Stack>
      </Box>

      {receipt ? (
        <Box xcss={card}>
          <Stack space="space.150">
            <CardTitle extra={receipt.check?.ok ? <Lozenge appearance="success">Verified</Lozenge> : <Lozenge appearance="removed">Tampered</Lozenge>}>
              {`Receipt #${receipt.seq}`}
            </CardTitle>
            <Stack space="space.100">
              <Field label="Approved"><Text>{when(receipt.approvedAt)}</Text></Field>
              <Field label="Fingerprint"><Tooltip content={receipt.hash}><Code>{shortHash(receipt.hash)}</Code></Tooltip></Field>
              <Field label="Chained to"><Code>{receipt.seq === 1 ? 'genesis' : shortHash(receipt.prevHash)}</Code></Field>
              <Field label="Locked docs">
                <Stack space="space.025">
                  {(receipt.pages || []).filter((p) => p.ok).length
                    ? (receipt.pages || []).filter((p) => p.ok).map((p) => <Text key={p.id}>{`${p.title} (v${p.version})`}</Text>)
                    : <Text>None</Text>}
                </Stack>
              </Field>
            </Stack>
            {Object.keys(receipt.reviews || {}).length > 0 && (
              <Stack space="space.075">
                <Subtle>How it was reviewed</Subtle>
                {Object.entries(receipt.reviews).map(([id, r]) => (
                  <Inline key={id} space="space.100" alignBlock="center" shouldWrap>
                    <User accountId={id} />
                    <Subtle size="small">{r.opened ? `viewed ${r.sections.length} of 6 sections · ${minutes(r.durationSeconds)}${r.current ? '' : ' · an earlier version'}` : 'did not open the Review Room'}</Subtle>
                    {r.note && <Text size="small">{`"${r.note}"`}</Text>}
                  </Inline>
                ))}
                {(receipt.reviewObservations || []).map((o, i) => (
                  <Inline key={`o${i}`} space="space.075" alignBlock="center">
                    <Icon glyph="info" label="" size="small" color="color.icon.subtle" />
                    <Subtle size="small">{`Observation: ${o.text}`}</Subtle>
                  </Inline>
                ))}
              </Stack>
            )}
            {(receipt.ruleTags || []).length > 0 && (
              <TagGroup>{receipt.ruleTags.map((t) => <Tag key={t} text={t} />)}</TagGroup>
            )}
          </Stack>
        </Box>
      ) : (
        <Box xcss={card}>
          <Inline space="space.150" alignBlock="center">
            <Icon glyph="lock" label="" size="medium" color="color.icon.subtle" />
            <Stack space="space.025">
              <Text weight="semibold">No receipt yet</Text>
              <Subtle>When an independent person approves, VaultGate writes a tamper-proof receipt linked to every earlier one.</Subtle>
            </Stack>
          </Inline>
        </Box>
      )}
    </Stack>
  );

  /* ------------------------------ render ------------------------------ */

  const icon = STATUS_ICON[status.tone] || STATUS_ICON.neutral;

  return (
    <Stack space="space.200">
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}

      {/* 1. Status card (F28) */}
      <Box xcss={statusCard[status.tone] || statusCard.neutral}>
        <Stack space="space.150">
          <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
            <Inline space="space.150" alignBlock="center">
              <Icon glyph={icon.glyph} label="" size="large" color={icon.color} />
              <Stack space="space.050">
                <Heading as="h3" size="small">{status.title}</Heading>
                <Text>{status.text}</Text>
              </Stack>
            </Inline>
            <ButtonGroup>
              {showFindApprover && <Button appearance="primary" onClick={() => setTab('approvers')}>Find an approver</Button>}
              {!receipt && viewerDecision.allowed && !(myReview.opened && myReview.current) && (
                <Button appearance="primary" onClick={() => setTab('review')}>Review what you're approving</Button>
              )}
              <LoadingButton appearance="subtle" isLoading={refreshing} onClick={load}>Refresh</LoadingButton>
            </ButtonGroup>
          </Inline>
          <Inline space="space.075" alignBlock="center" shouldWrap>
            {!receipt && !viewerDecision.allowed && <ControlBadge code={viewerDecision.reason} />}
            {risk && <Lozenge appearance={RISK_LOOK[risk.level]}>{`Risk ${risk.level}`}</Lozenge>}
            {data.fastLane && !receipt && <Lozenge appearance="success">Fast lane</Lozenge>}
            {data.freeze && <Lozenge appearance="removed">{`Freeze: ${data.freeze.name}`}</Lozenge>}
            {data.breakGlass && <Lozenge appearance="moved">Override active</Lozenge>}
            {autopilot.on && lane && LANE_LOOK[lane.lane] && <Lozenge appearance={LANE_LOOK[lane.lane].appearance}>{LANE_LOOK[lane.lane].text}</Lozenge>}
            {data.watchOnly && <Lozenge appearance="default">Watch-only mode</Lozenge>}
            {receipt && <Subtle size="small">{`Receipt #${receipt.seq} · ${when(receipt.approvedAt)}`}</Subtle>}
          </Inline>
        </Stack>
      </Box>

      {/* 2. Alerts: only for things that really need attention. */}
      {data.bypass && (
        <SectionMessage appearance="error" title={`Bypass record #${data.bypass.seq}`}>
          <Inline space="space.050" alignBlock="center" shouldWrap>
            {data.bypass.by ? <User accountId={data.bypass.by} /> : <Text>Someone</Text>}
            <Text>{`moved this ticket to "${data.bypass.to || 'an approval status'}" on ${when(data.bypass.at)} without the VaultGate check. Ask a Jira admin to check the workflow.`}</Text>
          </Inline>
        </SectionMessage>
      )}
      {hasDrift && (
        <SectionMessage appearance="error" title="Changed after approval">
          <Stack space="space.100">
            {pageDrift.map((d) => (
              <Inline key={d.pageId} space="space.100" alignBlock="center" shouldWrap>
                <Text>
                  {d.type === 'unlinked'
                    ? `"${d.title}" was unlinked from the ticket after approval.`
                    : `"${d.title}" was approved at v${d.approvedVersion} and is now v${d.newVersion}.`}
                </Text>
                {d.type === 'page' && (
                  <LoadingButton appearance="subtle" isLoading={diffLoading === d.pageId} onClick={() => showDiff(d)}>Show what changed</LoadingButton>
                )}
              </Inline>
            ))}
            {ticketDrift && <Text>{ticketDrift.summary}.</Text>}
          </Stack>
        </SectionMessage>
      )}
      {receipt?.watchOnlyBlock && (
        <SectionMessage appearance="warning" title="Would have been blocked">
          <Text>{`Approved in watch-only mode. VaultGate would have blocked it: ${receipt.watchOnlyBlock.message}`}</Text>
        </SectionMessage>
      )}
      {receipt?.kind === 'BREAK_GLASS' && receipt.breakGlass && (
        <SectionMessage appearance="warning" title="Released with an emergency override">
          <Text>{`Reason: ${receipt.breakGlass.reason || '—'}${receipt.breakGlass.incidentKey ? ` · Incident ${receipt.breakGlass.incidentKey}` : ''}. Review ticket ${receipt.breakGlass.reviewKey} is due ${when(receipt.breakGlass.deadline)}.`}</Text>
        </SectionMessage>
      )}
      {data.breakGlass && (
        <SectionMessage appearance="warning" title="Emergency override is active">
          <Text>{`The person who triggered it may approve until ${when(data.breakGlass.expiresAt)}. Review ticket: ${data.breakGlass.reviewKey}.`}</Text>
        </SectionMessage>
      )}

      {/* 3. Tabs */}
      <Stack space="space.200">
        <TabBar tabs={tabs} active={tab} onSelect={setTab} />
        {tab === 'overview' && overview}
        {tab === 'review' && reviewTab}
        {tab === 'approvers' && approversTab}
        {tab === 'readiness' && readinessTab}
        {tab === 'evidence' && evidenceTab}
      </Stack>

      {/* F7 break-glass dialog */}
      <ModalTransition>
        {glassOpen && (
          <Modal onClose={() => setGlassOpen(false)}>
            <ModalHeader><ModalTitle appearance="danger">Emergency override</ModalTitle></ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Text>VaultGate will let you approve this release for the next 2 hours, mark it temporary, and create a review ticket that must be done before the deadline. Everything is recorded in the receipt chain.</Text>
                <Label labelFor="glass-reason">Why is this an emergency? (at least 20 characters)</Label>
                <TextArea id="glass-reason" value={glassReason} onChange={(e) => setGlassReason(e.target.value)} placeholder="UPI payments failing for all customers since 02:10; hotfix restores retry limit" />
                <Label labelFor="glass-incident">Incident ticket (optional, e.g. INC-42)</Label>
                <Textfield id="glass-incident" value={glassIncident} onChange={(e) => setGlassIncident(e.target.value)} />
                {glassError && <SectionMessage appearance="error"><Text>{glassError}</Text></SectionMessage>}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <ButtonGroup>
                <Button appearance="subtle" onClick={() => setGlassOpen(false)}>Cancel</Button>
                <LoadingButton appearance="danger" isLoading={glassBusy} onClick={breakGlass}>Break glass</LoadingButton>
              </ButtonGroup>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>

      {/* 4. Footer (F29) */}
      <RunsOnAtlassian />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
