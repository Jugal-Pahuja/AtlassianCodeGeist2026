/**
 * Shared building blocks for VaultGate screens (UI Kit only).
 *
 * Every colour, space and radius is an Atlassian design token, so screens
 * match Jira's own look and work in dark mode. Used by the admin page; the
 * issue panel has the same visual language.
 */
import React from 'react';
import {
  Box, Inline, Stack, Text, Heading, Badge, Pressable, Toggle, Label, Textfield, Button, Icon, xcss,
} from '@forge/react';

/* ================================ styles ================================ */

export const cardBase = {
  backgroundColor: 'elevation.surface',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'radius.large',
  padding: 'space.200',
};
export const card = xcss(cardBase);

export const statusCard = {
  danger: xcss({ ...cardBase, backgroundColor: 'color.background.danger', borderColor: 'color.border.danger' }),
  warning: xcss({ ...cardBase, backgroundColor: 'color.background.warning', borderColor: 'color.border.warning' }),
  success: xcss({ ...cardBase, backgroundColor: 'color.background.success', borderColor: 'color.border.success' }),
  info: xcss({ ...cardBase, backgroundColor: 'color.background.information', borderColor: 'color.border.information' }),
  neutral: xcss({ ...cardBase, backgroundColor: 'color.background.neutral', borderColor: 'color.border' }),
};

const tileStyle = xcss({ ...cardBase, flexGrow: 1, minWidth: '150px' });
const tileBad = xcss({ ...cardBase, flexGrow: 1, minWidth: '150px', borderColor: 'color.border.danger' });

const listRow = xcss({ paddingBlock: 'space.150', borderBottomWidth: 'border.width', borderBottomStyle: 'solid', borderBottomColor: 'color.border' });
const listRowLast = xcss({ paddingBlock: 'space.150' });

// Main area tabs: grey baseline, blue underline on the active one.
const tabBar = xcss({ borderBottomWidth: 'border.width', borderBottomStyle: 'solid', borderBottomColor: 'color.border' });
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
  idle: xcss({ ...tabBase, borderBottomColor: 'color.border.disabled', ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered' } }),
};

// Second-level tabs inside an area: small pills.
const pillBase = { paddingBlock: 'space.050', paddingInline: 'space.150', borderRadius: 'radius.full' };
const pillStyle = {
  active: xcss({ ...pillBase, backgroundColor: 'color.background.selected' }),
  idle: xcss({ ...pillBase, backgroundColor: 'color.background.neutral.subtle', ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered' } }),
};

const fieldCol = xcss({ minWidth: '160px' });
const fieldColWide = xcss({ minWidth: '260px', flexGrow: 1 });

/* =============================== components =============================== */

/** Grey secondary text. */
export const Subtle = ({ children, size = 'medium' }) => <Text size={size} color="color.text.subtle">{children}</Text>;

/** Heading at the top of a card, with optional content on the right. */
export const CardTitle = ({ children, extra }) => (
  <Inline space="space.100" alignBlock="center" spread="space-between">
    <Heading as="h4" size="xsmall">{children}</Heading>
    {extra}
  </Inline>
);

/** A titled card. */
export const Card = ({ title, extra, description, children }) => (
  <Box xcss={card}>
    <Stack space="space.150">
      {title && <CardTitle extra={extra}>{title}</CardTitle>}
      {description && <Subtle>{description}</Subtle>}
      {children}
    </Stack>
  </Box>
);

/** Rows with a thin divider between them. */
export const RowList = ({ items, render, empty }) => {
  if (!items.length) return empty || null;
  return (
    <Stack>
      {items.map((item, i) => (
        <Box key={item.key || i} xcss={i === items.length - 1 ? listRowLast : listRow}>{render(item)}</Box>
      ))}
    </Stack>
  );
};

/** Main tab bar: [{ id, label, badge? }]. */
export const TabBar = ({ tabs, active, onSelect }) => (
  <Box xcss={tabBar}>
    <Inline space="space.050" shouldWrap>
      {tabs.map((t) => (
        <Pressable key={t.id} xcss={t.id === active ? tabStyle.active : tabStyle.idle} onClick={() => onSelect(t.id)}>
          <Inline space="space.075" alignBlock="center">
            <Text weight={t.id === active ? 'semibold' : 'medium'} color={t.id === active ? 'color.text.selected' : 'color.text.subtle'}>{t.label}</Text>
            {t.badge !== undefined && <Badge appearance={t.id === active ? 'primary' : t.badgeAppearance || 'default'}>{t.badge}</Badge>}
          </Inline>
        </Pressable>
      ))}
    </Inline>
  </Box>
);

/** Second-level tabs (pills) inside an area. */
export const SubTabs = ({ tabs, active, onSelect }) => (
  <Inline space="space.075" shouldWrap>
    {tabs.map((t) => (
      <Pressable key={t.id} xcss={t.id === active ? pillStyle.active : pillStyle.idle} onClick={() => onSelect(t.id)}>
        <Text size="small" weight={t.id === active ? 'semibold' : 'regular'} color={t.id === active ? 'color.text.selected' : 'color.text.subtle'}>{t.label}</Text>
      </Pressable>
    ))}
  </Inline>
);

/** A headline number. */
export const Tile = ({ value, label, bad }) => (
  <Box xcss={bad ? tileBad : tileStyle}>
    <Stack space="space.050">
      <Inline space="space.075" alignBlock="center">
        {bad && <Icon glyph="warning" label="" size="medium" color="color.icon.danger" />}
        <Heading as="h3" size="large">{value}</Heading>
      </Inline>
      <Subtle size="small">{label}</Subtle>
    </Stack>
  </Box>
);

/**
 * A switch with a VISIBLE name and an explanation. (The UI Kit Toggle's own
 * label is only read by screen readers, so we show the text ourselves.)
 */
export const Switch = ({ id, title, detail, checked, onChange, disabled }) => (
  <Inline space="space.150" alignBlock="start">
    <Toggle id={id} label={title} isChecked={Boolean(checked)} isDisabled={disabled} onChange={onChange} />
    <Stack space="space.025">
      <Label labelFor={id}>{title}</Label>
      {detail && <Subtle size="small">{detail}</Subtle>}
    </Stack>
  </Inline>
);

/** A labelled text field with optional help text. */
export const Field = ({ id, label, value, onChange, type, help, placeholder }) => (
  <Stack space="space.050">
    <Label labelFor={id}>{label}</Label>
    <Textfield id={id} type={type} value={String(value ?? '')} placeholder={placeholder} onChange={onChange} />
    {help && <Subtle size="small">{help}</Subtle>}
  </Stack>
);

import { rowKey } from './settingsRows.js';

export { rowKey };

/**
 * Editable list of rows (replaces JSON text boxes).
 * columns: [{ key, label, placeholder?, wide?, render?(row, set) }]
 */
export const RowEditor = ({ rows, onChange, columns, addLabel, empty, newRow }) => {
  const update = (k, key, value) => onChange(rows.map((r) => (r._k === k ? { ...r, [key]: value } : r)));
  return (
    <Stack space="space.100">
      {!rows.length && <Subtle>{empty}</Subtle>}
      {rows.map((row) => (
        <Inline key={row._k} space="space.100" alignBlock="end" shouldWrap>
          {columns.map((c) => (
            <Box key={c.key} xcss={c.wide ? fieldColWide : fieldCol}>
              {c.render
                ? c.render(row, (value) => update(row._k, c.key, value))
                : (
                  <Stack space="space.025">
                    <Label labelFor={`${c.key}-${row._k}`}>{c.label}</Label>
                    <Textfield id={`${c.key}-${row._k}`} value={String(row[c.key] ?? '')} placeholder={c.placeholder} onChange={(e) => update(row._k, c.key, e.target.value)} />
                  </Stack>
                )}
            </Box>
          ))}
          <Button appearance="subtle" onClick={() => onChange(rows.filter((r) => r._k !== row._k))}>Remove</Button>
        </Inline>
      ))}
      <Inline>
        <Button onClick={() => onChange([...rows, { _k: rowKey(), ...(newRow || {}) }])}>{addLabel}</Button>
      </Inline>
    </Stack>
  );
};

/** Status icon for setup items and activity. */
export const StatusIcon = ({ status }) => {
  const look = {
    done: ['check-circle', 'color.icon.success'],
    todo: ['cross-circle', 'color.icon.danger'],
    optional: ['info', 'color.icon.subtle'],
    approved: ['check-circle', 'color.icon.success'],
    blocked: ['cross-circle', 'color.icon.danger'],
    bypass: ['warning', 'color.icon.warning'],
  }[status] || ['info', 'color.icon.subtle'];
  return <Icon glyph={look[0]} label="" size="small" color={look[1]} />;
};
