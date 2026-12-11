/**
 * VaultGate admin page (UI Kit) — Jira settings → Apps → VaultGate.
 *
 *  Tab 1 "Receipt chain": verify the whole chain (F3), list receipts,
 *        demo-only tamper / restore buttons.
 *  Tab 2 "Patterns":      buddy rings and rubber stamps (F2).
 *  Tab 3 "Audit Room":    F9 scorecard, Confluence page, audit pack;
 *                         F7 break-glass log; F13 freeze queue; F15 Teamwork Graph status.
 *  Part C/D tabs: Replay scan (F16), Rules & radar (F18), Access cleanup (F21),
 *  Auditor sample (F24), Risk board (F27). Settings changes need a second
 *  admin (F17). "Runs on Atlassian" badge (F29).
 *  Tab "Settings":      Part A thresholds + Part B rules (people lists,
 *                         risk areas, freeze calendar, protected code paths).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Stack, Inline, Text, Heading, Lozenge, SectionMessage, User, Button, LoadingButton,
  Spinner, DynamicTable, Code, Tabs, TabList, Tab, TabPanel, Toggle, Textfield, Label, Tooltip,
  UserPicker, TextArea, CodeBlock, Link, HelperMessage, Box, xcss, Select, Tag, TagGroup, Strong,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

// Settings edited as JSON text (lists of objects).
const JSON_FIELDS = ['riskAreas', 'freezeWindows', 'freezeMonthDays', 'protectedPaths', 'agentOwners', 'standardChanges', 'codeIdentities'];
// Settings edited as a list of people.
const PEOPLE_FIELDS = [
  ['contractors', 'Contractors / vendors (can never approve)'],
  ['seniorLeads', 'Senior full-time leads (must co-sign contractor work on sensitive code)'],
  ['securityApprovers', 'Security approvers (one needed for CRITICAL releases)'],
  ['complianceApprovers', 'Compliance approvers (one needed for CRITICAL releases)'],
  ['cabMembers', 'Change Advisory Board (CAB) members (one must sign every NORMAL change when Change Autopilot is on)'],
];

// Status lozenges for the Auditor Autopilot and the Change Autopilot lanes.
const ANSWER_LOOK = { OK: 'success', EXCEPTION: 'removed', GAP: 'moved', INVALID: 'default' };
const LANE_LOOK = { STANDARD: 'success', NORMAL: 'inprogress', EMERGENCY: 'removed' };
// Example attestation a CI pipeline sends (shown on the Code evidence tab).
const SAMPLE_ATTESTATION = JSON.stringify({
  provider: 'github',
  repository: 'bank/payments-service',
  issueKeys: ['PAY-12'],
  sentAt: '<now, ISO 8601>',
  pullRequest: {
    id: '481', title: 'Lower UPI retry limit', url: 'https://github.example/bank/payments-service/pull/481', state: 'MERGED',
    author: { login: 'priya-dev', email: 'priya@bank.example' },
    approvers: [{ login: 'rahul-k' }],
    mergeSha: '9f2c1e7a4b',
  },
  commits: [{ sha: '3a1b9c0d2e', author: { login: 'priya-dev' } }],
  files: ['src/payments/upi/retry.ts'],
}, null, 2);
const SIGN_SNIPPET = [
  'export VAULTGATE_SECRET=...        # from step 1',
  'export JIRA_SITE=https://your-site.atlassian.net',
  'export JIRA_USER=ci-bot@bank.example JIRA_TOKEN=...   # CI service account',
  'node tools/send-attestation.mjs attestation.json',
].join('\n');
const SAMPLE_CSV = 'id,keyword,period,tag,project\nPBC-01,payment,2026-Q4,,PAY\nPBC-02,loan calculator,2026-Q3,PCI-DSS 6.4.2,\nPBC-03,,2026-Q4,,OPS';

const cardStyle = xcss({ padding: 'space.150', borderRadius: 'radius.medium', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' });

/** Turn saved config into editable form values. */
const toForm = (config) => ({
  ...config,
  ignoredFields: (config.ignoredFields || []).join(', '),
  rulePageIds: (config.rulePageIds || []).join(', '),
  ...Object.fromEntries(JSON_FIELDS.map((k) => [k, JSON.stringify(config[k] || [], null, 2)])),
  bhStart: config.businessHours?.start,
  bhEnd: config.businessHours?.end,
  ...Object.fromEntries(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((l) => [`q${l}`, config.quorum?.[l]])),
  ...Object.fromEntries(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((l) => [`rq${l}`, config.reviewQuickSeconds?.[l]])),
});

const HEAT = { GREEN: 'success', YELLOW: 'inprogress', ORANGE: 'moved', RED: 'removed' };

/** F27 heat-map table for teams or systems. */
const HeatTable = ({ rows, label }) => (
  <DynamicTable
    head={{ cells: [{ key: 'n', content: label }, { key: 'r', content: 'Releases' }, { key: 'b', content: 'Blocked' }, { key: 'o', content: 'Overrides' }, { key: 'd', content: 'Changed after approval' }, { key: 'm', content: 'Shipped ≠ approved' }, { key: 'h', content: 'Heat' }] }}
    rows={(rows || []).map((r) => ({
      key: r.name,
      cells: [
        { key: 'n', content: <Text weight="bold">{r.name}</Text> },
        { key: 'r', content: <Text>{String(r.releases)}</Text> },
        { key: 'b', content: <Text>{String(r.blocks)}</Text> },
        { key: 'o', content: <Text>{String(r.overrides)}</Text> },
        { key: 'd', content: <Text>{String(r.drift)}</Text> },
        { key: 'm', content: <Text>{String(r.mismatches)}</Text> },
        { key: 'h', content: <Lozenge appearance={HEAT[r.heat]} isBold>{r.heat}</Lozenge> },
      ],
    }))}
    emptyView={<Text>Nothing yet.</Text>}
  />
);

const Admin = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busySeq, setBusySeq] = useState(null);
  // F9 audit room
  const [period, setPeriod] = useState('');
  const [audit, setAudit] = useState(null);
  const [auditBusy, setAuditBusy] = useState(null);
  const [published, setPublished] = useState(null);
  const [showPack, setShowPack] = useState(false);
  // Part C/D
  const [busy, setBusy] = useState(null);
  const [replay, setReplay] = useState(null);
  const [replayProject, setReplayProject] = useState('');
  const [accessProject, setAccessProject] = useState('');
  const [access, setAccess] = useState(null);
  const [removed, setRemoved] = useState({});
  const [sampleForm, setSampleForm] = useState({ size: '25', seed: '', tag: '', period: '' });
  const [sample, setSample] = useState(null);
  const [samplePublished, setSamplePublished] = useState(null);
  const [board, setBoard] = useState(null);
  const [savedMsg, setSavedMsg] = useState('');
  // Bumped on every settings load, so uncontrolled inputs (people pickers)
  // are rebuilt with the fresh values instead of showing stale ones.
  const [loadSeq, setLoadSeq] = useState(0);
  // Change Autopilot
  const [cabProject, setCabProject] = useState('');
  const [cabScan, setCabScan] = useState(null);
  const [cabPage, setCabPage] = useState(null);
  // Auditor Autopilot
  const [auditCsv, setAuditCsv] = useState('');
  const [auditName, setAuditName] = useState('');
  const [auditAnswer, setAuditAnswer] = useState(null);
  const [auditResponse, setAuditResponse] = useState(null);
  // Code evidence
  const [codeInfo, setCodeInfo] = useState(null);
  const [newSecret, setNewSecret] = useState(null);

  // True while a reload is in flight, so "Verify again" can show a spinner.
  const [reloading, setReloading] = useState(false);

  const load = () => {
    setError(null);
    setReloading(true);
    invoke('getAdmin')
      .then((d) => {
        setData(d);
        setForm(toForm(d.config));
        setLoadSeq((n) => n + 1);
        setReplay(d.replay);
        setCabScan(d.autopilot?.cabScan || null);
        invoke('codeIntakeInfo').then(setCodeInfo).catch((e) => setCodeInfo({ error: e.message || String(e) }));
      })
      .catch((e) => setError(e.message || String(e)))
      .finally(() => setReloading(false));
  };
  // Wrapped so the effect returns nothing (React expects nothing or a cleanup function).
  useEffect(() => { load(); }, []);

  const save = async () => {
    setSaving(true);
    setSaved(false);
    try {
      // JSON lists: refuse to save if one is not valid JSON (so nothing is silently dropped).
      const parsed = {};
      for (const key of JSON_FIELDS) {
        try {
          parsed[key] = JSON.parse(form[key] || '[]');
        } catch (e) {
          throw new Error(`"${key}" is not valid JSON: ${e.message}`);
        }
      }
      const res = await invoke('saveSettings', {
        ...form,
        ...parsed,
        ignoredFields: String(form.ignoredFields || '').split(',').map((s) => s.trim()).filter(Boolean),
        rulePageIds: String(form.rulePageIds || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
        businessHours: { start: form.bhStart, end: form.bhEnd },
        quorum: { LOW: form.qLOW, MEDIUM: form.qMEDIUM, HIGH: form.qHIGH, CRITICAL: form.qCRITICAL },
        reviewQuickSeconds: { LOW: form.rqLOW, MEDIUM: form.rqMEDIUM, HIGH: form.rqHIGH, CRITICAL: form.rqCRITICAL },
      });
      setSavedMsg(res?.nothingChanged ? 'Nothing changed' : res?.applied ? 'Saved' : 'Proposed — a second Jira admin must approve');
      setSaved(true);
      load();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  const demo = async (action, seq) => {
    setBusySeq(seq);
    try {
      await invoke(action, { seq });
      load();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusySeq(null);
    }
  };

  const loadAudit = async () => {
    setAuditBusy('load');
    try {
      setAudit(await invoke('getAudit', { period }));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setAuditBusy(null);
    }
  };

  const publish = async () => {
    setAuditBusy('publish');
    try {
      setPublished(await invoke('publishAudit', { period }));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setAuditBusy(null);
    }
  };

  /** Generic call helper for the Part C/D buttons. */
  const run = async (tag, fn) => {
    setBusy(tag);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e.message || String(e));
      return null;
    } finally {
      setBusy(null);
    }
  };

  // F16: start, then keep stepping until done (small steps keep each call short).
  const runReplay = () => run('replay', async () => {
    let r = await invoke('replayStart', { projectKey: replayProject });
    setReplay(r);
    for (let i = 0; i < 40 && r && !r.done; i += 1) {
      r = await invoke('replayStep');
      setReplay(r);
    }
  });

  // Change Autopilot: build the CAB agenda in small steps.
  const runCab = () => run('cab', async () => {
    setCabPage(null);
    let r = await invoke('cabStart', { projectKey: cabProject });
    setCabScan(r);
    for (let i = 0; i < 20 && r && !r.done; i += 1) {
      r = await invoke('cabStep');
      setCabScan(r);
    }
  });

  if (error && !data) {
    return <SectionMessage appearance="error" title="VaultGate admin could not load"><Text>{error}</Text></SectionMessage>;
  }
  if (!data || !form) return <Spinner label="Loading VaultGate" />;

  const v = data.verification;
  const receiptRows = (data.receipts || []).map((r) => ({
    key: String(r.seq),
    cells: [
      { key: 'seq', content: <Text>#{r.seq}</Text> },
      { key: 'issue', content: <Text>{`${r.issueKey} — ${r.summary || ''}`}</Text> },
      { key: 'approver', content: <User accountId={r.approverId} /> },
      { key: 'when', content: <Text size="small">{when(r.approvedAt)}</Text> },
      { key: 'hash', content: <Tooltip content={r.hash}><Code>{`${r.hash.slice(0, 10)}…`}</Code></Tooltip> },
      { key: 'flags', content: r.kind === 'CONFIG_CHANGE' ? <Lozenge appearance="new">Settings change</Lozenge> : (r.warnings || []).length ? <Lozenge appearance="moved">{r.warnings[0]}</Lozenge> : <Text>—</Text> },
      ...(data.config.demoMode ? [{
        key: 'demo',
        content: r.tamperedForDemo
          ? <LoadingButton spacing="compact" isLoading={busySeq === r.seq} onClick={() => demo('demoRestore', r.seq)}>Restore</LoadingButton>
          : <LoadingButton spacing="compact" appearance="warning" isLoading={busySeq === r.seq} onClick={() => demo('demoTamper', r.seq)}>Tamper</LoadingButton>,
      }] : []),
    ],
  }));

  const head = {
    cells: [
      { key: 'seq', content: '#' },
      { key: 'issue', content: 'Release' },
      { key: 'approver', content: 'Approver' },
      { key: 'when', content: 'Approved' },
      { key: 'hash', content: 'Fingerprint' },
      { key: 'flags', content: 'Flags' },
      ...(data.config.demoMode ? [{ key: 'demo', content: 'Demo' }] : []),
    ],
  };

  const num = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const flip = (key) => () => setForm({ ...form, [key]: !form[key] });
  const field = (key, label, type) => (
    <Stack space="space.050">
      <Label labelFor={key}>{label}</Label>
      <Textfield id={key} type={type} value={String(form[key] ?? '')} onChange={num(key)} />
    </Stack>
  );

  const glassRows = (data.breakGlass || []).map((g, i) => ({
    key: `${g.issueKey}-${i}`,
    cells: [
      { key: 'r', content: <Text>{g.issueKey}</Text> },
      { key: 'who', content: <User accountId={g.accountId} /> },
      { key: 'why', content: <Text size="small">{g.reason || g.incidentKey || '—'}</Text> },
      { key: 'rev', content: <Text>{g.reviewKey}</Text> },
      {
        key: 'st',
        content: g.reviewedAt
          ? <Lozenge appearance="success">Reviewed</Lozenge>
          : g.escalated ? <Lozenge appearance="removed">Overdue</Lozenge> : <Lozenge appearance="moved">{`Due ${when(g.deadline)}`}</Lozenge>,
      },
    ],
  }));

  return (
    <Stack space="space.200">
      <Heading as="h2" size="large">VaultGate</Heading>
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance="new">Runs on Atlassian</Lozenge>
        <Text size="small">Built on Forge: receipts, settings and logs stay in your Atlassian cloud. No outside servers, no outside AI.</Text>
        {data.config.watchOnly && <Lozenge appearance="moved" isBold>Watch-only mode</Lozenge>}
      </Inline>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}

      {/* F17: pending settings change */}
      {data.proposal && (
        <SectionMessage appearance="warning" title={`Settings change waiting for a second admin: ${data.proposal.label}`}>
          <Stack space="space.100">
            <Inline space="space.050" alignBlock="center"><Text>Proposed by</Text><User accountId={data.proposal.proposedBy} /><Text>{when(data.proposal.at)}</Text></Inline>
            {(data.proposal.text || []).map((t, i) => <Text key={i} size="small">{`• ${t}`}</Text>)}
            <Inline space="space.100">
              <LoadingButton appearance="primary" isLoading={busy === 'approve'} isDisabled={data.proposal.proposedBy === data.viewerId}
                onClick={() => run('approve', async () => { await invoke('approveSettings', { id: data.proposal.id }); load(); })}>Approve change</LoadingButton>
              <LoadingButton isLoading={busy === 'reject'} onClick={() => run('reject', async () => { await invoke('rejectSettings', { id: data.proposal.id }); load(); })}>Reject</LoadingButton>
            </Inline>
            {data.proposal.proposedBy === data.viewerId && <HelperMessage>You proposed this change, so a different Jira admin must approve it.</HelperMessage>}
            {/* Who can approve: every admin VaultGate has seen, except the proposer. */}
            {(() => {
              const eligible = (data.knownAdmins || []).filter((id) => id !== data.proposal.proposedBy);
              return (
                <Stack space="space.050">
                  <Text size="small">Can approve this change:</Text>
                  {eligible.length
                    ? <Inline space="space.100" shouldWrap>{eligible.map((id) => <User key={id} accountId={id} />)}</Inline>
                    : <Text size="small">No other admin has opened VaultGate yet.</Text>}
                  <Text size="small">{"Any other Jira admin can approve too. This list shows admins who have opened VaultGate's admin page; the proposer can never approve their own change."}</Text>
                </Stack>
              );
            })()}
          </Stack>
        </SectionMessage>
      )}

      <Tabs id="vaultgate-admin">
        <TabList>
          <Tab>Receipt chain</Tab>
          <Tab>Patterns</Tab>
          <Tab>Audit Room</Tab>
          <Tab>Change Autopilot</Tab>
          <Tab>Auditor Autopilot</Tab>
          <Tab>Code evidence</Tab>
          <Tab>Replay scan</Tab>
          <Tab>Rules & radar</Tab>
          <Tab>Access cleanup</Tab>
          <Tab>Auditor sample</Tab>
          <Tab>Risk board</Tab>
          <Tab>Settings</Tab>
        </TabList>

        <TabPanel>
          <Stack space="space.200">
            {v.ok ? (
              <SectionMessage appearance="success" title={`Chain intact — ${v.count || 0} receipt${v.count === 1 ? '' : 's'} verified`}>
                <Text>Every receipt matches its fingerprint and points to the real receipt before it. Checked {when(v.verifiedAt)}.</Text>
              </SectionMessage>
            ) : (
              <SectionMessage appearance="error" title={`Tampering detected at receipt #${v.brokenAt}`}>
                <Text>{v.reason}</Text>
              </SectionMessage>
            )}
            <Inline space="space.100"><LoadingButton isLoading={reloading} onClick={load}>Verify again</LoadingButton></Inline>
            <DynamicTable head={head} rows={receiptRows} rowsPerPage={20} emptyView={<Text>No approvals yet. Add the VaultGate validator to an approval transition to start.</Text>} />
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">How approvals were reviewed</Heading>
            <Text>Observations from the Review room: facts for a human to judge, never penalties.</Text>
            {(data.reviewObservations || []).length ? (
              <DynamicTable
                head={{ cells: [{ key: 'r', content: 'Release' }, { key: 'w', content: 'Approver' }, { key: 'o', content: 'Observation' }, { key: 'a', content: 'When' }] }}
                rows={data.reviewObservations.map((o, i) => ({
                  key: `${o.seq}-${i}`,
                  cells: [
                    { key: 'r', content: <Text>{`#${o.seq} ${o.issueKey}${o.risk ? ` · ${o.risk}` : ''}`}</Text> },
                    { key: 'w', content: <User accountId={o.accountId} /> },
                    { key: 'o', content: <Text size="small">{o.text}</Text> },
                    { key: 'a', content: <Text size="small">{when(o.at)}</Text> },
                  ],
                }))}
              />
            ) : <Text>No observations. Every approval so far was reviewed in the Review room.</Text>}

            <Heading as="h3" size="small">Buddy approvals</Heading>
            {(data.rings || []).length === 0
              ? <Text>No pairs of people are approving each other's work repeatedly.</Text>
              : (data.rings || []).map((ring, i) => (
                <SectionMessage key={i} appearance="warning" title="Possible buddy ring">
                  <Stack space="space.100">
                    <Inline space="space.100" alignBlock="center"><User accountId={ring.a} /><Text>{`approved`}</Text><User accountId={ring.b} /><Text>{`${ring.aApprovedB} times, and the other way ${ring.bApprovedA} times.`}</Text></Inline>
                    <Text size="small">{`Releases: ${ring.issues.join(', ')}`}</Text>
                  </Stack>
                </SectionMessage>
              ))}
            <Heading as="h3" size="small">Rubber stamps</Heading>
            {(data.rubberStamps || []).length === 0
              ? <Text>No suspiciously fast approvals.</Text>
              : (
                <DynamicTable
                  head={{ cells: [{ key: 'r', content: 'Release' }, { key: 'a', content: 'Approver' }, { key: 's', content: 'Approved after' }] }}
                  rows={(data.rubberStamps || []).map((r) => ({
                    key: String(r.seq),
                    cells: [
                      { key: 'r', content: <Text>{`${r.issueKey} (receipt #${r.seq})`}</Text> },
                      { key: 'a', content: <User accountId={r.approverId} /> },
                      { key: 's', content: <Lozenge appearance="moved">{`${r.seconds}s`}</Lozenge> },
                    ],
                  }))}
                />
              )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Audit scorecard</Heading>
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="period">Quarter (e.g. 2026-Q4, empty = all time)</Label>
                <Textfield id="period" value={period} onChange={(e) => setPeriod(e.target.value)} />
              </Stack>
              <LoadingButton isLoading={auditBusy === 'load'} onClick={loadAudit}>Show scorecard</LoadingButton>
              <LoadingButton appearance="primary" isLoading={auditBusy === 'publish'} onClick={publish}>Publish Audit Room to Confluence</LoadingButton>
            </Inline>
            {!data.config.auditSpaceKey && <HelperMessage>Set the Audit Room Confluence space key in Settings to publish.</HelperMessage>}
            {published && (
              <SectionMessage appearance="success" title="Audit Room published">
                <Stack space="space.050">
                  {published.url ? <Link href={published.url} openNewTab>Open the Audit Room page</Link> : <Text>{`Page ${published.pageId}`}</Text>}
                  <Text>{published.attached ? 'The audit pack is attached to the page for download.' : 'The page was published, but attaching the audit pack failed — copy it below instead.'}</Text>
                </Stack>
              </SectionMessage>
            )}
            {!published && data.auditPage?.url && <Link href={data.auditPage.url} openNewTab>{`Last published Audit Room (${when(data.auditPage.publishedAt)})`}</Link>}
            {audit && (
              <Stack space="space.150">
                <SectionMessage appearance={audit.scorecard.green ? 'success' : 'error'} title={`${audit.scorecard.period}: ${audit.scorecard.green ? 'all controls green' : 'needs attention'}`}>
                  <Text>{audit.scorecard.headline}</Text>
                </SectionMessage>
                <Inline space="space.150" shouldWrap>
                  {audit.scorecard.lines.map((l) => (
                    <Box key={l.label} xcss={cardStyle}>
                      <Stack space="space.050">
                        <Text size="small">{l.label}</Text>
                        <Text weight="bold">{l.value}</Text>
                        <Lozenge appearance={l.ok ? 'success' : 'removed'}>{l.ok ? 'OK' : 'Check'}</Lozenge>
                      </Stack>
                    </Box>
                  ))}
                </Inline>
                <Text size="small">{`By risk: ${Object.entries(audit.scorecard.byRisk).map(([k, n]) => `${k} ${n}`).join(' · ')}`}</Text>
                <Inline space="space.100">
                  <Button onClick={() => setShowPack(!showPack)}>{showPack ? 'Hide audit pack' : 'Show audit pack (JSON)'}</Button>
                </Inline>
                {showPack && (
                  <Stack space="space.050">
                    <Text size="small">Save this as vaultgate-audit-pack.json. Auditors verify it offline with tools/verify-audit-pack.mjs — no Atlassian access needed.</Text>
                    <CodeBlock language="json" text={audit.pack} />
                  </Stack>
                )}
              </Stack>
            )}

            <Heading as="h3" size="small">Emergency overrides (break-glass)</Heading>
            <DynamicTable
              head={{ cells: [{ key: 'r', content: 'Release' }, { key: 'who', content: 'By' }, { key: 'why', content: 'Reason' }, { key: 'rev', content: 'Review ticket' }, { key: 'st', content: 'Review' }] }}
              rows={glassRows}
              emptyView={<Text>No emergency overrides.</Text>}
            />

            <Heading as="h3" size="small">Freeze queue</Heading>
            {Object.keys(data.freezeQueue || {}).length === 0
              ? <Text>Nobody is waiting for a freeze to end.</Text>
              : Object.entries(data.freezeQueue).map(([key, q]) => <Text key={key}>{`${key}: ${q.people.length} approver(s) waiting since ${when(q.since)} (${q.freeze})`}</Text>)}

            <Heading as="h3" size="small">Teamwork Graph (status everywhere)</Heading>
            {data.twg?.connected
              ? <Text>{`Connected. Release statuses are published to Teamwork Graph${data.twg.lastPublish ? ` — last: ${data.twg.lastPublish.issueKey} at ${when(data.twg.lastPublish.at)}` : ''}.`}</Text>
              : <Text>Not connected yet. In Atlassian Administration → Apps → Connected apps → VaultGate → Connections, click Connect on "VaultGate Release Status".</Text>}
          </Stack>
        </TabPanel>

        {/* ------------------------- Change Autopilot ------------------------- */}
        <TabPanel>
          <Stack space="space.200">
            <Text>Sorts every release into a lane with fixed rules. Verified <Strong>standard</Strong> changes skip the weekly CAB meeting; <Strong>normal</Strong> changes need a CAB member's sign-off. Every release still needs an independent human approver.</Text>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={data.config.changeAutopilot ? 'success' : 'default'} isBold>{data.config.changeAutopilot ? 'On' : 'Off'}</Lozenge>
              <Text>{`${(data.config.cabMembers || []).length} CAB member(s) · ${(data.config.standardChanges || []).length} standard-change template(s)`}</Text>
            </Inline>
            {data.config.changeAutopilot && !(data.config.cabMembers || []).length && (
              <SectionMessage appearance="error" title="No CAB members configured">
                <Text>Fail-closed: NORMAL changes cannot be approved until at least one CAB member is added in Settings → People.</Text>
              </SectionMessage>
            )}
            {(data.config.standardChanges || []).length > 0 && (
              <DynamicTable
                head={{ cells: [{ key: 'l', content: 'Label to claim it' }, { key: 'n', content: 'Standard change' }, { key: 'r', content: 'Max risk' }] }}
                rows={data.config.standardChanges.map((t) => ({ key: t.id, cells: [{ key: 'l', content: <Code>{`std-${t.id}`}</Code> }, { key: 'n', content: <Text>{t.name}</Text> }, { key: 'r', content: <Lozenge>{t.maxRisk}</Lozenge> }] }))}
              />
            )}

            <Heading as="h3" size="small">Lead time: created → approved</Heading>
            <DynamicTable
              head={{ cells: [{ key: 'lane', content: 'Lane' }, { key: 'n', content: 'Releases' }, { key: 'm', content: 'Median lead time' }] }}
              rows={[['STANDARD', 'Standard (no CAB)'], ['NORMAL', 'Normal (CAB)'], ['EMERGENCY', 'Emergency'], ['BEFORE', 'Before Autopilot']].map(([k, label]) => {
                const st = data.autopilot?.leadTime?.[k] || { count: 0 };
                return {
                  key: k,
                  cells: [
                    { key: 'lane', content: <Text>{label}</Text> },
                    { key: 'n', content: <Text>{String(st.count)}</Text> },
                    { key: 'm', content: <Text>{st.count ? (st.medianHours < 48 ? `${st.medianHours} hours` : `${st.medianDays} days`) : '—'}</Text> },
                  ],
                };
              })}
            />

            <Heading as="h3" size="small">CAB agenda</Heading>
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="cabProject">Project key</Label>
                <Textfield id="cabProject" value={cabProject} onChange={(e) => setCabProject(e.target.value)} placeholder="PAY" />
              </Stack>
              <LoadingButton appearance="primary" isLoading={busy === 'cab'} onClick={runCab}>Build agenda</LoadingButton>
              <LoadingButton isLoading={busy === 'cabPub'} isDisabled={!cabScan?.done || !data.config.auditSpaceKey}
                onClick={() => run('cabPub', async () => setCabPage(await invoke('cabPublish')))}>Publish to Confluence</LoadingButton>
            </Inline>
            {!data.config.auditSpaceKey && <HelperMessage>Set the Audit Room Confluence space key in Settings to publish.</HelperMessage>}
            {cabPage?.url && <Link href={cabPage.url} openNewTab>Open the CAB agenda page</Link>}
            {cabScan && (
              <Stack space="space.100">
                <Text>{cabScan.done ? `${cabScan.items.length} open ticket(s) in ${cabScan.projectKey}: ${cabScan.items.filter((i) => i.lane === 'NORMAL').length} for CAB, ${cabScan.items.filter((i) => i.lane === 'STANDARD').length} standard.` : `Checking… ${cabScan.items.length} done, ${cabScan.queue.length} to go.`}</Text>
                <DynamicTable
                  head={{ cells: [{ key: 't', content: 'Ticket' }, { key: 'lane', content: 'Lane' }, { key: 'risk', content: 'Risk' }, { key: 'ready', content: 'Readiness' }, { key: 'sign', content: 'Sign-offs' }, { key: 'why', content: 'Why this lane' }] }}
                  rows={(cabScan.items || []).map((i) => ({
                    key: i.issueKey,
                    cells: [
                      { key: 't', content: <Stack space="space.025"><Text>{i.issueKey}</Text><Text size="small">{i.summary}</Text></Stack> },
                      { key: 'lane', content: <Lozenge appearance={i.error ? 'removed' : LANE_LOOK[i.lane]}>{i.error ? 'Could not check' : i.lane}</Lozenge> },
                      { key: 'risk', content: <Text>{i.risk}</Text> },
                      { key: 'ready', content: <Text size="small">{i.readiness}</Text> },
                      { key: 'sign', content: <Text size="small">{`${i.signoffs} of ${i.needed}${i.cabSigned ? ' · CAB signed' : ''}`}</Text> },
                      { key: 'why', content: <Text size="small">{(i.reasons || []).join(' ')}</Text> },
                    ],
                  }))}
                  emptyView={<Text>No open tickets found.</Text>}
                />
              </Stack>
            )}

            <Heading as="h3" size="small">Approvals that skipped VaultGate</Heading>
            {(data.autopilot?.bypasses || []).length ? (
              <DynamicTable
                head={{ cells: [{ key: 's', content: 'Record' }, { key: 'i', content: 'Ticket' }, { key: 'w', content: 'Moved by' }, { key: 'a', content: 'When' }, { key: 't', content: 'To status' }] }}
                rows={data.autopilot.bypasses.map((b) => ({
                  key: String(b.seq),
                  cells: [
                    { key: 's', content: <Lozenge appearance="removed">{`#${b.seq} BYPASS`}</Lozenge> },
                    { key: 'i', content: <Text>{b.issueKey}</Text> },
                    { key: 'w', content: b.by ? <User accountId={b.by} /> : <Text>Unknown</Text> },
                    { key: 'a', content: <Text size="small">{when(b.at)}</Text> },
                    { key: 't', content: <Text size="small">{b.to || '—'}</Text> },
                  ],
                }))}
              />
            ) : <Text>None. Every approval went through VaultGate.</Text>}
          </Stack>
        </TabPanel>

        {/* ------------------------- Auditor Autopilot ------------------------- */}
        <TabPanel>
          <Stack space="space.200">
            <Text>Paste the auditor's request list (PBC list) as CSV. Each request is answered from the tamper-proof receipt chain by fixed rules, with no AI. No evidence is reported as a <Strong>GAP</Strong>, never as OK.</Text>
            <Stack space="space.050">
              <Label labelFor="auditCsv">Request list (CSV with a header row: id, keyword, period, tag, project)</Label>
              <TextArea id="auditCsv" value={auditCsv} onChange={(e) => setAuditCsv(e.target.value)} placeholder={SAMPLE_CSV} />
              <HelperMessage>Period is a quarter like 2026-Q3. Each row needs an id and at least one of keyword, period, tag or project.</HelperMessage>
            </Stack>
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="auditName">Name for the response</Label>
                <Textfield id="auditName" value={auditName} onChange={(e) => setAuditName(e.target.value)} placeholder="FY26 Q3 IT general controls" />
              </Stack>
              <Button onClick={() => setAuditCsv(SAMPLE_CSV)}>Use sample</Button>
              <LoadingButton appearance="primary" isLoading={busy === 'aud'} isDisabled={!auditCsv.trim()}
                onClick={() => run('aud', async () => { setAuditResponse(null); setAuditAnswer(await invoke('auditorAnswer', { csv: auditCsv })); })}>Check requests</LoadingButton>
              <LoadingButton isLoading={busy === 'audPub'} isDisabled={!auditCsv.trim() || !data.config.auditSpaceKey}
                onClick={() => run('audPub', async () => setAuditResponse(await invoke('auditorPublish', { csv: auditCsv, name: auditName })))}>Publish response to Confluence</LoadingButton>
            </Inline>
            {!data.config.auditSpaceKey && <HelperMessage>Set the Audit Room Confluence space key in Settings to publish.</HelperMessage>}
            {auditAnswer && !auditAnswer.ok && <SectionMessage appearance="error" title="The request list could not be read"><Text>{auditAnswer.error}</Text></SectionMessage>}
            {auditResponse?.ok && (
              <SectionMessage appearance="success" title="Response published">
                <Stack space="space.050">
                  {auditResponse.url && <Link href={auditResponse.url} openNewTab>Open the response page</Link>}
                  <Text size="small">{`Pack fingerprint ${auditResponse.packFingerprint}. ${auditResponse.attached ? 'The verifiable JSON pack is attached to the page.' : 'The JSON pack could not be attached; publish again.'}`}</Text>
                </Stack>
              </SectionMessage>
            )}
            {auditAnswer?.ok && (
              <Stack space="space.100">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance="success">{`${auditAnswer.totals.OK} OK`}</Lozenge>
                  <Lozenge appearance="removed">{`${auditAnswer.totals.EXCEPTION} exception`}</Lozenge>
                  <Lozenge appearance="moved">{`${auditAnswer.totals.GAP} gap`}</Lozenge>
                  <Lozenge appearance="default">{`${auditAnswer.totals.INVALID} invalid`}</Lozenge>
                  <Text size="small">{auditAnswer.chain.ok ? 'Receipt chain intact.' : `Receipt chain BROKEN at #${auditAnswer.chain.brokenAt}.`}</Text>
                </Inline>
                <DynamicTable
                  head={{ cells: [{ key: 'id', content: 'Request' }, { key: 'st', content: 'Status' }, { key: 'ask', content: 'Asked for' }, { key: 'ev', content: 'Evidence' }, { key: 'f', content: 'Finding' }] }}
                  rows={auditAnswer.answers.map((a) => ({
                    // Line numbers are unique even when ids repeat (duplicates are INVALID rows).
                    key: `line-${a.line}`,
                    cells: [
                      { key: 'id', content: <Text>{a.id || `Line ${a.line}`}</Text> },
                      { key: 'st', content: <Lozenge appearance={ANSWER_LOOK[a.status]} isBold>{a.status}</Lozenge> },
                      { key: 'ask', content: <Text size="small">{[a.keyword, a.period, a.tag, a.project].filter(Boolean).join(' · ') || '—'}</Text> },
                      { key: 'ev', content: <Text size="small">{a.receipts.map((r) => `#${r.seq} ${r.issueKey}`).join(', ') || '—'}</Text> },
                      {
                        key: 'f',
                        content: (
                          <Stack space="space.025">
                            <Text size="small">{a.note}</Text>
                            {a.receipts.filter((r) => r.failed.length).map((r) => <Text key={r.seq} size="small">{`#${r.seq}: ${r.failed.join('; ')}`}</Text>)}
                          </Stack>
                        ),
                      },
                    ],
                  }))}
                />
              </Stack>
            )}
          </Stack>
        </TabPanel>

        {/* --------------------------- Code evidence --------------------------- */}
        <TabPanel>
          <Stack space="space.200">
            <Text>Your CI pipeline writes the facts of each pull request (who wrote the code, who reviewed it, which commit was merged) into the Jira ticket, <Strong>signed with a secret</Strong>. VaultGate verifies the signature every time it checks the ticket. Nothing calls into VaultGate from outside, so it stays Runs on Atlassian. Code authors then count as involved and can't approve the release.</Text>
            {codeInfo?.error && <SectionMessage appearance="error"><Text>{codeInfo.error}</Text></SectionMessage>}

            <Heading as="h3" size="small">1. Signing secret</Heading>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={codeInfo?.hasSecret ? 'success' : 'removed'} isBold>{codeInfo?.hasSecret ? 'Secret set' : 'No secret yet'}</Lozenge>
              <LoadingButton appearance={codeInfo?.hasSecret ? 'default' : 'primary'} isLoading={busy === 'secret'}
                onClick={() => run('secret', async () => {
                  setNewSecret(await invoke('codeRotateSecret'));
                  setCodeInfo(await invoke('codeIntakeInfo'));
                })}>{codeInfo?.hasSecret ? 'Rotate secret' : 'Generate secret'}</LoadingButton>
            </Inline>
            {!codeInfo?.hasSecret && <HelperMessage>Until a secret is generated, every code attestation fails verification.</HelperMessage>}
            {codeInfo?.hasSecret && <HelperMessage>Rotating invalidates every attestation signed with the old secret. CI must send them again.</HelperMessage>}
            {newSecret && (
              <SectionMessage appearance="warning" title="Copy this secret now. It will not be shown again.">
                <Stack space="space.100">
                  <Code>{newSecret.secret}</Code>
                  <Text>Store it in your CI system's secret store as VAULTGATE_SECRET.</Text>
                  <Button appearance="subtle" onClick={() => setNewSecret(null)}>I have stored it</Button>
                </Stack>
              </SectionMessage>
            )}

            <Heading as="h3" size="small">2. What CI sends</Heading>
            <Text>{`One signed attestation per pull request, written to the Jira issue property "${codeInfo?.property || 'vaultgate-code'}" with Jira's REST API (your CI's own Jira service account).`}</Text>
            <CodeBlock language="json" text={SAMPLE_ATTESTATION} />
            <Text>The ready-made script in the VaultGate repository does the signing and the Jira call (Node.js 18+, no dependencies):</Text>
            <CodeBlock language="bash" text={SIGN_SNIPPET} />
            <HelperMessage>provider: github, gitlab, bitbucket, azure or git. A MERGED pull request must include mergeSha. People need a login, email or (Bitbucket Cloud) an Atlassian accountId. Map logins and emails to Jira users in Settings → Code identity map.</HelperMessage>

            <Heading as="h3" size="small">Secret rotations</Heading>
            {(codeInfo?.rotations || []).length ? (
              <Stack space="space.050">
                {codeInfo.rotations.map((r, i) => (
                  <Inline key={`${r.at}-${i}`} space="space.100" alignBlock="center"><User accountId={r.by} /><Text size="small">{when(r.at)}</Text></Inline>
                ))}
              </Stack>
            ) : <Text>Never rotated.</Text>}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Replay scan — what would VaultGate have caught?</Heading>
            <Text>Looks back over releases finished in the last 90 days and checks each one against today's rules: self-approved, docs edited after approval, approved within seconds.</Text>
            <Inline space="space.100" alignBlock="end">
              <Stack space="space.050">
                <Label labelFor="replayProject">Project key (empty = all projects)</Label>
                <Textfield id="replayProject" value={replayProject} onChange={(e) => setReplayProject(e.target.value)} />
              </Stack>
              <LoadingButton appearance="primary" isLoading={busy === 'replay'} onClick={runReplay}>Run replay scan</LoadingButton>
            </Inline>
            {replay && (
              <Stack space="space.150">
                <SectionMessage appearance={replay.summary?.wouldHaveBlocked ? 'warning' : 'success'} title={replay.summary?.headline || 'Replay scan'}>
                  <Text>{`${replay.summary?.scanned || 0} checked · ${replay.summary?.rubberStamps || 0} rubber stamp(s)`}</Text>
                  <Text size="small">{replay.done ? `Finished · started ${when(replay.startedAt)}` : `${replay.remaining} release(s) still to check — the hourly job continues in the background.`}</Text>
                </SectionMessage>
                <DynamicTable
                  head={{ cells: [{ key: 'k', content: 'Release' }, { key: 'w', content: 'Approved by' }, { key: 'f', content: 'Finding' }] }}
                  rows={(replay.items || []).map((it) => ({
                    key: it.issueKey,
                    cells: [
                      { key: 'k', content: <Text>{`${it.issueKey} — ${it.summary || ''}`}</Text> },
                      { key: 'w', content: it.approverId ? <User accountId={it.approverId} /> : <Text>—</Text> },
                      {
                        key: 'f',
                        content: (
                          <Stack space="space.025">
                            {it.selfApproved && <Lozenge appearance="removed">Would be blocked: self-approved</Lozenge>}
                            {it.docsEditedAfter > 0 && <Lozenge appearance="moved">{`${it.docsEditedAfter} doc edit(s) after approval`}</Lozenge>}
                            {it.rubberStamp && <Lozenge appearance="moved">Rubber stamp</Lozenge>}
                            {!it.selfApproved && !it.docsEditedAfter && !it.rubberStamp && <Lozenge appearance="success">Clean</Lozenge>}
                            {(it.why || []).map((w, i) => <Text key={i} size="small">{w}</Text>)}
                          </Stack>
                        ),
                      },
                    ],
                  }))}
                  rowsPerPage={20}
                  emptyView={<Text>No approved releases found in that window.</Text>}
                />
              </Stack>
            )}
            <Heading as="h3" size="small">Watch-only mode</Heading>
            <Text>Turn on "Watch-only" in Settings to let VaultGate record what it WOULD block for a few weeks before it starts enforcing.</Text>
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Rule packs</Heading>
            <Text>One click switches on the rules a regulator expects. Each switch is a settings change, so a second admin must approve it.</Text>
            {(data.packs || []).map((pk) => (
              <Box key={pk.id} xcss={cardStyle}>
                <Inline space="space.150" alignBlock="center" spread="space-between">
                  <Stack space="space.050">
                    <Inline space="space.100" alignBlock="center"><Text weight="bold">{pk.name}</Text>{pk.active && <Lozenge appearance="success">On</Lozenge>}</Inline>
                    <Text size="small">{pk.summary}</Text>
                  </Stack>
                  <LoadingButton isLoading={busy === `pack-${pk.id}`} appearance={pk.active ? 'default' : 'primary'}
                    onClick={() => run(`pack-${pk.id}`, async () => { await invoke('setPack', { packId: pk.id, on: !pk.active }); load(); })}>
                    {pk.active ? 'Switch off' : 'Switch on'}
                  </LoadingButton>
                </Inline>
              </Box>
            ))}

            <Heading as="h3" size="small">Rule Change Radar</Heading>
            <Text>When a watched Confluence rule page changes, it shows up here. Ask the VaultGate Rovo agent to break the change into to-dos; its drafts wait below for your approval.</Text>
            {(data.radar?.alerts || []).length === 0 && <Text size="small">No rule page changes yet. Add page ids under Settings → Rule pages to watch.</Text>}
            {(data.radar?.alerts || []).map((a) => (
              <Inline key={`${a.pageId}-${a.version}`} space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={a.status === 'NEW' ? 'removed' : a.status === 'DONE' ? 'success' : 'moved'}>{a.status}</Lozenge>
                <Text>{`"${a.title}" changed to v${a.version} · ${when(a.at)}`}</Text>
                {a.status !== 'DONE' && <Button spacing="compact" onClick={() => run('alert', async () => { await invoke('markAlert', { pageId: a.pageId, version: a.version, status: 'DONE' }); load(); })}>Mark handled</Button>}
              </Inline>
            ))}
            <Heading as="h4" size="xsmall">Task drafts</Heading>
            {(data.radar?.drafts || []).length === 0 && <Text size="small">No drafts.</Text>}
            {(data.radar?.drafts || []).map((d) => (
              <Box key={d.id} xcss={cardStyle}>
                <Stack space="space.075">
                  <Inline space="space.100" alignBlock="center">
                    <Text weight="bold">{d.title}</Text>
                    <Lozenge appearance={d.status === 'DRAFT' ? 'inprogress' : d.status === 'APPROVED' ? 'success' : 'default'}>{d.status}</Lozenge>
                    <Text size="small">{`→ ${d.projectKey}`}</Text>
                  </Inline>
                  {d.todos.map((t, i) => <Text key={i} size="small">{`• ${t}`}</Text>)}
                  {d.affected.length > 0 && <Text size="small">{`Affected releases: ${d.affected.join(', ')}`}</Text>}
                  {d.created && <Text size="small">{`Created: ${d.created.join(', ')}`}</Text>}
                  {d.status === 'DRAFT' && (
                    <Inline space="space.100">
                      <LoadingButton appearance="primary" spacing="compact" isLoading={busy === `d-${d.id}`} onClick={() => run(`d-${d.id}`, async () => { await invoke('approveDraft', { id: d.id }); load(); })}>Approve and create tasks</LoadingButton>
                      <Button spacing="compact" onClick={() => run('rej', async () => { await invoke('rejectDraft', { id: d.id }); load(); })}>Reject</Button>
                    </Inline>
                  )}
                </Stack>
              </Box>
            ))}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Access cleanup</Heading>
            <Text>{`Finds people who hold a role on a project but are deactivated or have done no work there in ${data.config.accessInactiveDays} days. Fewer people with approval power = smaller risk.`}</Text>
            <Inline space="space.100" alignBlock="end">
              <Stack space="space.050">
                <Label labelFor="accessProject">Project key</Label>
                <Textfield id="accessProject" value={accessProject} onChange={(e) => setAccessProject(e.target.value)} />
              </Stack>
              <LoadingButton appearance="primary" isLoading={busy === 'access'} onClick={() => run('access', async () => { setRemoved({}); setAccess(await invoke('accessScan', { projectKey: accessProject })); })}>Scan</LoadingButton>
            </Inline>
            {access && (
              <Stack space="space.100">
                <Text size="small">{`${access.checked} people checked in ${access.projectKey} · ${access.findings.length} to review`}</Text>
                <DynamicTable
                  head={{ cells: [{ key: 'p', content: 'Person' }, { key: 'w', content: 'Why' }, { key: 'r', content: 'Roles' }] }}
                  rows={access.findings.map((f) => ({
                    key: f.accountId,
                    cells: [
                      { key: 'p', content: <User accountId={f.accountId} /> },
                      { key: 'w', content: <Text size="small">{f.reason}</Text> },
                      {
                        key: 'r',
                        content: (
                          <Inline space="space.050" shouldWrap>
                            {f.roles.map((role) => (removed[`${f.accountId}:${role.id}`]
                              ? <Lozenge key={role.id} appearance="success">{`${role.name} removed`}</Lozenge>
                              : (
                                <LoadingButton key={role.id} spacing="compact" appearance="warning" isLoading={busy === `${f.accountId}:${role.id}`}
                                  onClick={() => run(`${f.accountId}:${role.id}`, async () => {
                                    await invoke('accessRemove', { projectKey: access.projectKey, roleId: role.id, accountId: f.accountId });
                                    setRemoved((x) => ({ ...x, [`${f.accountId}:${role.id}`]: true }));
                                  })}
                                >
                                  {`Remove from ${role.name}`}
                                </LoadingButton>
                              )))}
                          </Inline>
                        ),
                      },
                    ],
                  }))}
                  emptyView={<Text>Everyone with a role is active. Nothing to clean up.</Text>}
                />
              </Stack>
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Auditor sample picker</Heading>
            <Text>Picks a fair random sample the auditor can repeat: the same seed always gives the same releases.</Text>
            <Inline space="space.150" alignBlock="end" shouldWrap>
              <Stack space="space.050"><Label labelFor="sSize">Sample size</Label><Textfield id="sSize" type="number" value={sampleForm.size} onChange={(e) => setSampleForm({ ...sampleForm, size: e.target.value })} /></Stack>
              <Stack space="space.050"><Label labelFor="sSeed">Seed (auditor picks)</Label><Textfield id="sSeed" value={sampleForm.seed} onChange={(e) => setSampleForm({ ...sampleForm, seed: e.target.value })} /></Stack>
              <Stack space="space.050"><Label labelFor="sPeriod">Quarter (e.g. 2026-Q4)</Label><Textfield id="sPeriod" value={sampleForm.period} onChange={(e) => setSampleForm({ ...sampleForm, period: e.target.value })} /></Stack>
              <Stack space="space.050">
                <Label labelFor="sTag">Rule tag</Label>
                <Select inputId="sTag" isClearable placeholder="Any rule"
                  options={(data.ruleTags || []).map((t) => ({ label: t, value: t }))}
                  onChange={(o) => setSampleForm({ ...sampleForm, tag: o?.value || '' })} />
              </Stack>
            </Inline>
            <Inline space="space.100">
              <LoadingButton appearance="primary" isLoading={busy === 'sample'} onClick={() => run('sample', async () => { setSamplePublished(null); setSample(await invoke('getSample', sampleForm)); })}>Pick sample</LoadingButton>
              <LoadingButton isLoading={busy === 'samplePub'} isDisabled={!data.config.auditSpaceKey} onClick={() => run('samplePub', async () => setSamplePublished(await invoke('publishSample', sampleForm)))}>Publish sample to Confluence</LoadingButton>
            </Inline>
            {samplePublished?.url && <Link href={samplePublished.url} openNewTab>Open the sample page</Link>}
            {sample && (
              <Stack space="space.100">
                <Text>{`${sample.size} of ${sample.population} releases sampled.`}</Text>
                <DynamicTable
                  head={{ cells: [{ key: 's', content: 'Receipt' }, { key: 'k', content: 'Release' }, { key: 'a', content: 'Approved' }, { key: 't', content: 'Rule tags' }] }}
                  rows={sample.rows.map((r) => ({
                    key: String(r.seq),
                    cells: [
                      { key: 's', content: <Text>{`#${r.seq}`}</Text> },
                      { key: 'k', content: <Text>{`${r.issueKey} — ${r.summary || ''}`}</Text> },
                      { key: 'a', content: <Text size="small">{when(r.approvedAt)}</Text> },
                      { key: 't', content: <TagGroup>{r.ruleTags.map((t) => <Tag key={t} text={t} />)}</TagGroup> },
                    ],
                  }))}
                  rowsPerPage={25}
                />
                <CodeBlock language="json" text={sample.pack} />
              </Stack>
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Heading as="h3" size="small">Leadership risk board</Heading>
            <Inline space="space.100">
              {[7, 30, 90].map((d) => (
                <LoadingButton key={d} isLoading={busy === `board-${d}`} onClick={() => run(`board-${d}`, async () => setBoard(await invoke('getBoard', { days: d })))}>{`Last ${d} days`}</LoadingButton>
              ))}
            </Inline>
            {board && (
              <Stack space="space.150">
                <Inline space="space.150" shouldWrap>
                  {[['Releases', board.totals.releases], ['Blocked', board.totals.blocks], ['Emergency overrides', board.totals.overrides], ['Changed after approval', board.totals.drift], ['Shipped ≠ approved', board.totals.mismatches]].map(([l, n]) => (
                    <Box key={l} xcss={cardStyle}><Stack space="space.050"><Text size="small">{l}</Text><Text weight="bold">{String(n)}</Text></Stack></Box>
                  ))}
                </Inline>
                <Heading as="h4" size="xsmall">Teams</Heading>
                <HeatTable rows={board.teams} label="Team (project)" />
                <Heading as="h4" size="xsmall">Banking systems</Heading>
                <HeatTable rows={board.systems} label="System" />
              </Stack>
            )}
            <Heading as="h4" size="xsmall">Weekly summary</Heading>
            {data.config.weeklySummary
              ? <Text size="small">{data.config.auditSpaceKey ? 'Written every week to the Audit Room space.' : 'Set the Audit Room space key in Settings so the weekly page can be written.'}</Text>
              : <Text size="small">Weekly summary is off (Settings).</Text>}
            {board?.weeklyLast && (
              <Stack space="space.050">
                {(board.weeklyLast.text || []).map((t, i) => <Text key={i}>{t}</Text>)}
                {board.weeklyLast.url && <Link href={board.weeklyLast.url} openNewTab>{`Open last summary (${when(board.weeklyLast.at)})`}</Link>}
              </Stack>
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <SectionMessage appearance="information" title="Hard locks: these can never be switched off">
              <Stack space="space.075">
                {(data.hardLocks || []).map((l) => (
                  <Inline key={l.id} space="space.100" alignBlock="center">
                    <Lozenge appearance="default" isBold>Locked</Lozenge>
                    <Text><Strong>{l.title}.</Strong> {l.detail}</Text>
                  </Inline>
                ))}
              </Stack>
            </SectionMessage>

            <Heading as="h3" size="small">Change Autopilot</Heading>
            <Toggle id="changeAutopilot" label="Sort releases into lanes: verified STANDARD changes skip the CAB; NORMAL changes need a CAB member's sign-off" isChecked={form.changeAutopilot} onChange={flip('changeAutopilot')} />
            <Stack space="space.050">
              <Label labelFor="standardChanges">Standard-change templates (JSON: id, name, maxRisk LOW or MEDIUM, description). A ticket claims one with the label std-&lt;id&gt;.</Label>
              <TextArea id="standardChanges" value={form.standardChanges} onChange={num('standardChanges')} placeholder='[{"id":"copy","name":"Text / copy change","maxRisk":"LOW"},{"id":"config","name":"Feature flag or config tweak","maxRisk":"LOW"}]' />
              <HelperMessage>Templates can never cover HIGH or CRITICAL risk. If any template is invalid, the whole list is rejected. Add CAB members under People below.</HelperMessage>
            </Stack>

            <Heading as="h3" size="small">Review room</Heading>
            <Toggle id="requireReviewRoom" label="Approvers must open the Review room for the current version before approving (off by default: approvers review as they see fit, and VaultGate only records it)" isChecked={form.requireReviewRoom} onChange={flip('requireReviewRoom')} />
            <Inline space="space.150" shouldWrap>
              {field('rqLOW', 'Note reviews quicker than (s): LOW', 'number')}
              {field('rqMEDIUM', 'MEDIUM', 'number')}
              {field('rqHIGH', 'HIGH', 'number')}
              {field('rqCRITICAL', 'CRITICAL', 'number')}
            </Inline>
            <HelperMessage>Quick reviews only become an observation for auditors. They never block an approval. 0 = no observation.</HelperMessage>

            <Heading as="h3" size="small">Code evidence</Heading>
            {field('codeEvidenceMinRisk', 'Releases at or above this risk need verified code evidence before approval (LOW, MEDIUM, HIGH, CRITICAL or NEVER). Protected code paths always need it.')}
            <Stack space="space.050">
              <Label labelFor="codeIdentities">Code identity map (JSON: accountId, name, ids like github:login, gitlab:login, bitbucket:login, azure:login, git:name, email:address)</Label>
              <TextArea id="codeIdentities" value={form.codeIdentities} onChange={num('codeIdentities')} placeholder='[{"accountId":"712020:...","name":"Priya","ids":["github:priya-dev","email:priya@bank.example"]}]' />
              <HelperMessage>A code author or reviewer who is not in this map can't be proven independent, so releases that need code evidence are blocked until they are added. If any entry is invalid, the whole map is rejected.</HelperMessage>
            </Stack>

            <Heading as="h3" size="small">Safety switches (Part C/D)</Heading>
            <Toggle id="watchOnly" label="Watch-only mode: record what would be blocked, but don't block yet" isChecked={form.watchOnly} onChange={flip('watchOnly')} />
            <Toggle id="requireSecondAdmin" label="Settings changes need a second Jira admin (recommended)" isChecked={form.requireSecondAdmin} onChange={flip('requireSecondAdmin')} />
            <Toggle id="requirePromise" label="Approvers of HIGH / CRITICAL releases must sign the approver promise" isChecked={form.requirePromise} onChange={flip('requirePromise')} />
            <Toggle id="weeklySummary" label="Write a weekly risk summary page to Confluence" isChecked={form.weeklySummary} onChange={flip('weeklySummary')} />
            {field('accessInactiveDays', 'Access cleanup: flag people with no work for (days)', 'number')}
            {field('rulePageIds', 'Rule pages to watch (Confluence page ids, comma separated)')}
            <Stack space="space.050">
              <Label labelFor="agentOwners">AI agents and their human owners (JSON: agentId, ownerId, name)</Label>
              <TextArea id="agentOwners" value={form.agentOwners} onChange={num('agentOwners')} placeholder='[{"agentId":"557058:...","ownerId":"712020:...","name":"Rovo Dev"}]' />
            </Stack>

            <Heading as="h3" size="small">Two-person rule (Part A)</Heading>
            <Stack space="space.050">
              <Label labelFor="depth">How many steps back to check (1–3)</Label>
              <Textfield id="depth" type="number" value={String(form.depth ?? '')} onChange={num('depth')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="expiryDays">Approval expires after (days)</Label>
              <Textfield id="expiryDays" type="number" value={String(form.expiryDays ?? '')} onChange={num('expiryDays')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="rubberStampSeconds">Flag approvals faster than (seconds)</Label>
              <Textfield id="rubberStampSeconds" type="number" value={String(form.rubberStampSeconds ?? '')} onChange={num('rubberStampSeconds')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="buddyMinApprovals">Buddy ring: approvals each way</Label>
              <Textfield id="buddyMinApprovals" type="number" value={String(form.buddyMinApprovals ?? '')} onChange={num('buddyMinApprovals')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="buddyWindowDays">Buddy ring: look back (days)</Label>
              <Textfield id="buddyWindowDays" type="number" value={String(form.buddyWindowDays ?? '')} onChange={num('buddyWindowDays')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="ignoredFields">Ticket fields that don't count as "editing the work" (comma separated)</Label>
              <Textfield id="ignoredFields" value={String(form.ignoredFields ?? '')} onChange={num('ignoredFields')} />
            </Stack>
            <Toggle id="reopenOnDrift" label="Send changed releases back for re-approval (moves the ticket out of its approved status when the ticket or linked spec changes after approval)" isChecked={form.reopenOnDrift} onChange={flip('reopenOnDrift')} />
            <Toggle id="demoMode" label="Demo mode (shows tamper buttons on the receipt chain)" isChecked={form.demoMode} onChange={() => setForm({ ...form, demoMode: !form.demoMode })} />

            <Heading as="h3" size="small">Readiness, risk and sign-offs</Heading>
            <Toggle id="precheckBlocks" label="Block approval when a required pre-check item is missing (rollback plan, linked spec, security review for high risk)" isChecked={form.precheckBlocks} onChange={flip('precheckBlocks')} />
            <Toggle id="fastLane" label="Fast Lane: ping the best independent approver automatically when the pre-check turns green" isChecked={form.fastLane} onChange={flip('fastLane')} />
            <Inline space="space.150" shouldWrap>
              {field('qLOW', 'Sign-offs: LOW', 'number')}
              {field('qMEDIUM', 'MEDIUM', 'number')}
              {field('qHIGH', 'HIGH', 'number')}
              {field('qCRITICAL', 'CRITICAL', 'number')}
            </Inline>
            {field('incidentProjectKey', 'Incident project key (Jira Service Management) for outage history, e.g. INC')}
            {field('incidentLookbackDays', 'Count incidents from the last (days)', 'number')}
            <Stack space="space.050">
              <Label labelFor="riskAreas">Banking risk areas (JSON: name, keywords, weight)</Label>
              <TextArea id="riskAreas" value={form.riskAreas} onChange={num('riskAreas')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="protectedPaths">Protected code paths told to AI assistants (JSON: pattern, rule, minRisk)</Label>
              <TextArea id="protectedPaths" value={form.protectedPaths} onChange={num('protectedPaths')} />
            </Stack>

            <Heading as="h3" size="small">People</Heading>
            {PEOPLE_FIELDS.map(([key, label]) => (
              <UserPicker
                key={`${key}-${loadSeq}`}
                name={key}
                label={label}
                isMulti
                defaultValue={form[key] || []}
                onChange={(users) => setForm((f) => ({ ...f, [key]: (users || []).map((u) => u.id) }))}
              />
            ))}

            <Heading as="h3" size="small">Emergency override (break-glass)</Heading>
            <Toggle id="breakGlassEnabled" label="Allow break-glass (typed reason or incident required)" isChecked={form.breakGlassEnabled} onChange={flip('breakGlassEnabled')} />
            <Toggle id="breakGlassOutOfHoursOnly" label="Only allow break-glass outside business hours" isChecked={form.breakGlassOutOfHoursOnly} onChange={flip('breakGlassOutOfHoursOnly')} />
            <Inline space="space.150" shouldWrap>
              {field('bhStart', 'Business hours start (0–23)', 'number')}
              {field('bhEnd', 'Business hours end (1–24)', 'number')}
              {field('utcOffsetMinutes', 'Timezone offset from UTC (minutes, India = 330)', 'number')}
            </Inline>
            {field('breakGlassReviewHours', 'Review deadline (hours)', 'number')}
            {field('reviewProjectKey', 'Project for review tickets (empty = same project as the release)')}

            <Heading as="h3" size="small">Freeze calendar</Heading>
            <Stack space="space.050">
              <Label labelFor="freezeWindows">Freeze windows (JSON: name, start, end as ISO date-times)</Label>
              <TextArea id="freezeWindows" value={form.freezeWindows} onChange={num('freezeWindows')} placeholder='[{"name":"Month-end close","start":"2026-12-30T18:30:00Z","end":"2027-01-01T18:30:00Z"}]' />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="freezeMonthDays">Monthly freeze days (JSON: name, days)</Label>
              <TextArea id="freezeMonthDays" value={form.freezeMonthDays} onChange={num('freezeMonthDays')} placeholder='[{"name":"Salary day","days":[1]}]' />
            </Stack>

            <Heading as="h3" size="small">Audit Room</Heading>
            {field('auditSpaceKey', 'Confluence space key for the Audit Room page')}
            <Inline space="space.100" alignBlock="center">
              <LoadingButton appearance="primary" isLoading={saving} onClick={save}>Save settings</LoadingButton>
              {saved && <Lozenge appearance="success">{savedMsg || 'Saved'}</Lozenge>}
            </Inline>
          </Stack>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Admin />
  </React.StrictMode>,
);
