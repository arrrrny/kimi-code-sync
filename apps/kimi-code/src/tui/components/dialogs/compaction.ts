import { Container, Text, Spacer } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Span, themeColor } from '@moonshot-ai/pi-tui/dom';

import { indented, multiLine, span } from '#/tui/components/dialogs/dialog-elements';
import { inlineHint } from '#/tui/components/dialogs/key-hints';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

const BLINK_INTERVAL = 500;
const BODY_INDENT = '  ';

interface HeaderView {
  readonly marker: string;
  readonly markerTone: ColorToken | undefined;
  readonly label: string;
  readonly labelTone: ColorToken;
  readonly detail: string;
  readonly hint: string;
  readonly handoff: string;
}

interface HeaderSpans {
  readonly marker: Span;
  readonly label: Span;
  readonly detail: Span;
  readonly hint: Span;
  readonly handoff: Span;
}

export class CompactionComponent extends Box implements DomComponent {
  private readonly ui: TUI | undefined;
  private readonly lines = new Container();
  private readonly headerText: Text;
  private instructionText: Text | undefined;
  private readonly instruction: string | undefined;
  private readonly model: string | undefined;
  private blinkOn = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private done = false;
  private canceled = false;
  private tokensBefore: number | undefined;
  private tokensAfter: number | undefined;
  private summary: string | undefined;
  private handoffPath: string | undefined;
  private summaryText: Text | undefined;
  private expanded = false;
  private readonly header: HeaderSpans;
  private readonly summaryBlock = multiLine('', { dim: true });
  private readonly summaryRow = indented(BODY_INDENT.length, this.summaryBlock);

  constructor(ui?: TUI, instruction?: string, model?: string) {
    super();
    this.ui = ui;
    this.instruction = instruction;
    this.model = model;

    this.lines.addChild(new Spacer(1));
    this.headerText = new Text(this.buildHeader(), 0, 0);
    this.lines.addChild(this.headerText);
    this.addInstructionChild();

    this.header = {
      marker: span('', {}),
      label: span('', { bold: true }),
      detail: span('', { dim: true }),
hint: inlineHint('', { dim: true }),
      handoff: inlineHint('', { dim: true }),
    };
    const headerBlock = multiLine('', { userSelect: 'none' });
    const { marker, label, detail, hint, handoff } = this.header;
    headerBlock.append(marker, label, detail, hint, handoff);
    this.style.paddingTop = 1;
    this.append(headerBlock);
    if (instruction !== undefined) {
      this.append(indented(BODY_INDENT.length, multiLine(instruction, { dim: true })));
    }
    this.append(this.summaryRow);
    this.showHeader();
    this.showSummary();

    this.startBlink();
  }

  private addInstructionChild(): void {
    if (this.instruction !== undefined) {
      this.instructionText = new Text(currentTheme.dim(`${BODY_INDENT}${this.instruction}`), 0, 0);
      this.lines.addChild(this.instructionText);
    }
  }

  private removeInstructionChild(): void {
    if (this.instructionText === undefined) return;
    this.lines.removeChild(this.instructionText);
    this.instructionText = undefined;
  }

  invalidate(): void {
    this.headerText.setText(this.buildHeader());
    const expanded = this.expanded;
    this.removeInstructionChild();
    if (expanded) {
      this.removeSummaryChild();
    }
    this.addInstructionChild();
    if (expanded) {
      this.addSummaryChild();
    }
    this.lines.invalidate();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  markDone(
    tokensBefore?: number,
    tokensAfter?: number,
    summary?: string,
    handoffPath?: string,
  ): void {
    if (this.done || this.canceled) return;
    this.done = true;
    this.tokensBefore = tokensBefore;
    this.tokensAfter = tokensAfter;
    this.summary = summary;
    this.handoffPath = handoffPath;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    if (this.expanded) {
      this.addSummaryChild();
    }
    this.showHeader();
    this.showSummary();
    this.ui?.requestRender();
  }

  markCanceled(): void {
    if (this.done || this.canceled) return;
    this.canceled = true;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    this.showHeader();
    this.ui?.requestRender();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    if (expanded) {
      this.addSummaryChild();
    } else {
      this.removeSummaryChild();
    }
    this.headerText.setText(this.buildHeader());
    this.showHeader();
    this.showSummary();
    this.ui?.requestRender();
  }

  hasHiddenContent(): boolean {
    return this.summary !== undefined && this.summary.length > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  omitsExpandHint(): boolean {
    return true;
  }

  private addSummaryChild(): void {
    if (this.summaryText !== undefined || this.summary === undefined || this.summary.length === 0) {
      return;
    }
    const indentedSummary = this.summary
      .split('\n')
      .map((line) => `${BODY_INDENT}${line}`)
      .join('\n');
    this.summaryText = new Text(currentTheme.dim(indentedSummary), 0, 0);
    this.lines.addChild(this.summaryText);
  }

  private removeSummaryChild(): void {
    if (this.summaryText === undefined) return;
    this.lines.removeChild(this.summaryText);
    this.summaryText = undefined;
  }

  dispose(): void {
    this.stopBlink();
  }

  private headerView(): HeaderView {
    if (this.done) {
      const summaryShown = this.summary !== undefined && this.summary.length > 0;
      return {
        marker: STATUS_BULLET,
        markerTone: 'success',
        label: 'Compaction complete',
        labelTone: 'success',
        detail:
          this.tokensBefore !== undefined && this.tokensAfter !== undefined
            ? ` (${String(this.tokensBefore)} → ${String(this.tokensAfter)} tokens)`
            : '',
        hint: summaryShown
          ? ` (Ctrl-O to ${this.expanded ? 'hide' : 'show'} compaction summary)`
          : '',
        handoff: this.handoffPath !== undefined ? `Handoff saved: ${this.handoffPath}` : '',
      };
    }
    if (this.canceled) {
      return {
        marker: STATUS_BULLET,
        markerTone: 'warning',
        label: 'Compaction cancelled',
        labelTone: 'warning',
        detail: '',
        hint: '',
        handoff: '',
      };
    }
    return {
      marker: this.blinkOn ? STATUS_BULLET : '  ',
      markerTone: this.blinkOn ? 'text' : undefined,
      label: this.model ? `Compacting context using ${this.model}…` : 'Compacting context…',
      labelTone: 'primary',
      detail: '',
      hint: '',
      handoff: '',
    };
  }

  private buildHeader(): string {
    const view = this.headerView();
    const marker =
      view.markerTone === undefined ? view.marker : currentTheme.fg(view.markerTone, view.marker);
    const detail = view.detail === '' ? '' : currentTheme.dim(view.detail);
    const hint = view.hint === '' ? '' : currentTheme.dim(view.hint);
    const handoff = view.handoff === '' ? '' : `\n${currentTheme.dim(view.handoff)}`;
    return `${marker}${currentTheme.boldFg(view.labelTone, view.label)}${detail}${hint}${handoff}`;
  }

  private showHeader(): void {
    const view = this.headerView();
    const { marker, label, detail, hint, handoff } = this.header;
    marker.textContent = view.marker;
    marker.style.color = view.markerTone === undefined ? undefined : themeColor(view.markerTone);
    label.textContent = view.label;
    label.style.color = themeColor(view.labelTone);
    for (const [node, text] of [
      [detail, view.detail],
      [hint, view.hint],
      [handoff, view.handoff],
    ] as const) {
      node.textContent = text;
      node.hidden = text === '';
    }
  }

  private showSummary(): void {
    const summary = this.summary ?? '';
    this.summaryBlock.textContent = summary;
    this.summaryRow.hidden = !this.expanded || summary.length === 0;
  }

  private startBlink(): void {
    this.blinkTimer = setInterval(() => {
      this.blinkOn = !this.blinkOn;
      this.headerText.setText(this.buildHeader());
      this.showHeader();
      this.ui?.requestRender();
    }, BLINK_INTERVAL);
  }

  private stopBlink(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
  }
}
