/**
 * VaultGate admin page (UI Kit) — Jira settings → Apps → VaultGate.
 *
 * Five areas (shared look with the issue panel, see ui.jsx):
 *   Home            setup checklist, headline numbers, recent activity, alerts
 *   Approvals       Receipt chain · Patterns · Risk board
 *   Change control  Change Autopilot · Replay scan · Rule change radar
 *   Audit           Audit Room · Auditor Autopilot · Auditor sample
 *   Settings        cards per topic with visible switch names; lists are
 *                   edited as rows instead of JSON (except advanced lists)
 *
 * Feature notes (unchanged):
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
  Spinner, DynamicTable, Code, Toggle, Textfield, Label, Tooltip, Icon, ProgressBar,
  UserPicker, TextArea, CodeBlock, Link, HelperMessage, Box, xcss, Select, Tag, TagGroup, Strong,
} from '@forge/react';
import { invoke, router } from '@forge/bridge';
import {
  Card, RowList, TabBar, SubTabs, Tile, Switch, Field, RowEditor, StatusIcon, Subtle, statusCard,
} from './ui.jsx';
import { toRows, fromRows } from './settingsRows.js';

const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

// Advanced lists still edited as JSON text (rarely changed).
const JSON_FIELDS = ['riskAreas', 'protectedPaths', 'agentOwners'];

// Settings edited as a list of people.
const PEOPLE_FIELDS = [
  ['contractors', 'Contractors / vendors (can never approve)'],
  ['seniorLeads', 'Senior full-time leads (must co-sign contractor work on sensitive code)'],
  ['securityApprovers', 'Security approvers (one needed for CRITICAL releases)'],
  ['complianceApprovers', 'Compliance approvers (one needed for CRITICAL releases)'],
  ['cabMembers', 'Change Advisory Board (CAB) members (one must sign every NORMAL change when Change Autopilot is on)'],
];

// Status lozenges for the Auditor Autopilot and the Change Autopilot lanes.
const ANSWER_LOOK = { OK: 'success', EXCEPTION: 'removed', NOT_CHECKED: 'moved', GAP: 'moved', INVALID: 'default' };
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
  ...Object.fromEntries(Object.keys(toRows).map((k) => [k, toRows[k](config[k])])),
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

const changeCard = xcss({ backgroundColor: 'color.background.neutral.subtle', borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'radius.medium', padding: 'space.150' });

/** F17: the proposed settings changes, one readable card per setting. */
const ProposalChanges = ({ items }) => (
  <Stack space="space.100">
    <Text weight="bold">{`What will change (${items.length} ${items.length === 1 ? 'setting' : 'settings'})`}</Text>
    {items.map((c) => (
      <Box key={c.key} xcss={changeCard}>
        <Stack space="space.075">
          <Text weight="semibold">{c.label}</Text>
          {(c.kind === 'switch' || c.kind === 'value') && (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge>{c.from}</Lozenge>
              <Text>→</Text>
              <Lozenge appearance={c.kind === 'switch' ? (c.to === 'On' ? 'success' : 'removed') : 'inprogress'} isBold>{c.to}</Lozenge>
            </Inline>
          )}
          {c.kind === 'list' && (
            <Stack space="space.050">
              {c.added.map((t, i) => <Inline key={`a${i}`} space="space.100" alignBlock="center"><Lozenge appearance="success">Added</Lozenge><Text>{t}</Text></Inline>)}
              {c.removed.map((t, i) => <Inline key={`r${i}`} space="space.100" alignBlock="center"><Lozenge appearance="removed">Removed</Lozenge><Text>{t}</Text></Inline>)}
              {!c.added.length && !c.removed.length && <Text size="small">Order changed only.</Text>}
            </Stack>
          )}
          {c.kind === 'people' && (
            <Stack space="space.050">
              {c.added.map((id) => <Inline key={`a${id}`} space="space.100" alignBlock="center"><Lozenge appearance="success">Added</Lozenge><User accountId={id} /></Inline>)}
              {c.removed.map((id) => <Inline key={`r${id}`} space="space.100" alignBlock="center"><Lozenge appearance="removed">Removed</Lozenge><User accountId={id} /></Inline>)}
            </Stack>
          )}
        </Stack>
      </Box>
    ))}
  </Stack>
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
  // Navigation: area + the sub-tab inside each area.
  const [area, setArea] = useState('home');
  const [approvalsTab, setApprovalsTab] = useState('chain');
  const [changeTab, setChangeTab] = useState('autopilot');
  const [auditTab, setAuditTab] = useState('room');
  const [settingsTab, setSettingsTab] = useState('rules');
  const [showGuide, setShowGuide] = useState(false);
  // Control self-test and chain anchor.
  const [selfTest, setSelfTest] = useState(null);
  const [anchorResult, setAnchorResult] = useState(null);
  // Teamwork Graph probe (read-only).
  const [probeKey, setProbeKey] = useState('');
  const [probe, setProbe] = useState(null);
  const [graphSetup, setGraphSetup] = useState(null);
  const [graphKeys, setGraphKeys] = useState({});
  const [graphSaved, setGraphSaved] = useState(null);
  const [openPack, setOpenPack] = useState(null);
  // Custom rule pack (rule file).
  const [ruleText, setRuleText] = useState('');
  const [rulePreview, setRulePreview] = useState(null);
  const [ruleResult, setRuleResult] = useState(null);
  // Confluence spaces for the Audit Room picker.
  const [spaces, setSpaces] = useState(null);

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
  // Spaces are listed once, in the background (only needed in Settings).
  useEffect(() => {
    invoke('listSpaces').then((r) => setSpaces(r.spaces || [])).catch(() => setSpaces([]));
  }, []);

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
      // Row-edited lists back to their saved shape. Rows with missing parts
      // are sent as typed; the server rejects an invalid list as a whole.
      for (const key of Object.keys(fromRows)) parsed[key] = fromRows[key](form[key] || []);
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
      { key: 'flags', content: r.kind === 'CONFIG_CHANGE' ? <Lozenge appearance="new">Settings change</Lozenge> : r.kind === 'REDACTION' ? <Lozenge appearance="default">Privacy removal</Lozenge> : r.redaction ? <Lozenge appearance="default">Closed account removed</Lozenge> : (r.warnings || []).length ? <Lozenge appearance="moved">{r.warnings[0]}</Lozenge> : <Text>—</Text> },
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

  const receiptChainView = (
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
  );

  const patternsView = (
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
  );

  const auditRoomView = (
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

            <Heading as="h3" size="small">Teamwork Graph probe</Heading>
            <Text>Shows what Teamwork Graph returns on this site: your teams, pull requests you created or reviewed, and commits linked to a ticket. Read-only, runs with your own access. It does not change any rule.</Text>
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="probeKey">Ticket (optional)</Label>
                <Textfield id="probeKey" placeholder="PAY-1" value={probeKey} onChange={(e) => setProbeKey(e.target.value)} />
              </Stack>
              <LoadingButton isLoading={busy === 'probe'} onClick={() => run('probe', async () => { setProbe(await invoke('probeGraph', { issueKey: probeKey })); })}>Run probe</LoadingButton>
            </Inline>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <LoadingButton spacing="compact" isLoading={busy === 'gsetup'} onClick={() => run('gsetup', async () => {
                if (graphSetup) { setGraphSetup(null); return; }
                const g = await invoke('graphSetup');
                setGraphSetup(g);
                setGraphKeys(Object.fromEntries(g.queries.map((q) => [q.id, q.key])));
                setGraphSaved(null);
              })}>{graphSetup ? 'Hide query setup' : 'Set up graph queries'}</LoadingButton>
            </Inline>
            {graphSetup && (
              <Box xcss={cardStyle}>
                <Stack space="space.150">
                  <Text>Atlassian only lets apps run registered queries. Register each query below once in Atlassian's Query Builder (teamwork-graph.atlassian.com/query-builder) against the VaultGate app, then paste the key it gives you. Each query takes one parameter, id.</Text>
                  {graphSetup.queries.map((q) => (
                    <Stack key={q.id} space="space.050">
                      <Text weight="bold">{q.title}</Text>
                      <CodeBlock language="text" text={q.cypher} />
                      <Textfield id={`gk-${q.id}`} placeholder="Query key, e.g. b2c1a0f4-8e21-4c9a-9f0b-3d5e7a1c2b44" value={graphKeys[q.id] || ''} onChange={(e) => setGraphKeys({ ...graphKeys, [q.id]: e.target.value })} />
                    </Stack>
                  ))}
                  <Inline space="space.100" alignBlock="center">
                    <LoadingButton appearance="primary" isLoading={busy === 'gkeys'} onClick={() => run('gkeys', async () => setGraphSaved(await invoke('saveGraphKeys', { keys: graphKeys })))}>Save keys</LoadingButton>
                    {graphSaved?.ok && <Lozenge appearance="success">{`${graphSaved.saved} saved`}</Lozenge>}
                  </Inline>
                  {graphSaved && !graphSaved.ok && <SectionMessage appearance="error">{graphSaved.errors.map((e, i) => <Text key={i}>{e}</Text>)}</SectionMessage>}
                </Stack>
              </Box>
            )}
            {probe?.error && <SectionMessage appearance="error"><Text>{probe.error}</Text></SectionMessage>}
            {probe?.results && (
              <DynamicTable
                head={{ cells: [{ key: 's', content: 'Check' }, { key: 'r', content: 'Result' }, { key: 'd', content: 'Details' }] }}
                rows={probe.results.map((r) => ({
                  key: r.id,
                  cells: [
                    { key: 's', content: r.title },
                    { key: 'r', content: <Lozenge appearance={r.ok ? (r.count === 0 ? 'moved' : 'success') : 'removed'} isBold>{r.ok ? (r.count === null ? 'Works' : `${r.count} found`) : 'Failed'}</Lozenge> },
                    { key: 'd', content: <Text>{r.ok ? (r.sample.join(', ') || '—') : r.error}</Text> },
                  ],
                }))}
              />
            )}
          </Stack>
  );

  const changeAutopilotView = (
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
  );

  const auditorAutopilotView = (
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
                  <Lozenge appearance="moved">{`${auditAnswer.totals.NOT_CHECKED || 0} not fully checked`}</Lozenge>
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
  );

  const codeIntakeView = (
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
  );

  const replayView = (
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
  );

  const radarView = (
          <Stack space="space.200">
            <Heading as="h3" size="small">Rule packs</Heading>
            <Text>One click switches on the rules a standard expects. Each switch is a settings change, so a second admin must approve it.</Text>
            {[['international', 'International standards'], ['regional', 'Regional example']].map(([scope, label]) => {
              const packs = (data.packs || []).filter((pk) => pk.scope === scope);
              if (!packs.length) return null;
              return (
                <Stack key={scope} space="space.100">
                  <Text weight="bold">{label}</Text>
                  {scope === 'regional' && <Subtle size="small">Shows how a bank adds its own regulator's rules. Adapt it before use; it is not a standard.</Subtle>}
                  {packs.map((pk) => (
                    <Box key={pk.id} xcss={cardStyle}>
                      <Inline space="space.150" alignBlock="center" spread="space-between">
                        <Stack space="space.050">
                          <Inline space="space.100" alignBlock="center"><Text weight="bold">{pk.name}</Text>{pk.active && <Lozenge appearance="success">On</Lozenge>}</Inline>
                          <Text size="small">{pk.summary}</Text>
                          <Inline><Button appearance="subtle" spacing="compact" onClick={() => setOpenPack(openPack === pk.id ? null : pk.id)}>{openPack === pk.id ? 'Hide rules' : 'View rules'}</Button></Inline>
                          {openPack === pk.id && (
                            <Stack space="space.050">
                              {(pk.rules || []).map((r, i) => <Text key={i} size="small">{`• ${r}`}</Text>)}
                              <Subtle size="small">Switching it on only tightens these settings; it never loosens a rule you already have.</Subtle>
                            </Stack>
                          )}
                        </Stack>
                        <LoadingButton isLoading={busy === `pack-${pk.id}`} appearance={pk.active ? 'default' : 'primary'}
                          onClick={() => run(`pack-${pk.id}`, async () => { await invoke('setPack', { packId: pk.id, on: !pk.active }); load(); })}>
                          {pk.active ? 'Switch off' : 'Switch on'}
                        </LoadingButton>
                      </Inline>
                    </Box>
                  ))}
                </Stack>
              );
            })}

            <Heading as="h3" size="small">Your own rule pack</Heading>
            <Box xcss={cardStyle}>
              <Stack space="space.150">
                <Text>Write your bank's rules in VaultGate's rule template and paste the file here. VaultGate checks every line with fixed rules, shows exactly what will change, and a second admin approves it before anything is enforced.</Text>
                <Stack space="space.050">
                  <Subtle size="small">• Rules can only be made stricter. A line that would weaken a rule rejects the whole file.</Subtle>
                  <Subtle size="small">• One mistake rejects the whole file. Nothing is guessed, and unknown fields are errors.</Subtle>
                  <Subtle size="small">• People (contractors, CAB members, approvers) are chosen in Settings, never in a file. Hard locks cannot be changed.</Subtle>
                </Stack>
                <Inline space="space.100" shouldWrap>
                  <LoadingButton isLoading={busy === 'tpl'} onClick={() => run('tpl', async () => { const t = await invoke('ruleFileTemplate'); setRuleText(t.text); setRulePreview(null); setRuleResult(null); })}>Start from the template</LoadingButton>
                </Inline>
                <Label labelFor="ruleText">Rule file (JSON)</Label>
                <TextArea id="ruleText" value={ruleText} minimumRows={8} resize="vertical" onChange={(e) => { setRuleText(e.target.value); setRulePreview(null); setRuleResult(null); }} />
                <Inline space="space.100" shouldWrap>
                  <LoadingButton isLoading={busy === 'checkRules'} isDisabled={!ruleText.trim()} onClick={() => run('checkRules', async () => { setRuleResult(null); setRulePreview(await invoke('previewRuleFile', { text: ruleText })); })}>Check file</LoadingButton>
                  {rulePreview?.ok && !rulePreview.nothingChanged && (
                    <LoadingButton appearance="primary" isLoading={busy === 'applyRules'} onClick={() => run('applyRules', async () => { const r = await invoke('applyRuleFile', { text: ruleText }); setRuleResult(r); load(); })}>Propose these rules</LoadingButton>
                  )}
                </Inline>
                {rulePreview && !rulePreview.ok && (
                  <SectionMessage appearance="error" title={`The file was not accepted (${rulePreview.errors.length} problem${rulePreview.errors.length === 1 ? '' : 's'})`}>
                    {rulePreview.errors.map((e, i) => <Text key={i}>{`• ${e}`}</Text>)}
                  </SectionMessage>
                )}
                {rulePreview?.ok && rulePreview.nothingChanged && <SectionMessage appearance="information"><Text>{`"${rulePreview.name}" is valid, but your settings already meet every rule in it.`}</Text></SectionMessage>}
                {rulePreview?.ok && !rulePreview.nothingChanged && (
                  <Stack space="space.100">
                    <Text>{`"${rulePreview.name}" is valid. File fingerprint ${rulePreview.sha256.slice(0, 16)}…`}</Text>
                    <ProposalChanges items={rulePreview.items} />
                  </Stack>
                )}
                {ruleResult && !ruleResult.ok && (
                  <SectionMessage appearance="error">{(ruleResult.errors || []).map((e, i) => <Text key={i}>{`• ${e}`}</Text>)}</SectionMessage>
                )}
                {ruleResult?.ok && <SectionMessage appearance="success"><Text>{ruleResult.applied ? 'Applied and recorded in the receipt chain.' : 'Proposed. Another Jira admin must approve it (see the box at the top).'}</Text></SectionMessage>}
              </Stack>
            </Box>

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
  );

  const accessView = (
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
  );

  const sampleView = (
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
  );

  const boardView = (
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
  );

  /* ============================== Home ============================== */

  const home = data.home || { tiles: [], setup: [], recent: [], alerts: [], setupProgress: { done: 0, total: 0, todo: 0 }, tone: 'neutral', headline: 'VaultGate' };
  const goTo = (target) => {
    if (target === 'workflow') { setShowGuide(true); return; }
    if (target === 'chain') { setArea('approvals'); setApprovalsTab('chain'); return; }
    const [areaId, subId] = String(target).split(':');
    if (areaId === 'settings') { setArea('settings'); setSettingsTab(subId || 'rules'); }
  };
  const HOME_ICON = { danger: ['cross-circle', 'color.icon.danger'], warning: ['warning', 'color.icon.warning'], success: ['check-circle', 'color.icon.success'], neutral: ['info', 'color.icon.subtle'] };

  const homeView = (
    <Stack space="space.200">
      <Box xcss={statusCard[home.tone] || statusCard.neutral}>
        <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
          <Inline space="space.150" alignBlock="center">
            <Icon glyph={(HOME_ICON[home.tone] || HOME_ICON.neutral)[0]} label="" size="large" color={(HOME_ICON[home.tone] || HOME_ICON.neutral)[1]} />
            <Stack space="space.050">
              <Heading as="h3" size="small">{home.headline}</Heading>
              <Subtle>Runs on Atlassian: receipts, settings and logs stay in your Atlassian cloud. No outside servers, no outside AI.</Subtle>
            </Stack>
          </Inline>
          <LoadingButton appearance="subtle" isLoading={reloading} onClick={load}>Refresh</LoadingButton>
        </Inline>
      </Box>

      <Inline space="space.150" shouldWrap>
        {home.tiles.map((t) => <Tile key={t.id} value={t.value} label={t.label} bad={t.bad} />)}
      </Inline>

      {home.alerts.map((a, i) => (
        <SectionMessage key={`al${i}`} appearance={a.level === 'error' ? 'error' : 'warning'}><Text>{a.text}</Text></SectionMessage>
      ))}

      <Card title="Setup" extra={<Subtle size="small">{`${home.setupProgress.done} of ${home.setupProgress.total} done`}</Subtle>}>
        <ProgressBar value={home.setupProgress.total ? home.setupProgress.done / home.setupProgress.total : 0} appearance={home.setupProgress.todo ? 'default' : 'success'} />
        <RowList
          items={home.setup.map((x) => ({ ...x, key: x.id }))}
          render={(x) => (
            <Stack space="space.100">
              <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
                <Inline space="space.100" alignBlock="start">
                  <StatusIcon status={x.status} />
                  <Stack space="space.025">
                    <Text weight="semibold">{x.title}</Text>
                    <Subtle size="small">{x.detail}</Subtle>
                  </Stack>
                </Inline>
                {x.fix && x.status !== 'done' && (
                  <Button appearance={x.status === 'todo' ? 'primary' : 'default'} onClick={() => goTo(x.fix)}>{x.fix === 'workflow' ? 'Show me how' : 'Fix'}</Button>
                )}
              </Inline>
              {x.id === 'validator' && x.status !== 'done' && showGuide && (
                <Box xcss={statusCard.info}>
                  <Stack space="space.100">
                    <Text weight="semibold">Add the VaultGate check to your approval step (about 2 minutes)</Text>
                    <Text>1. Open Jira settings (⚙️) → Work items → Workflows.</Text>
                    <Text>2. Edit the workflow your release project uses.</Text>
                    <Text>3. Select the transition that approves a release (for example, the one into "Approved").</Text>
                    <Text>4. Rules → Add rule → choose "VaultGate: independent approver" → save, then publish the workflow.</Text>
                    <Subtle size="small">Then move any ticket through that transition once. This step turns green and VaultGate starts protecting approvals.</Subtle>
                    <Inline space="space.100">
                      <Button appearance="primary" onClick={() => router.navigate('/jira/settings/issues/workflows')}>Open Jira workflows</Button>
                      <Button appearance="subtle" onClick={() => setShowGuide(false)}>Hide</Button>
                    </Inline>
                  </Stack>
                </Box>
              )}
            </Stack>
          )}
        />
      </Card>

      <Card title="Find tickets" description="Searches every project with Jira's own search (JQL).">
        <Inline space="space.100" shouldWrap>
          {[
            ['Changed after approval', 'vaultgateState = "DRIFT"'],
            ['Sent back for re-approval', 'vaultgateState = "REOPENED"'],
            ['Approved without VaultGate', 'vaultgateState = "BYPASSED"'],
            ['Shipped code ≠ approved', 'vaultgateState = "MISMATCH"'],
            ['Emergency approvals', 'vaultgateState = "TEMPORARY"'],
            ['Cleared to ship', 'vaultgateState = "CLEARED"'],
          ].map(([label, jql]) => (
            <Button key={label} onClick={() => router.navigate(`/issues/?jql=${encodeURIComponent(`${jql} ORDER BY updated DESC`)}`)}>{label}</Button>
          ))}
        </Inline>
      </Card>

      <Card title="Recent activity">
        <RowList
          items={home.recent.map((r, i) => ({ ...r, key: `${r.at}-${i}` }))}
          empty={<Subtle>Nothing yet. Activity appears here once approvals go through the VaultGate check.</Subtle>}
          render={(r) => (
            <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <StatusIcon status={r.kind} />
                <Text weight="semibold">{r.issueKey}</Text>
                {r.who && <User accountId={r.who} />}
                <Text>{r.text}</Text>
              </Inline>
              <Subtle size="small">{when(r.at)}</Subtle>
            </Inline>
          )}
        />
      </Card>
    </Stack>
  );

  /* ============================ Settings ============================ */

  const RISK_OPTIONS = ['LOW', 'MEDIUM'].map((l) => ({ label: l, value: l }));
  const MIN_RISK_OPTIONS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'NEVER'].map((l) => ({ label: l === 'NEVER' ? 'Never required' : `${l} and above`, value: l }));
  const spaceOptions = (spaces || []).map((sp) => ({ label: `${sp.name} (${sp.key})`, value: sp.key }));
  const setRows = (key) => (rows) => setForm((f) => ({ ...f, [key]: rows }));
  const people = (key, label, help) => (
    <Stack space="space.050">
      <UserPicker
        key={`${key}-${loadSeq}`}
        name={key}
        label={label}
        isMulti
        defaultValue={form[key] || []}
        onChange={(users) => setForm((f) => ({ ...f, [key]: (users || []).map((u) => u.id) }))}
      />
      {help && <Subtle size="small">{help}</Subtle>}
    </Stack>
  );
  const jsonBox = (key, label, placeholder) => (
    <Stack space="space.050">
      <Label labelFor={key}>{label}</Label>
      <TextArea id={key} value={form[key]} onChange={num(key)} placeholder={placeholder} />
    </Stack>
  );

  const settingsViews = {
    rules: (
      <Stack space="space.200">
        <Card title="Two-person rule" description="Who counts as involved in a release, and when an approval stops counting.">
          <Inline space="space.200" shouldWrap>
            <Field id="depth" label="Steps back to check (1–3)" type="number" value={form.depth} onChange={num('depth')} help="2 = also the parent epic, linked tickets and their docs." />
            <Field id="expiryDays" label="Approval expires after (days)" type="number" value={form.expiryDays} onChange={num('expiryDays')} />
          </Inline>
          <Switch id="blockOnUnreadable" title="Block approval when part of the release can't be read" detail="If a linked spec, ticket or the code evidence can't be read, VaultGate can't prove the approver is independent of it. Off = warn only (audit answers then say NOT CHECKED)." checked={form.blockOnUnreadable !== false} onChange={() => setForm({ ...form, blockOnUnreadable: form.blockOnUnreadable === false })} />
          <Switch id="reopenOnDrift" title="Send changed releases back for re-approval" detail="If an approved ticket or its linked spec changes, move the ticket back to where it was before approval." checked={form.reopenOnDrift} onChange={flip('reopenOnDrift')} />
        </Card>
        <Card title="Readiness, risk and sign-offs">
          <Switch id="precheckBlocks" title="Block approval when a required readiness check is missing" detail="Rollback plan, linked spec, and a security review for high-risk releases." checked={form.precheckBlocks} onChange={flip('precheckBlocks')} />
          <Switch id="fastLane" title="Fast lane" detail="When every readiness check is green, ping the best independent approver automatically." checked={form.fastLane} onChange={flip('fastLane')} />
          <Switch id="requirePromise" title="Approver promise for HIGH and CRITICAL releases" detail="The approver confirms they reviewed the code and rollback and have no link to the work." checked={form.requirePromise} onChange={flip('requirePromise')} />
          <Stack space="space.050">
            <Label labelFor="qLOW">Independent sign-offs needed per risk level</Label>
            <Inline space="space.150" shouldWrap>
              {field('qLOW', 'LOW', 'number')}
              {field('qMEDIUM', 'MEDIUM', 'number')}
              {field('qHIGH', 'HIGH', 'number')}
              {field('qCRITICAL', 'CRITICAL', 'number')}
            </Inline>
          </Stack>
          <Inline space="space.200" shouldWrap>
            <Field id="incidentProjectKey" label="Incident project (JSM), for outage history" value={form.incidentProjectKey} onChange={num('incidentProjectKey')} placeholder="INC" />
            <Field id="incidentLookbackDays" label="Count incidents from the last (days)" type="number" value={form.incidentLookbackDays} onChange={num('incidentLookbackDays')} />
          </Inline>
        </Card>
        <Card title="Review room" description="Approvers see exactly what they are approving. By default VaultGate only records the review.">
          <Switch id="requireReviewRoom" title="Approvers must open the Review room before approving" detail="Off by default: approvers review as they see fit, and VaultGate records it." checked={form.requireReviewRoom} onChange={flip('requireReviewRoom')} />
          <Stack space="space.050">
            <Label labelFor="rqLOW">Note reviews quicker than (seconds), per risk level</Label>
            <Inline space="space.150" shouldWrap>
              {field('rqLOW', 'LOW', 'number')}
              {field('rqMEDIUM', 'MEDIUM', 'number')}
              {field('rqHIGH', 'HIGH', 'number')}
              {field('rqCRITICAL', 'CRITICAL', 'number')}
            </Inline>
            <Subtle size="small">Only an observation for auditors, never a block. 0 = no observation.</Subtle>
          </Stack>
        </Card>
      </Stack>
    ),
    change: (
      <Stack space="space.200">
        <Card title="Change Autopilot" description="Verified standard changes skip the weekly CAB; normal changes need a CAB member among the approvers.">
          <Switch id="changeAutopilot" title="Sort releases into lanes (Change Autopilot)" detail="Add CAB members under People & access." checked={form.changeAutopilot} onChange={flip('changeAutopilot')} />
          <Stack space="space.075">
            <Label labelFor="standardChanges">Standard-change templates</Label>
            <Subtle size="small">A ticket claims a template with the label std-&lt;id&gt;. Templates can never cover HIGH or CRITICAL risk.</Subtle>
            <RowEditor
              rows={form.standardChanges}
              onChange={setRows('standardChanges')}
              addLabel="Add template"
              empty="No templates yet."
              newRow={{ id: '', name: '', maxRisk: 'LOW' }}
              columns={[
                { key: 'id', label: 'Id (label std-…)', placeholder: 'copy' },
                { key: 'name', label: 'Name', placeholder: 'Text / copy change', wide: true },
                {
                  key: 'maxRisk',
                  render: (row, set) => (
                    <Stack space="space.025">
                      <Label labelFor={`maxRisk-${row._k}`}>Max risk</Label>
                      <Select inputId={`maxRisk-${row._k}`} options={RISK_OPTIONS} value={RISK_OPTIONS.find((o) => o.value === row.maxRisk) || RISK_OPTIONS[0]} onChange={(o) => set(o?.value || 'LOW')} />
                    </Stack>
                  ),
                },
              ]}
            />
          </Stack>
        </Card>
        <Card title="Freeze calendar" description="No releases during these windows. Emergencies use the override.">
          <Stack space="space.075">
            <Label labelFor="freezeWindows">Freeze windows</Label>
            <RowEditor
              rows={form.freezeWindows}
              onChange={setRows('freezeWindows')}
              addLabel="Add window"
              empty="No freeze windows."
              newRow={{ name: '', start: '', end: '' }}
              columns={[
                { key: 'name', label: 'Name', placeholder: 'Month-end close', wide: true },
                { key: 'start', label: 'Starts (YYYY-MM-DD HH:MM, UTC)', placeholder: '2026-12-30 18:30' },
                { key: 'end', label: 'Ends (YYYY-MM-DD HH:MM, UTC)', placeholder: '2027-01-01 18:30' },
              ]}
            />
          </Stack>
          <Stack space="space.075">
            <Label labelFor="freezeMonthDays">Monthly freeze days</Label>
            <RowEditor
              rows={form.freezeMonthDays}
              onChange={setRows('freezeMonthDays')}
              addLabel="Add monthly rule"
              empty="No monthly freeze days."
              newRow={{ name: '', daysText: '' }}
              columns={[
                { key: 'name', label: 'Name', placeholder: 'Salary day', wide: true },
                { key: 'daysText', label: 'Days of the month', placeholder: '1, 30' },
              ]}
            />
          </Stack>
        </Card>
      </Stack>
    ),
    code: (
      <Stack space="space.200">
        <Card title="When code evidence is required">
          <Stack space="space.050">
            <Label labelFor="codeEvidenceMinRisk">Releases need signed code evidence from</Label>
            <Select inputId="codeEvidenceMinRisk" options={MIN_RISK_OPTIONS} value={MIN_RISK_OPTIONS.find((o) => o.value === form.codeEvidenceMinRisk) || MIN_RISK_OPTIONS[2]} onChange={(o) => setForm({ ...form, codeEvidenceMinRisk: o?.value || 'HIGH' })} />
            <Subtle size="small">Changes to protected code paths always need it.</Subtle>
          </Stack>
        </Card>
        <Card title="Code identity map" description="Link code-hosting logins and emails to Jira users. An unlinked author or reviewer can't be proven independent.">
          <RowEditor
            rows={form.codeIdentities}
            onChange={setRows('codeIdentities')}
            addLabel="Add person"
            empty="Nobody linked yet."
            newRow={{ accountId: '', name: '', idsText: '' }}
            columns={[
              {
                key: 'accountId',
                render: (row, set) => (
                  <UserPicker key={`id-${row._k}-${loadSeq}`} name={`acct-${row._k}`} label="Jira user" defaultValue={row.accountId || undefined} onChange={(u) => set(u?.id || '')} />
                ),
              },
              { key: 'idsText', label: 'Code identities (comma separated)', placeholder: 'github:priya-dev, email:priya@bank.example', wide: true },
            ]}
          />
        </Card>
        {codeIntakeView}
      </Stack>
    ),
    people: (
      <Stack space="space.200">
        <Card title="People with special roles">
          {people('cabMembers', 'Change Advisory Board (CAB) members', 'One must sign every NORMAL change when Change Autopilot is on.')}
          {people('securityApprovers', 'Security approvers', 'One is needed for CRITICAL releases.')}
          {people('complianceApprovers', 'Compliance approvers', 'One is needed for CRITICAL releases.')}
          {people('contractors', 'Contractors and vendors', 'They can never approve.')}
          {people('seniorLeads', 'Senior full-time leads', 'One must co-sign contractor work on sensitive code.')}
        </Card>
        {accessView}
      </Stack>
    ),
    emergency: (
      <Stack space="space.200">
        <Card title="Emergency override (break-glass)" description="For real outages. Always needs a reason, creates a review ticket and is recorded forever.">
          <Switch id="breakGlassEnabled" title="Allow emergency overrides" detail="A typed reason or an incident ticket is required." checked={form.breakGlassEnabled} onChange={flip('breakGlassEnabled')} />
          <Switch id="breakGlassOutOfHoursOnly" title="Only outside business hours" checked={form.breakGlassOutOfHoursOnly} onChange={flip('breakGlassOutOfHoursOnly')} />
          <Inline space="space.200" shouldWrap>
            {field('bhStart', 'Business hours start (0–23)', 'number')}
            {field('bhEnd', 'Business hours end (1–24)', 'number')}
            {field('utcOffsetMinutes', 'Timezone offset from UTC (minutes)', 'number')}
          </Inline>
          <Inline space="space.200" shouldWrap>
            <Field id="breakGlassReviewHours" label="Review deadline (hours)" type="number" value={form.breakGlassReviewHours} onChange={num('breakGlassReviewHours')} />
            <Field id="reviewProjectKey" label="Project for review tickets" value={form.reviewProjectKey} onChange={num('reviewProjectKey')} help="Empty = same project as the release." />
          </Inline>
        </Card>
      </Stack>
    ),
    audit: (
      <Stack space="space.200">
        <Card title="Audit Room" description="Where VaultGate publishes the scorecard, CAB agendas and audit responses.">
          <Stack space="space.050">
            <Label labelFor="auditSpaceKey">Confluence space</Label>
            {spaceOptions.length
              ? <Select inputId="auditSpaceKey" options={spaceOptions} value={spaceOptions.find((o) => o.value === form.auditSpaceKey) || null} placeholder="Choose a space" onChange={(o) => setForm({ ...form, auditSpaceKey: o?.value || '' })} />
              : <Textfield id="auditSpaceKey" value={String(form.auditSpaceKey ?? '')} placeholder="Space key, e.g. AUD" onChange={num('auditSpaceKey')} />}
          </Stack>
          <Switch id="weeklySummary" title="Weekly risk summary page" detail="Every Monday, a plain-English summary of last week in the Audit Room space." checked={form.weeklySummary} onChange={flip('weeklySummary')} />
          <Field id="rulePageIds" label="Rule pages to watch (Confluence page ids, comma separated)" value={form.rulePageIds} onChange={num('rulePageIds')} help="When one changes, the rule change radar raises an alert." />
          <Field id="accessInactiveDays" label="Access cleanup: flag people with no work for (days)" type="number" value={form.accessInactiveDays} onChange={num('accessInactiveDays')} />
        </Card>
      </Stack>
    ),
    advanced: (
      <Stack space="space.200">
        <Card title="Safety switches">
          <Switch id="requireSecondAdmin" title="Settings changes need a second Jira admin" detail="Recommended. Every change is also recorded in the receipt chain." checked={form.requireSecondAdmin} onChange={flip('requireSecondAdmin')} />
          <Switch id="watchOnly" title="Watch-only mode" detail="Record what would be blocked, but don't block yet. For a safe trial." checked={form.watchOnly} onChange={flip('watchOnly')} />
          <Switch id="demoMode" title="Demo mode" detail="Shows tamper and restore buttons on the receipt chain." checked={form.demoMode} onChange={flip('demoMode')} />
        </Card>
        <Card title="Detection details">
          <Inline space="space.200" shouldWrap>
            <Field id="rubberStampSeconds" label="Flag approvals faster than (seconds)" type="number" value={form.rubberStampSeconds} onChange={num('rubberStampSeconds')} />
            <Field id="buddyMinApprovals" label="Buddy ring: approvals each way" type="number" value={form.buddyMinApprovals} onChange={num('buddyMinApprovals')} />
            <Field id="buddyWindowDays" label="Buddy ring: look back (days)" type="number" value={form.buddyWindowDays} onChange={num('buddyWindowDays')} />
          </Inline>
          <Field id="ignoredFields" label={'Ticket fields that don\'t count as "editing the work" (comma separated)'} value={form.ignoredFields} onChange={num('ignoredFields')} />
        </Card>
        <Card title="Lists (advanced, JSON)" description="Rarely changed. If any list is not valid JSON, saving stops and nothing is changed.">
          {jsonBox('riskAreas', 'Banking risk areas (name, keywords, weight)')}
          {jsonBox('protectedPaths', 'Protected code paths (pattern, rule, minRisk)')}
          {jsonBox('agentOwners', 'AI agents and their human owners (agentId, ownerId, name)', '[{"agentId":"557058:...","ownerId":"712020:...","name":"Rovo Dev"}]')}
        </Card>
      </Stack>
    ),
  };

  const SETTINGS_TABS = [
    { id: 'rules', label: 'Rules' },
    { id: 'change', label: 'Change control' },
    { id: 'code', label: 'Code evidence' },
    { id: 'people', label: 'People & access' },
    { id: 'emergency', label: 'Emergency' },
    { id: 'audit', label: 'Audit & reports' },
    { id: 'advanced', label: 'Advanced' },
  ];

  const settingsView = (
    <Stack space="space.200">
      <Box xcss={statusCard.neutral}>
        <Stack space="space.075">
          <Inline space="space.100" alignBlock="center">
            <Icon glyph="lock" label="" size="small" color="color.icon.subtle" />
            <Text weight="semibold">Hard locks: these can never be switched off</Text>
          </Inline>
          {(data.hardLocks || []).map((l) => (
            <Text key={l.id} size="small">{`${l.title}: ${l.detail}`}</Text>
          ))}
        </Stack>
      </Box>
      <SubTabs tabs={SETTINGS_TABS} active={settingsTab} onSelect={setSettingsTab} />
      {settingsViews[settingsTab]}
      <Box xcss={statusCard.info}>
        <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
          <Stack space="space.025">
            <Text weight="semibold">Save settings</Text>
            <Subtle size="small">{data.config.requireSecondAdmin ? 'Your changes become a proposal. A different Jira admin must approve them, and the change is recorded in the receipt chain.' : 'Changes apply at once and are recorded in the receipt chain.'}</Subtle>
          </Stack>
          <Inline space="space.100" alignBlock="center">
            {saved && <Lozenge appearance="success">{savedMsg || 'Saved'}</Lozenge>}
            <LoadingButton appearance="primary" isLoading={saving} onClick={save}>{data.config.requireSecondAdmin ? 'Propose changes' : 'Save changes'}</LoadingButton>
          </Inline>
        </Inline>
      </Box>
    </Stack>
  );

  /* =========================== navigation =========================== */

  const AREAS = [
    { id: 'home', label: 'Home', badge: home.setupProgress.todo ? home.setupProgress.todo : undefined, badgeAppearance: 'removed' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'change', label: 'Change control' },
    { id: 'audit', label: 'Audit' },
    { id: 'settings', label: 'Settings' },
  ];
  const APPROVAL_TABS = [{ id: 'chain', label: 'Receipt chain' }, { id: 'selftest', label: 'Control self-test' }, { id: 'patterns', label: 'Patterns' }, { id: 'board', label: 'Risk board' }];

  /* Chain anchor: an independent copy of the chain head in Confluence. */
  const anchorView = (
    <Card
      title="Confluence anchor"
      extra={data.anchor ? <Lozenge appearance={data.anchor.ok ? 'success' : 'removed'} isBold>{data.anchor.ok ? 'Matches' : 'Mismatch'}</Lozenge> : <Lozenge>Not anchored yet</Lozenge>}
      description="VaultGate writes the head of the receipt chain to a Confluence page every week. Confluence keeps every version, so even someone with access to VaultGate's own storage could not rebuild the chain without it showing here."
    >
      {data.anchor && <Text>{data.anchor.ok ? `Receipt #${data.anchor.seq} matches the Confluence anchor (${when(data.anchor.at)}).` : data.anchor.reason}</Text>}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <LoadingButton isLoading={busy === 'anchor'} isDisabled={!data.config.auditSpaceKey}
          onClick={() => run('anchor', async () => { setAnchorResult(await invoke('anchorNow')); load(); })}>Anchor now</LoadingButton>
        {data.anchor?.url && <Link href={data.anchor.url} openNewTab>Open the anchor page</Link>}
        {!data.config.auditSpaceKey && <Subtle size="small">Set the Audit Room space in Settings first.</Subtle>}
      </Inline>
      {anchorResult && !anchorResult.ok && <SectionMessage appearance="error"><Text>{anchorResult.error}</Text></SectionMessage>}
    </Card>
  );

  /* Control self-test: attack scenarios run against the real rules. */
  const lastRun = selfTest || (data.lastSelfTest ? { ...data.lastSelfTest, fromHistory: true } : null);
  const selfTestView = (
    <Stack space="space.200">
      <Card
        title="Control self-test"
        description="Runs VaultGate's real decision rules against built-in attack attempts, using made-up data only. Nothing real is read or changed. Every attack must be blocked, and the control case must be allowed. Each run is recorded in the receipt chain as dated proof."
        extra={lastRun ? <Lozenge appearance={lastRun.passed === lastRun.total ? 'success' : 'removed'} isBold>{`${lastRun.passed} of ${lastRun.total} passed`}</Lozenge> : undefined}
      >
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <LoadingButton appearance="primary" isLoading={busy === 'selftest'} onClick={() => run('selftest', async () => { setSelfTest(await invoke('runSelfTest')); })}>Run self-test</LoadingButton>
          {lastRun && <Subtle size="small">{`Last run ${when(lastRun.at)} · recorded as #${lastRun.seq || lastRun.receipt}`}</Subtle>}
        </Inline>
      </Card>
      {lastRun && (
        <Card title="Results">
          <RowList
            items={(lastRun.results || []).map((r) => ({ ...r, key: r.id }))}
            render={(r) => (
              <Inline space="space.150" alignBlock="center" spread="space-between" shouldWrap>
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <StatusIcon status={r.pass ? 'done' : 'todo'} />
                  <Code>{r.control}</Code>
                  <Text>{r.title || r.id}</Text>
                </Inline>
                <Lozenge appearance={r.pass ? (r.outcome === 'ALLOWED' ? 'inprogress' : 'success') : 'removed'} isBold>{r.pass ? (r.outcome === 'BLOCKED' ? 'Blocked' : 'Allowed (expected)') : `Unexpected: ${r.outcome}`}</Lozenge>
              </Inline>
            )}
          />
          <Subtle size="small">{data.controls?.note}</Subtle>
        </Card>
      )}
    </Stack>
  );
  const CHANGE_TABS = [{ id: 'autopilot', label: 'Change Autopilot' }, { id: 'replay', label: 'Replay scan' }, { id: 'radar', label: 'Rule change radar' }];
  const AUDIT_TABS = [{ id: 'room', label: 'Audit Room' }, { id: 'auditor', label: 'Auditor Autopilot' }, { id: 'sample', label: 'Auditor sample' }];

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Icon glyph="shield" label="" size="medium" color="color.icon.brand" />
        <Heading as="h2" size="medium">VaultGate</Heading>
        <Lozenge appearance="new">Runs on Atlassian</Lozenge>
        {data.config.watchOnly && <Lozenge appearance="moved" isBold>Watch-only mode</Lozenge>}
      </Inline>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}

      {/* F17: pending settings change */}
      {data.proposal && (() => {
        const mine = data.proposal.proposedBy === data.viewerId;
        const approvers = (data.knownAdmins || []).filter((id) => id !== data.proposal.proposedBy);
        return (
          <SectionMessage appearance="information" title={`Settings change waiting for approval: ${data.proposal.label}`}>
            <Stack space="space.150">
              <Inline space="space.050" alignBlock="center" shouldWrap>
                <Subtle size="small">Proposed by</Subtle><User accountId={data.proposal.proposedBy} /><Subtle size="small">{`· ${when(data.proposal.at)}`}</Subtle>
              </Inline>
              {data.proposal.items ? <ProposalChanges items={data.proposal.items} /> : (data.proposal.text || []).map((t, i) => <Text key={i}>{`• ${t}`}</Text>)}
              <Inline space="space.050" alignBlock="center" shouldWrap>
                <Subtle size="small">Can approve:</Subtle>
                {approvers.map((id) => <User key={id} accountId={id} />)}
                <Subtle size="small">{approvers.length ? 'or any other Jira admin' : 'any other Jira admin'}</Subtle>
              </Inline>
              {mine
                ? (
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Text>Another Jira admin must approve this change.</Text>
                    <LoadingButton isLoading={busy === 'reject'} onClick={() => run('reject', async () => { await invoke('rejectSettings', { id: data.proposal.id }); load(); })}>Withdraw</LoadingButton>
                  </Inline>
                )
                : (
                  <Inline space="space.100">
                    <LoadingButton appearance="primary" isLoading={busy === 'approve'}
                      onClick={() => run('approve', async () => { await invoke('approveSettings', { id: data.proposal.id }); load(); })}>Approve change</LoadingButton>
                    <LoadingButton isLoading={busy === 'reject'} onClick={() => run('reject', async () => { await invoke('rejectSettings', { id: data.proposal.id }); load(); })}>Reject</LoadingButton>
                  </Inline>
                )}
            </Stack>
          </SectionMessage>
        );
      })()}

      <TabBar tabs={AREAS} active={area} onSelect={setArea} />

      {area === 'home' && homeView}
      {area === 'approvals' && (
        <Stack space="space.200">
          <SubTabs tabs={APPROVAL_TABS} active={approvalsTab} onSelect={setApprovalsTab} />
          {approvalsTab === 'chain' && anchorView}
          {approvalsTab === 'chain' && receiptChainView}
          {approvalsTab === 'selftest' && selfTestView}
          {approvalsTab === 'patterns' && patternsView}
          {approvalsTab === 'board' && boardView}
        </Stack>
      )}
      {area === 'change' && (
        <Stack space="space.200">
          <SubTabs tabs={CHANGE_TABS} active={changeTab} onSelect={setChangeTab} />
          {changeTab === 'autopilot' && changeAutopilotView}
          {changeTab === 'replay' && replayView}
          {changeTab === 'radar' && radarView}
        </Stack>
      )}
      {area === 'audit' && (
        <Stack space="space.200">
          <SubTabs tabs={AUDIT_TABS} active={auditTab} onSelect={setAuditTab} />
          {auditTab === 'room' && auditRoomView}
          {auditTab === 'auditor' && auditorAutopilotView}
          {auditTab === 'sample' && sampleView}
        </Stack>
      )}
      {area === 'settings' && settingsView}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Admin />
  </React.StrictMode>,
);
