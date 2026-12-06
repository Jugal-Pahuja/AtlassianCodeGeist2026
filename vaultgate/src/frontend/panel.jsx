/**
 * VaultGate issue panel (UI Kit).
 *
 *  F5  Visual chain map:  [Docs] → [Code] → [Ticket] → [Approver]
 *  F6  "Can I approve this?" with plain-English reasons and a fix-it button
 *  F4  Drift: what changed after approval, with a before/after diff
 *  F3  Receipt details and fingerprint check
 *  F2  Buddy-ring / rubber-stamp warnings
 *  Part C/D: F22 incident trace-back view, F23 approver promise checklist,
 *  F28 one-line "Can I approve this?" answer, F26 robot badges for AI agents,
 *  F19 approved vs deployed commit, F16 watch-only banner, F24 rule tags,
 *  F29 "Runs on Atlassian" footer.
 *
 * All data comes from the `getOverview` resolver in one call.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Inline, Stack, Text, Heading, Lozenge, SectionMessage, User, Button,
  LoadingButton, Spinner, DynamicTable, Code, Link, xcss, Tooltip,
  Modal, ModalTransition, ModalHeader, ModalTitle, ModalBody, ModalFooter, TextArea, Textfield, Label,
  ProgressBar, ButtonGroup, Checkbox, Tag, TagGroup,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/* ----------------------------- styles ----------------------------- */

const nodeBase = {
  padding: 'space.150',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  minWidth: '150px',
};
const nodeStyles = {
  ok: xcss({ ...nodeBase, backgroundColor: 'color.background.success', borderColor: 'color.border.success' }),
  bad: xcss({ ...nodeBase, backgroundColor: 'color.background.danger', borderColor: 'color.border.danger' }),
  warn: xcss({ ...nodeBase, backgroundColor: 'color.background.warning', borderColor: 'color.border.warning' }),
  neutral: xcss({ ...nodeBase, backgroundColor: 'color.background.neutral', borderColor: 'color.border' }),
};
const diffLine = {
  added: xcss({ backgroundColor: 'color.background.success', paddingInline: 'space.100' }),
  removed: xcss({ backgroundColor: 'color.background.danger', paddingInline: 'space.100' }),
  same: xcss({ paddingInline: 'space.100' }),
};

const STATE_LOOK = {
  CLEARED: { appearance: 'success', text: 'Cleared' },
  DRIFT: { appearance: 'removed', text: 'Changed after approval' },
  EXPIRED: { appearance: 'moved', text: 'Approval expired' },
  SHIPPED: { appearance: 'default', text: 'Shipped' },
  TEMPORARY: { appearance: 'moved', text: 'TEMPORARY — emergency override, needs review' },
  MISMATCH: { appearance: 'removed', text: 'Shipped code ≠ approved code' },
};

// F12 risk colours.
const RISK_LOOK = { LOW: 'success', MEDIUM: 'inprogress', HIGH: 'moved', CRITICAL: 'removed' };

// Titles for "why you can't approve", per gate reason.
const BLOCK_TITLE = {
  SOD: "You can't approve this release",
  PRECHECK: 'Not ready for approval yet',
  QUORUM: 'More sign-offs needed',
  FREEZE: 'Release freeze in force',
  PROMISE: 'Sign the approver promise first',
  AGENT: 'AI agents cannot approve releases',
};

/** F29: data never leaves Atlassian — shown at the bottom of every view. */
const RunsOnAtlassian = () => (
  <Inline space="space.100" alignBlock="center">
    <Lozenge appearance="new">Runs on Atlassian</Lozenge>
    <Text size="small">All VaultGate data stays inside your Atlassian cloud (Forge). No outside servers.</Text>
  </Inline>
);

/* ------------------------ F22 incident trace-back ------------------------ */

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
      { key: 'rel', content: <Stack space="space.025"><Text weight="bold">{t.issueKey}</Text><Text size="small">{t.summary}</Text></Stack> },
      { key: 'when', content: <Text size="small">{`#${t.receipt} · ${when(t.approvedAt)}`}</Text> },
      { key: 'who', content: <Inline space="space.050" shouldWrap>{(t.approvers || []).map((id) => <User key={id} accountId={id} />)}</Inline> },
      {
        key: 'flags',
        content: (
          <Stack space="space.025">
            {t.risk && <Lozenge appearance={RISK_LOOK[t.risk]}>{`Risk ${t.risk}`}</Lozenge>}
            {t.kind === 'BREAK_GLASS' && <Lozenge appearance="moved">Emergency override</Lozenge>}
            {(t.changedAfterApproval || []).length > 0 && <Lozenge appearance="removed">Changed after approval</Lozenge>}
            <Text size="small">{(t.why || []).join(' · ')}</Text>
          </Stack>
        ),
      },
    ],
  }));
  return (
    <Stack space="space.200">
      <SectionMessage appearance="information" title="Incident trace-back">
        <Text>Recent VaultGate-approved releases that touched the same system as this incident, best match first. Each one shows who approved it, the specs it was approved against and anything that changed afterwards.</Text>
      </SectionMessage>
      {err && <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage>}
      <DynamicTable
        head={{ cells: [{ key: 'rel', content: 'Release' }, { key: 'when', content: 'Receipt' }, { key: 'who', content: 'Approved by' }, { key: 'flags', content: 'Why it matches' }] }}
        rows={rows}
        emptyView={<Text>No recent approved release matches this incident.</Text>}
      />
      <Inline space="space.100" alignBlock="center">
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!rows.length} onClick={attach}>Attach to incident</LoadingButton>
        {data.attached && <Text size="small">{`Attached ${when(data.attached.at)}`}</Text>}
      </Inline>
      <RunsOnAtlassian />
    </Stack>
  );
};

const LOZENGE = { ok: 'success', bad: 'removed', warn: 'moved', neutral: 'default' };

/* --------------------------- small parts --------------------------- */

/** One box in the chain map. */
const ChainNode = ({ title, tone, label, children }) => (
  <Box xcss={nodeStyles[tone]}>
    <Stack space="space.075">
      <Text weight="bold">{title}</Text>
      {children}
      <Lozenge appearance={LOZENGE[tone]} isBold>{label}</Lozenge>
    </Stack>
  </Box>
);

const Arrow = () => <Text size="large">→</Text>;

const shortHash = (hash) => (hash ? `${hash.slice(0, 12)}…` : '—');
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

/* ------------------------------ panel ------------------------------ */

const Panel = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [diff, setDiff] = useState(null);
  const [diffLoading, setDiffLoading] = useState(null);
  const [asked, setAsked] = useState({});
  const [asking, setAsking] = useState(null);
  // F7 break-glass dialog
  const [glassOpen, setGlassOpen] = useState(false);
  const [glassReason, setGlassReason] = useState('');
  const [glassIncident, setGlassIncident] = useState('');
  const [glassBusy, setGlassBusy] = useState(false);
  const [glassError, setGlassError] = useState(null);
  // F23 approver promise
  const [promise, setPromise] = useState({});
  const [promiseBusy, setPromiseBusy] = useState(false);

  const load = () => {
    setError(null);
    invoke('getOverview')
      .then(setData)
      .catch((e) => setError(e.message || String(e)));
  };
  useEffect(load, []);

  const showDiff = async (d) => {
    setDiffLoading(d.pageId);
    try {
      setDiff(await invoke('getDiff', { issueKey: data.issueKey, pageId: d.pageId, fromVersion: d.approvedVersion, toVersion: d.newVersion }));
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

  const { evidence, viewerDecision, receipt, liveDrift, people, suggestions, state, risk, precheck } = data;
  const aiChanges = data.aiChanges || [];
  const pageDrift = (liveDrift || []).filter((d) => d.type === 'page' || d.type === 'unlinked');
  const ticketDrift = (liveDrift || []).find((d) => d.type === 'ticket');
  const viewerHits = viewerDecision.violations || [];
  const viewerTouchedPage = viewerHits.some((v) => v.refType === 'page');
  const viewerTouchedTicket = viewerHits.some((v) => v.refType === 'issue');
  const approved = Boolean(receipt) && state?.state !== 'SHIPPED';
  const okPages = (evidence.pages || []).filter((p) => p.ok);
  const agentIds = new Set((data.agents || []).map((a) => a.accountId));
  const canSignOff = viewerDecision.allowed || viewerDecision.reason === 'QUORUM';

  // Decide each node's colour. After approval we judge the approved record;
  // before approval we judge whether the person viewing could approve.
  const docsTone = pageDrift.length ? 'bad' : !approved && viewerTouchedPage ? 'bad' : okPages.length ? 'ok' : 'neutral';
  const ticketTone = ticketDrift ? 'bad' : !approved && viewerTouchedTicket ? 'bad' : 'ok';
  const receiptBroken = receipt && !receipt.check?.ok;
  const approverTone = receipt ? (receiptBroken ? 'bad' : state?.state === 'EXPIRED' ? 'warn' : 'ok') : viewerDecision.allowed ? 'ok' : 'bad';

  const peopleRows = (people || []).map((p) => ({
    key: p.accountId,
    cells: [
      { key: 'who', content: <Inline space="space.050" alignBlock="center"><User accountId={p.accountId} />{agentIds.has(p.accountId) && <Lozenge appearance="new">🤖 AI agent</Lozenge>}</Inline> },
      { key: 'what', content: <Stack space="space.025">{p.entries.slice(0, 4).map((e, i) => <Text key={i} size="small">{e.label.replace(/^are /, 'is ')}</Text>)}</Stack> },
      { key: 'hop', content: <Lozenge appearance={p.closestHop === 0 ? 'removed' : 'moved'}>{p.closestHop === 0 ? 'direct' : `${p.closestHop} step${p.closestHop > 1 ? 's' : ''} back`}</Lozenge> },
    ],
  }));

  return (
    <Stack space="space.200">
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}

      {/* F28: the one-line answer */}
      {!receipt && (
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3" size="small">Can I approve this?</Heading>
          <Lozenge appearance={canSignOff ? 'success' : 'removed'} isBold>{canSignOff ? 'YES' : 'NO'}</Lozenge>
          <Text size="small">{canSignOff ? (viewerDecision.reason === 'QUORUM' ? 'Your sign-off counts; more are needed.' : 'You are independent of this work.') : (BLOCK_TITLE[viewerDecision.reason] || 'See why below.')}</Text>
        </Inline>
      )}
      {data.watchOnly && (
        <SectionMessage appearance="information" title="Watch-only mode">
          <Text>VaultGate is only watching: it records what it WOULD block but does not stop approvals yet.</Text>
        </SectionMessage>
      )}
      {receipt?.watchOnlyBlock && (
        <SectionMessage appearance="warning" title="Would have been blocked">
          <Text>{`Approved in watch-only mode. VaultGate would have blocked it: ${receipt.watchOnlyBlock.message}`}</Text>
        </SectionMessage>
      )}

      {/* Status line */}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        {state?.state
          ? <Lozenge appearance={STATE_LOOK[state.state]?.appearance} isBold>{STATE_LOOK[state.state]?.text || state.state}</Lozenge>
          : <Lozenge appearance="inprogress" isBold>Not approved yet</Lozenge>}
        {risk && <Lozenge appearance={RISK_LOOK[risk.level]} isBold>{`Risk ${risk.level}`}</Lozenge>}
        {data.fastLane && !receipt && <Lozenge appearance="success" isBold>⚡ Fast Lane</Lozenge>}
        {data.freeze && <Lozenge appearance="removed" isBold>{`Freeze: ${data.freeze.name}`}</Lozenge>}
        {data.breakGlass && <Lozenge appearance="moved" isBold>Break-glass active</Lozenge>}
        {receipt && <Text size="small">Receipt #{receipt.seq} · {when(receipt.approvedAt)}</Text>}
        {receipt && (receipt.check?.ok
          ? <Lozenge appearance="success">Fingerprint verified</Lozenge>
          : <Lozenge appearance="removed" isBold>Receipt tampered</Lozenge>)}
        <Button appearance="subtle" spacing="compact" onClick={load}>Refresh</Button>
      </Inline>

      {/* F5 chain map */}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <ChainNode title="Spec docs" tone={docsTone} label={pageDrift.length ? 'Edited after approval' : okPages.length ? `${okPages.length} doc${okPages.length > 1 ? 's' : ''} checked` : 'No linked doc'}>
          {okPages.slice(0, 3).map((p) => <Text key={p.id} size="small">{p.title} (v{p.version})</Text>)}
        </ChainNode>
        <Arrow />
        {aiChanges.length ? (
          <ChainNode title="Code" tone="warn" label={`AI-written (${aiChanges.length})`}>
            {aiChanges.slice(-2).map((c, i) => (
              <Inline key={i} space="space.050" alignBlock="center"><User accountId={c.requestedBy} /><Text size="small">{`via ${c.tool}`}</Text></Inline>
            ))}
          </ChainNode>
        ) : agentIds.size ? (
          <ChainNode title="Code" tone="warn" label={`🤖 AI agent (${agentIds.size})`}>
            {(data.agents || []).slice(0, 2).map((a) => (
              <Stack key={a.accountId} space="space.025">
                <User accountId={a.accountId} />
                {a.ownerId ? <Inline space="space.050" alignBlock="center"><Text size="small">owner</Text><User accountId={a.ownerId} /></Inline> : <Text size="small">No registered owner</Text>}
              </Stack>
            ))}
          </ChainNode>
        ) : (
          <ChainNode title="Code" tone="neutral" label="Not connected">
            <Text size="small">{evidence.code?.reason}</Text>
          </ChainNode>
        )}
        <Arrow />
        <ChainNode title={`Ticket ${evidence.root.key}`} tone={ticketTone} label={ticketDrift ? 'Changed after approval' : `${(evidence.issues || []).length} ticket${(evidence.issues || []).length > 1 ? 's' : ''} checked`}>
          <Text size="small">{evidence.root.status}</Text>
        </ChainNode>
        <Arrow />
        <ChainNode
          title="Approver"
          tone={approverTone}
          label={receipt ? (receiptBroken ? 'Record altered!' : receipt.kind === 'BREAK_GLASS' ? 'Emergency override' : 'Independent') : viewerDecision.allowed ? 'You can approve' : "You can't approve"}
        >
          {receipt
            ? (receipt.signoffs || [receipt.approverId]).map((id) => <User key={id} accountId={id} />)
            : <User accountId={data.viewerId} />}
        </ChainNode>
      </Inline>

      {/* F4 drift */}
      {(pageDrift.length > 0 || ticketDrift) && (
        <SectionMessage appearance="error" title="Changed after approval — this release needs re-approval">
          <Stack space="space.100">
            {pageDrift.map((d) => (
              <Inline key={d.pageId} space="space.100" alignBlock="center" shouldWrap>
                <Text>
                  {d.type === 'unlinked'
                    ? `"${d.title}" was unlinked from the ticket after approval.`
                    : `"${d.title}" was approved at v${d.approvedVersion} and is now v${d.newVersion}.`}
                </Text>
                {d.type === 'page' && (
                  <LoadingButton spacing="compact" isLoading={diffLoading === d.pageId} onClick={() => showDiff(d)}>Show what changed</LoadingButton>
                )}
              </Inline>
            ))}
            {ticketDrift && <Text>{ticketDrift.summary}.</Text>}
          </Stack>
        </SectionMessage>
      )}

      {diff && (
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h4" size="xsmall">{`${diff.title}: v${diff.fromVersion} → v${diff.toVersion}`}</Heading>
            <Lozenge appearance="success">{`+${diff.added}`}</Lozenge>
            <Lozenge appearance="removed">{`−${diff.removed}`}</Lozenge>
            <Button appearance="subtle" spacing="compact" onClick={() => setDiff(null)}>Hide</Button>
          </Inline>
          {(diff.lines || []).length === 0 && <Text>No text changes (formatting only).</Text>}
          {(diff.lines || []).map((l, i) => (
            <Box key={i} xcss={diffLine[l.kind]}>
              <Text size="small">{`${l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '− ' : '  '}${l.text}`}</Text>
            </Box>
          ))}
        </Stack>
      )}

      {/* F6 explain + fix-it (only meaningful before approval) */}
      {!receipt && (viewerDecision.allowed ? (
        <SectionMessage appearance="success" title="You can approve this release">
          <Text>You didn't create, edit or own anything in this ticket's chain (checked {data.config.depth} step{data.config.depth > 1 ? 's' : ''} back).</Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance={viewerDecision.reason === 'QUORUM' ? 'information' : 'error'} title={BLOCK_TITLE[viewerDecision.reason] || "You can't approve this release"}>
          <Stack space="space.100">
            {viewerDecision.reason === 'SOD'
              ? viewerHits.slice(0, 6).map((v, i) => (
                <Text key={i}>{`• ${v.detail}${v.hop > 0 ? ` (${v.hopName})` : ''}`}</Text>
              ))
              : <Text>{viewerDecision.message}</Text>}
            <Text weight="semibold">{viewerDecision.reason === 'PRECHECK' ? 'Fix the items above, then ask an independent approver:' : 'Independent approvers (best first):'}</Text>
            {(suggestions || []).length === 0 && <Text>No independent approver found among people assignable in this project.</Text>}
            {(suggestions || []).map((s) => (
              <Inline key={s.accountId} space="space.100" alignBlock="center" shouldWrap>
                <User accountId={s.accountId} />
                {s.why && <Text size="small">{s.why}</Text>}
                {asked[s.accountId]
                  ? <Lozenge appearance="success">Asked</Lozenge>
                  : <LoadingButton spacing="compact" appearance="primary" isLoading={asking === s.accountId} onClick={() => ask(s.accountId)}>Ask to approve</LoadingButton>}
              </Inline>
            ))}
          </Stack>
        </SectionMessage>
      ))}

      {/* F23 approver promise */}
      {!receipt && data.promise?.needed && canSignOff && !data.promise.signedByViewer && (
        <SectionMessage appearance="warning" title="Approver promise (high-risk release)">
          <Stack space="space.100">
            <Text>Tick all three before you approve. Your promise is saved in the tamper-proof receipt.</Text>
            {(data.promise.items || []).map((item) => (
              <Checkbox key={item.id} label={item.text} isChecked={Boolean(promise[item.id])} onChange={(e) => setPromise({ ...promise, [item.id]: e.target.checked })} />
            ))}
            <LoadingButton appearance="primary" spacing="compact" isLoading={promiseBusy}
              isDisabled={!(data.promise.items || []).every((i) => promise[i.id])} onClick={signPromise}>Sign promise</LoadingButton>
          </Stack>
        </SectionMessage>
      )}
      {!receipt && data.promise?.signedByViewer && <Lozenge appearance="success">You signed the approver promise</Lozenge>}

      {/* F19 approved vs deployed code */}
      {(data.approvedCommit || (data.deploys || []).length > 0) && (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">Approved = Shipped</Heading>
          {data.approvedCommit && <Inline space="space.100"><Text size="small">Approved commit</Text><Code>{String(data.approvedCommit).slice(0, 12)}</Code></Inline>}
          {(data.deploys || []).map((d, i) => (
            <Inline key={i} space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={d.verdict === 'MATCH' ? 'success' : d.verdict === 'UNVERIFIED' ? 'moved' : 'removed'}>{d.verdict}</Lozenge>
              <Text size="small">{`Deployed ${String(d.sha || '').slice(0, 12)} to ${d.environment || 'production'} · ${when(d.at)}`}</Text>
            </Inline>
          ))}
        </Stack>
      )}

      {/* Part B: release readiness — F12 risk, F10 pre-check, sign-off quorum, F14 contractors */}
      {risk && precheck && state?.state !== 'SHIPPED' && (
        <Stack space="space.100">
          <Heading as="h4" size="xsmall">Release readiness</Heading>
          <Text size="small">{`Risk ${risk.level}: ${risk.reasons.join(' · ')}`}</Text>
          {!receipt && (
            <Stack space="space.050">
              <Text size="small">{`Independent sign-offs: ${(data.signoffs || []).length} of ${risk.needed}`}</Text>
              <ProgressBar value={Math.min(1, (data.signoffs || []).length / risk.needed)} appearance={(data.signoffs || []).length >= risk.needed ? 'success' : 'default'} />
              {(data.signoffs || []).length > 0 && (
                <Inline space="space.100" shouldWrap>{data.signoffs.map((x) => <User key={x.accountId} accountId={x.accountId} />)}</Inline>
              )}
            </Stack>
          )}
          {precheck.checks.map((c) => (
            <Inline key={c.id} space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={c.ok ? 'success' : c.required ? 'removed' : 'moved'}>{c.ok ? 'OK' : c.required ? 'Missing' : 'Suggested'}</Lozenge>
              <Text size="small">{c.ok ? c.title : `${c.title} — ${c.fix}`}</Text>
            </Inline>
          ))}
          {(data.contractors || []).length > 0 && (
            <SectionMessage appearance="warning" title="Contractor work">
              <Text>{data.needsSeniorLead ? 'A contractor worked on sensitive banking code, so a senior full-time lead must be one of the approvers.' : 'A contractor worked on this release. Contractors cannot approve it.'}</Text>
            </SectionMessage>
          )}
          {data.fastLanePinged && <Text size="small">{'⚡ Fast Lane approver was pinged automatically.'}</Text>}
        </Stack>
      )}

      {/* F7 break-glass */}
      {receipt?.kind === 'BREAK_GLASS' && receipt.breakGlass && (
        <SectionMessage appearance="warning" title="Released with an emergency override">
          <Text>{`Reason: ${receipt.breakGlass.reason || '—'}${receipt.breakGlass.incidentKey ? ` · Incident ${receipt.breakGlass.incidentKey}` : ''}. Review ticket ${receipt.breakGlass.reviewKey} is due ${when(receipt.breakGlass.deadline)}.`}</Text>
        </SectionMessage>
      )}
      {data.breakGlass && (
        <SectionMessage appearance="warning" title="Break-glass is active">
          <Text>{`The person who triggered it may approve until ${when(data.breakGlass.expiresAt)}. Review ticket: ${data.breakGlass.reviewKey}.`}</Text>
        </SectionMessage>
      )}
      {!receipt && !data.breakGlass && !viewerDecision.allowed && data.breakGlassAvailable?.ok && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button appearance="danger" spacing="compact" onClick={() => setGlassOpen(true)}>Emergency override (break-glass)</Button>
          <Text size="small">Only for real outages. Creates a review ticket and is recorded forever.</Text>
        </Inline>
      )}
      <ModalTransition>
        {glassOpen && (
          <Modal onClose={() => setGlassOpen(false)}>
            <ModalHeader><ModalTitle appearance="danger">Emergency override</ModalTitle></ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Text>VaultGate will let YOU approve this release for the next 2 hours, mark it TEMPORARY, and create a review ticket that must be done before the deadline. Everything is recorded in the receipt chain.</Text>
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
      {(viewerDecision.warnings || []).filter((w) => w.rule === 'EV-1').map((w, i) => (
        <SectionMessage key={`ev${i}`} appearance="information" title={w.title}>
          <Text>{w.detail}</Text>
        </SectionMessage>
      ))}

      {/* Who touched what */}
      <Heading as="h4" size="xsmall">Who was involved</Heading>
      <DynamicTable
        head={{ cells: [{ key: 'who', content: 'Person' }, { key: 'what', content: 'What they did' }, { key: 'hop', content: 'Link' }] }}
        rows={peopleRows}
        emptyView={<Text>No people found in the chain.</Text>}
      />

      {/* Receipt */}
      {receipt && (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">Receipt #{receipt.seq}</Heading>
          <Inline space="space.100" shouldWrap>
            <Text size="small">Fingerprint</Text>
            <Tooltip content={receipt.hash}><Code>{shortHash(receipt.hash)}</Code></Tooltip>
            <Text size="small">Chained to</Text>
            <Code>{receipt.seq === 1 ? 'genesis' : shortHash(receipt.prevHash)}</Code>
          </Inline>
          {!receipt.check?.ok && (
            <SectionMessage appearance="error" title="This receipt does not match its fingerprint">
              <Text>{receipt.check?.selfOk ? 'Its link to the previous receipt is broken.' : 'Its contents were changed after it was written.'} Ask a Jira admin to check the chain.</Text>
            </SectionMessage>
          )}
          {(receipt.pages || []).filter((p) => p.ok).map((p) => (
            <Text key={p.id} size="small">{`Locked: "${p.title}" v${p.version}`}</Text>
          ))}
          {(receipt.ruleTags || []).length > 0 && (
            <TagGroup>{receipt.ruleTags.map((t) => <Tag key={t} text={t} />)}</TagGroup>
          )}
        </Stack>
      )}
      <RunsOnAtlassian />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
