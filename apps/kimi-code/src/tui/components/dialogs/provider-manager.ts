import type { ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import {
  getOpenPlatformById,
  isOpenPlatformId,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/open-platform';
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { pageView, type PageView } from '#/tui/utils/paging';

import {
  blankRow,
  choiceLine,
  ElementDialog,
  indented,
  listView,
  multiLine,
  PointerPressTracker,
  revealRow,
  RULED_FRAME_STYLE,
  showChoice,
  showText,
  singleLine,
  span,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
import { KeyHints } from './key-hints';
import { providerDisplayName } from './model-selector';

interface ConfirmState {
  readonly label: string;
  readonly providerIds: readonly string[];
}

interface KeyRow {
  readonly kind: 'key';
  readonly id: string;
  readonly providerId: string;
  readonly keyId: string;
  readonly label: string;
  readonly preview: string;
  readonly isActive: boolean;
  readonly proxyUrl?: string;
}

export interface ProviderManagerOptions {
  readonly providers: Record<string, ProviderConfig>;
  readonly activeProviderId?: string;
  readonly onAdd: () => void;
  readonly onDeleteSource: (providerIds: readonly string[]) => void;
  readonly onAddKey: (providerId: string) => void;
  readonly onRemoveKey: (providerId: string, keyId: string) => void;
  readonly onSetActiveKey: (providerId: string, keyId: string) => void;
  readonly onSetProxyUrl: (providerId: string) => void;
  readonly onToggleRotation: (providerId: string) => void;
  readonly onClose: () => void;
}

interface SourceRow {
  readonly kind: 'source';
  readonly id: string;
  readonly label: string;
  readonly providerIds: readonly string[];
  readonly hasActive: boolean;
  readonly baseUrl?: string;
  readonly rotateKeys?: boolean;
  readonly keyRows: readonly KeyRow[];
}

interface AddRow {
  readonly kind: 'add';
  readonly id: '__add__';
  readonly label: string;
}

type Row = SourceRow | AddRow | KeyRow;

const ADD_ROW_LABEL = '[ Add New Platform ]';
const PAGE_SIZE = 8;
const HEADER_HINT = '↑↓ navigate · D delete · A add key · S set active · R rotate keys · P proxy · Esc cancel';
const NO_PROVIDERS = 'No providers configured.';

function buildRows(opts: ProviderManagerOptions): readonly Row[] {
  const rows: Row[] = [];

  const customRegistryIndex = new Map<string, number>();
  const sourceRows: SourceRow[] = [];

  for (const [id, cfg] of Object.entries(opts.providers)) {
    if (id === DEFAULT_OAUTH_PROVIDER_NAME) continue;

    const isActive = id === opts.activeProviderId;

    if (isOpenPlatformId(id)) {
      const platform = getOpenPlatformById(id);
      sourceRows.push({
        kind: 'source',
        id: `open:${id}`,
        label: platform?.name ?? id,
        providerIds: [id],
        hasActive: isActive,
        keyRows: [],
      });
      continue;
    }

    const baseUrl =
      typeof cfg === 'object' && cfg !== null && 'baseUrl' in cfg && typeof cfg.baseUrl === 'string'
        ? cfg.baseUrl
        : undefined;

    const registryId = cfg.registry;
    if (registryId !== undefined && registryId.length > 0) {
      const existingIdx = customRegistryIndex.get(registryId);
      if (existingIdx !== undefined) {
        const existing = sourceRows[existingIdx];
        if (existing !== undefined && existing.kind === 'source') {
          sourceRows[existingIdx] = {
            kind: 'source',
            id: existing.id,
            label: existing.label,
            providerIds: [...existing.providerIds, id],
            hasActive: existing.hasActive || isActive,
            baseUrl: existing.baseUrl,
            rotateKeys: existing.rotateKeys,
            keyRows: existing.keyRows,
          };
        }
        continue;
      }
      customRegistryIndex.set(registryId, sourceRows.length);
      sourceRows.push({
        kind: 'source',
        id: `custom:${registryId}`,
        label: registryId,
        providerIds: [id],
        hasActive: isActive,
        baseUrl,
        keyRows: [],
      });
      continue;
    }

    const keyRows = buildKeyRows(id, cfg as ProviderConfig);

    sourceRows.push({
      kind: 'source',
      id: `provider:${id}`,
      label: providerDisplayName(id, opts.providers),
      providerIds: [id],
      hasActive: isActive,
      baseUrl,
      rotateKeys: cfg.rotateKeys === true,
      keyRows,
    });
  }

  for (const source of sourceRows) {
    rows.push(source);
    for (const keyRow of source.keyRows) {
      rows.push(keyRow);
    }
  }

  rows.push({ kind: 'add', id: '__add__', label: ADD_ROW_LABEL });
  return rows;
}

function buildKeyRows(providerId: string, provider: ProviderConfig): readonly KeyRow[] {
  const apiKeys = provider.apiKeys;
  if (!apiKeys || Object.keys(apiKeys).length === 0) return [];

  const activeKeyId = provider.activeApiKeyId;
  return Object.entries(apiKeys).map(([keyId, keyInfo]) => ({
    kind: 'key' as const,
    id: `${providerId}:${keyId}`,
    providerId,
    keyId,
    label: keyInfo.name,
    preview: maskApiKey(keyInfo.key),
    isActive: keyId === activeKeyId,
    proxyUrl: keyInfo.proxyUrl,
  }));
}

function maskApiKey(key: string): string {
  if (key.length <= 12) return '*'.repeat(key.length);
  return `${key.slice(0, 8)}...${key.slice(-4)}`;
}

function proxyHost(proxyUrl: string): string {
  try {
    const host = new URL(proxyUrl).host;
    if (host.length > 0) return host;
  } catch {}
  const withoutScheme = proxyUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const withoutUserinfo = withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1);
  return withoutUserinfo.split('/')[0] ?? withoutUserinfo;
}

interface KeyDetailElements {
  readonly pointer: Span;
  readonly label: Span;
  readonly preview: Span;
}

interface RowElements {
  readonly row: Row;
  readonly element: Box;
  readonly pointer: Span;
  readonly label: Span;
  readonly keyDetail?: KeyDetailElements;
  index: number;
}

interface ManagerElements {
  readonly root: Box;
  readonly rows: Box;
  readonly confirmRow: Box;
  readonly confirm: TextBlock;
  readonly pageRow: Box;
  readonly pageNote: TextBlock;
  shown: RowElements[];
}

export class ProviderManagerComponent extends ElementDialog<ManagerElements> {
  private opts: ProviderManagerOptions;
  private rows: readonly Row[];
  private selectedIndex: number;
  private confirm: ConfirmState | undefined;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  constructor(opts: ProviderManagerOptions) {
    super();
    this.opts = opts;
    this.rows = buildRows(opts);
    const activeIdx = opts.activeProviderId
      ? this.rows.findIndex(
          (row) => row.kind === 'source' && row.providerIds.includes(opts.activeProviderId ?? ''),
        )
      : -1;
    this.selectedIndex = Math.max(activeIdx, 0);
    this.confirm = undefined;
  }

  setOptions(next: ProviderManagerOptions): void {
    const previousSelected = this.rows[this.selectedIndex];
    const previousSelectedId = previousSelected?.id;
    const previousFirstProviderId =
      previousSelected?.kind === 'source' ? previousSelected.providerIds[0] : undefined;

    this.opts = next;
    this.rows = buildRows(next);
    this.confirm = undefined;

    let newIdx = -1;
    if (previousSelectedId !== undefined) {
      newIdx = this.rows.findIndex((row) => row.id === previousSelectedId);
    }
    if (newIdx < 0 && previousFirstProviderId !== undefined) {
      newIdx = this.rows.findIndex(
        (row) => row.kind === 'source' && row.providerIds.includes(previousFirstProviderId),
      );
    }
    if (newIdx < 0) {
      newIdx = Math.min(this.selectedIndex, Math.max(0, this.rows.length - 1));
    }
    this.selectedIndex = newIdx;
    this.invalidate();
    this.updateElements();
  }

  private page(): PageView {
    return pageView(this.rows.length, this.selectedIndex, PAGE_SIZE);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true) return undefined;
    return this.focused ? undefined : focusOnUnfocusedMouse(event);
  }

  protected applyInput(data: string): void {
    if (this.confirm !== undefined) {
      this.handleConfirmInput(data);
      return;
    }

    if (matchesKey(data, Key.escape)) {
      this.opts.onClose();
      return;
    }

    const rows = this.rows;

    if (matchesKey(data, Key.up)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + 1);
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.left) || matchesKey(data, Key.pageUp)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - PAGE_SIZE);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.right) || matchesKey(data, Key.pageDown)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + PAGE_SIZE);
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = rows[this.selectedIndex];
      if (selected?.kind === 'add') {
        this.opts.onAdd();
      }
      return;
    }

    const ch = printableChar(data);
    const selected = rows[this.selectedIndex];

    if (selected?.kind === 'key') {
      if (ch === 'a' || ch === 'A') {
        this.opts.onAddKey(selected.providerId);
        return;
      }
      if (ch === 's' || ch === 'S') {
        this.opts.onSetActiveKey(selected.providerId, selected.keyId);
        return;
      }
      if (ch === 'd' || ch === 'D') {
        this.armDeleteKeyConfirm(selected);
        return;
      }
    }

    if (selected?.kind === 'source') {
      if ((ch === 'a' || ch === 'A') && selected.providerIds.length === 1) {
        const providerId = selected.providerIds[0];
        if (providerId) this.opts.onAddKey(providerId);
        return;
      }
      if ((ch === 'p' || ch === 'P') && selected.providerIds.length === 1) {
        const providerId = selected.providerIds[0];
        if (providerId) this.opts.onSetProxyUrl(providerId);
        return;
      }
      if ((ch === 'r' || ch === 'R') && selected.providerIds.length === 1) {
        const providerId = selected.providerIds[0];
        if (providerId) this.opts.onToggleRotation(providerId);
        return;
      }
      if (ch === 'd' || ch === 'D') {
        this.armDeleteProviderConfirm(selected);
        return;
      }
    }
  }

  private armDeleteProviderConfirm(selected: SourceRow): void {
    const prompt =
      selected.providerIds.length === 1
        ? `Delete platform "${selected.label}"?`
        : `Delete platform "${selected.label}" and all ${String(selected.providerIds.length)} providers?`;
    this.confirm = {
      label: prompt,
      providerIds: selected.providerIds,
    };
    this.invalidate();
  }

  private armDeleteKeyConfirm(selected: KeyRow): void {
    const prompt = `Delete API key "${selected.label}" from provider "${selected.providerId}"?`;
    this.confirm = {
      label: prompt,
      providerIds: [`${selected.providerId}:${selected.keyId}`],
    };
    this.invalidate();
  }

  private handleConfirmInput(data: string): void {
    const k = printableChar(data);
    if (matchesKey(data, Key.escape) || k === 'n' || k === 'N') {
      this.confirm = undefined;
      this.invalidate();
      return;
    }
    if (k === 'y' || k === 'Y') {
      const confirm = this.confirm;
      this.confirm = undefined;
      this.invalidate();
      if (confirm === undefined) return;
      const firstId = confirm.providerIds[0];
      if (!firstId) return;
      if (firstId.includes(':')) {
        const parts = firstId.split(':', 2);
        const providerId = parts[0];
        const keyId = parts[1];
        if (providerId && keyId) {
          this.opts.onRemoveKey(providerId, keyId);
        }
      } else {
        this.opts.onDeleteSource(confirm.providerIds);
      }
      return;
    }
  }

  render(width: number): string[] {
    const lines: string[] = [];

    const border = currentTheme.fg('primary', '─'.repeat(width));
    lines.push(border);
    lines.push(currentTheme.boldFg('primary', ' Providers'));
    lines.push(currentTheme.fg('textMuted', ' ' + HEADER_HINT));
    lines.push('');

    const rows = this.rows;
    if (rows.length === 0) {
      lines.push(currentTheme.fg('textMuted', `  ${NO_PROVIDERS}`));
    } else {
      const view = this.page();
      for (let i = view.start; i < view.end; i++) {
        const row = rows[i];
        if (row === undefined) continue;
        for (const line of renderRow(row, { isSelected: i === this.selectedIndex, width })) {
          lines.push(line);
        }
      }
    }

    lines.push('');

    if (this.confirm !== undefined) {
      lines.push(this.renderConfirmLine(width));
    } else {
      const pageNote = this.pageNote();
      if (pageNote !== undefined) {
        lines.push(currentTheme.fg('textMuted', ` ${pageNote}`));
      }
    }

    lines.push(border);
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderConfirmLine(width: number): string {
    const styled = currentTheme.boldFg('warning', `  ${this.confirmText()}`);
    return truncateToWidth(styled, width, '…');
  }

  private confirmText(): string {
    return `${this.confirm?.label ?? ''} [y/N]`;
  }

  private pageNote(): string | undefined {
    const view = this.page();
    return view.pageCount > 1 ? `Page ${String(view.page + 1)}/${String(view.pageCount)}` : undefined;
  }

  protected createElements(): ManagerElements {
    const confirm = multiLine('', { color: themeColor('warning'), bold: true });
    const pageNote = singleLine('', { color: themeColor('textMuted') });
    const elements: ManagerElements = {
      root: scrollingFrame(RULED_FRAME_STYLE),
      rows: listView(),
      confirmRow: indented(2, confirm),
      confirm,
      pageRow: indented(1, pageNote),
      pageNote,
      shown: [],
    };
    this.press.watch(elements.root);
    elements.root.append(
      indented(1, singleLine('Providers', { color: themeColor('primary'), bold: true })),
      new KeyHints('textMuted', { paddingLeft: 1 }, HEADER_HINT).element,
      blankRow(),
      elements.rows,
      blankRow(),
      elements.confirmRow,
      elements.pageRow,
    );
    return elements;
  }

  protected syncElements(elements: ManagerElements): void {
    const view = this.page();
    const shown = this.rows.slice(view.start, view.end);
    if (elements.shown.length !== shown.length || elements.shown.some((row, offset) => row.row !== shown[offset])) {
      elements.shown = shown.map((item) => {
        const created = rowElements(item);
        this.press.bind(created.element, {
          active: () => this.focused && this.confirm === undefined,
          shownAt: this.shownAt,
          select: () => {
            if (this.selectedIndex !== created.index) {
              this.selectedIndex = created.index;
              this.updateElements();
            }
          },
          activate: () => {
            if (this.rows[created.index]?.kind === 'add') this.opts.onAdd();
            this.updateElements();
          },
        });
        return created;
      });
      elements.rows.replaceChildren(
        ...(shown.length === 0
          ? [indented(2, singleLine(NO_PROVIDERS, { color: themeColor('textMuted') }))]
          : elements.shown.map((row) => row.element)),
      );
    }
    elements.shown.forEach((item, offset) => {
      item.index = view.start + offset;
      const isSelected = item.index === this.selectedIndex;
      showChoice(
        item.pointer,
        item.label,
        isSelected,
        item.row.kind === 'add' ? 'primary' : 'text',
      );
      if (item.keyDetail !== undefined && item.row.kind === 'key') {
        paintKeyDetail(item.keyDetail, isSelected);
      }
    });
    revealRow(elements.shown[this.selectedIndex - view.start]?.element);
    elements.confirmRow.hidden = this.confirm === undefined;
    showText(elements.confirm, this.confirm === undefined ? '' : this.confirmText());
    const pageNote = this.pageNote();
    elements.pageRow.hidden = this.confirm !== undefined || pageNote === undefined;
    showText(elements.pageNote, pageNote ?? '');
  }
}

function paintKeyDetail(detail: KeyDetailElements, selected: boolean): void {
  detail.pointer.textContent = `    ${selected ? SELECT_POINTER : ' '} `;
  detail.pointer.style.color = themeColor(selected ? 'primary' : 'textDim');
  detail.label.style.color = themeColor('text');
  detail.preview.style.color = themeColor('textMuted');
}

function rowElements(row: Row): RowElements {
  const { line: labelCell, pointer, label } = choiceLine(row.label);
  const head = new Box();
  head.style.flexDirection = 'row';
  head.append(labelCell);
  const isActive = (row.kind === 'source' && row.hasActive) || (row.kind === 'key' && row.isActive);
  if (isActive) {
    head.append(singleLine(` ${CURRENT_MARK}`, { color: themeColor('success'), flexShrink: 0, userSelect: 'none' }));
  }
  const element = new Box();
  element.append(head);
  if (row.kind === 'source') {
    if (row.baseUrl !== undefined && row.baseUrl.length > 0) {
      element.append(indented(6, singleLine(row.baseUrl, { color: themeColor('textMuted') })));
    }
    if (row.keyRows.length >= 2) {
      element.append(
        indented(
          6,
          singleLine(`rotate keys: ${row.rotateKeys === true ? 'on' : 'off'}`, {
            color: themeColor(row.rotateKeys === true ? 'success' : 'textDim'),
          }),
        ),
      );
    }
  }
  let keyDetail: KeyDetailElements | undefined;
  if (row.kind === 'key') {
    const detailLine = singleLine('');
    const detailPointer = span('', { userSelect: 'none' });
    const detailLabel = span(row.label, { userSelect: 'none' });
    const detailGap = span('  ', { userSelect: 'none' });
    const detailPreview = span(row.preview, { userSelect: 'none' });
    const detailMark = span(row.isActive ? ` ${CURRENT_MARK}` : '', {
      color: themeColor('success'),
      userSelect: 'none',
    });
    detailLine.append(detailPointer, detailLabel, detailGap, detailPreview, detailMark);
    element.append(detailLine);
    if (row.proxyUrl !== undefined) {
      element.append(
        indented(6, singleLine(`proxy: ${proxyHost(row.proxyUrl)}`, { color: themeColor('textMuted') })),
      );
    }
    keyDetail = { pointer: detailPointer, label: detailLabel, preview: detailPreview };
  }
  return { row, element, pointer, label, keyDetail, index: 0 };
}


function renderRow(
  row: Row,
  ctx: { isSelected: boolean; width: number },
): string[] {
  const { isSelected, width } = ctx;
  const pointer = isSelected ? SELECT_POINTER : ' ';
  const pointerStyle = (text: string) =>
    isSelected ? currentTheme.fg('primary', text) : currentTheme.fg('textDim', text);
  const labelStyle = (text: string) =>
    isSelected
      ? currentTheme.boldFg('primary', text)
      : row.kind === 'add'
        ? currentTheme.fg('primary', text)
        : currentTheme.fg('text', text);

  const isActiveProvider = row.kind === 'source' && row.hasActive;
  const isActiveKey = row.kind === 'key' && row.isActive;
  const marker = (isActiveProvider || isActiveKey) ? ` ${CURRENT_MARK}` : '';

  const labelWidth = Math.max(0, width - 4 - visibleWidth(marker));
  const labelText = truncateToWidth(row.label, labelWidth, '…');
  let line = `  ${pointerStyle(`${pointer} `)}${labelStyle(labelText)}`;
  if (isActiveProvider || isActiveKey) line += currentTheme.fg('success', marker);

  const lines: string[] = [line];

  if (row.kind === 'source') {
    if (row.baseUrl !== undefined && row.baseUrl.length > 0) {
      const urlText = truncateToWidth(row.baseUrl, Math.max(0, width - 6), '…');
      lines.push(currentTheme.fg('textMuted', `      ${urlText}`));
    }
    if (row.keyRows.length >= 2) {
      const state = row.rotateKeys === true ? 'on' : 'off';
      lines.push(
        currentTheme.fg(
          row.rotateKeys === true ? 'success' : 'textDim',
          `      rotate keys: ${state}`,
        ),
      );
    }
  } else if (row.kind === 'key') {
    const keyLabelWidth = Math.max(0, width - 8 - visibleWidth(marker));
    const keyLabelText = truncateToWidth(row.label, keyLabelWidth, '…');
    const keyPointer = isSelected ? SELECT_POINTER : ' ';
    const keyPointerStyle = (text: string) =>
      isSelected ? currentTheme.fg('primary', text) : currentTheme.fg('textDim', text);
    const keyLine = `    ${keyPointerStyle(`${keyPointer} `)}${currentTheme.fg('text', keyLabelText)}  ${currentTheme.fg('textMuted', row.preview)}`;
    if (row.isActive) {
      lines.push(currentTheme.fg('success', `${keyLine} ${CURRENT_MARK}`));
    } else {
      lines.push(keyLine);
    }
    if (row.proxyUrl !== undefined) {
      const proxyText = truncateToWidth(proxyHost(row.proxyUrl), Math.max(0, width - 8), '…');
      lines.push(currentTheme.fg('textMuted', `      proxy: ${proxyText}`));
    }
  }

  return lines;
}
