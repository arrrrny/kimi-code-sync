import {
  Container,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import type {
  GoalQueueMoveDirection,
  GoalQueueSnapshot,
  UpcomingGoal,
} from '#/tui/goal-queue-store';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { MultilineTextInput } from '#/tui/utils/multiline-input';
import { printableChar } from '#/tui/utils/printable-key';
import { SearchableList } from '#/tui/utils/searchable-list';

import {
  blankRow,
  ElementDialog,
  indented,
  PointerPressTracker,
  pointerSpan,
  ruledFrame,
  showChoice,
  showText,
  singleLine,
  span,
} from './dialog-elements';

const MAX_GOAL_OBJECTIVE_LENGTH = 4000;
const ELLIPSIS = '…';

export type GoalQueueManagerAction =
  | {
      readonly kind: 'move';
      readonly goalId: string;
      readonly direction: GoalQueueMoveDirection;
    }
  | { readonly kind: 'edit'; readonly goalId: string }
  | { readonly kind: 'delete'; readonly goalId: string };

export interface GoalQueueManagerOptions {
  readonly goals: readonly UpcomingGoal[];
  readonly selectedGoalId?: string;
  readonly pageSize?: number;
  readonly onAction: (
    action: GoalQueueManagerAction,
  ) => GoalQueueSnapshot | void | Promise<GoalQueueSnapshot | void>;
  readonly onCancel: () => void;
}

export type GoalQueueEditResult =
  | { readonly kind: 'save'; readonly goalId: string; readonly objective: string }
  | { readonly kind: 'cancel'; readonly goalId: string };

export interface GoalQueueEditDialogOptions {
  readonly goal: UpcomingGoal;
  readonly onDone: (result: GoalQueueEditResult) => void;
}

interface GoalRow {
  readonly goal: UpcomingGoal;
  readonly element: Box;
  readonly pointer: Span;
  readonly text: Span;
  readonly state: TextBlock;
}

interface ManagerElements {
  readonly root: Box;
  readonly hint: TextBlock;
  readonly rows: Box;
  readonly more: Box;
  readonly moreNote: TextBlock;
  shown: GoalRow[] | undefined;
  firstRow: number;
}

const NO_UPCOMING_GOALS = 'No upcoming goals.';
const MOVING_STATE = '  selected';

export class GoalQueueManagerComponent extends ElementDialog<ManagerElements> {
  private readonly opts: GoalQueueManagerOptions;
  private goals: readonly UpcomingGoal[];
  private list: SearchableList<UpcomingGoal>;
  private movingGoalId: string | undefined;
  private busy = false;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  constructor(opts: GoalQueueManagerOptions) {
    super();
    this.opts = opts;
    this.goals = opts.goals;
    this.list = this.createList(opts.selectedGoalId);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true) return undefined;
    return this.focused ? undefined : focusOnUnfocusedMouse(event);
  }

  protected applyInput(data: string): void {
    if (this.busy) return;
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }

    const selected = this.selectedGoal();
    const decoded = printableChar(data);
    if (matchesKey(data, Key.space) || decoded === ' ') {
      this.toggleMoving();
      return;
    }

    if ((decoded === 'e' || decoded === 'E') && selected !== undefined) {
      void this.opts.onAction({ kind: 'edit', goalId: selected.id });
      return;
    }

    if ((decoded === 'd' || decoded === 'D') && selected !== undefined) {
      void this.applyQueueAction({ kind: 'delete', goalId: selected.id });
      return;
    }

    if (this.movingGoalId !== undefined) {
      if (matchesKey(data, Key.up)) {
        void this.applyQueueAction({ kind: 'move', goalId: this.movingGoalId, direction: 'up' });
        return;
      }
      if (matchesKey(data, Key.down)) {
        void this.applyQueueAction({ kind: 'move', goalId: this.movingGoalId, direction: 'down' });
        return;
      }
    }

    if (this.list.handleKey(data)) return;
  }

  render(width: number): string[] {
    const view = this.list.view();
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ' Upcoming goals'),
      currentTheme.fg('textMuted', ` ${this.hint()}`),
      '',
    ];

    if (this.goals.length === 0) {
      lines.push(currentTheme.fg('textMuted', `  ${NO_UPCOMING_GOALS}`));
    } else {
      for (let i = view.page.start; i < view.page.end; i++) {
        const goal = view.items[i];
        if (goal === undefined) continue;
        lines.push(this.renderGoal(goal, i, i === view.selectedIndex, width));
      }

      const below = view.items.length - view.page.end;
      if (below > 0) {
        lines.push('');
        lines.push(currentTheme.fg('textMuted', ` ▼ ${String(below)} more`));
      }
    }

    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderGoal(goal: UpcomingGoal, index: number, selected: boolean, width: number): string {
    const moving = goal.id === this.movingGoalId;
    const pointer = selected ? SELECT_POINTER : ' ';
    const prefix = currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `);
    const labelPrefix = `${String(index + 1)}. `;
    const stateLabel = moving ? MOVING_STATE : '';
    const labelWidth = visibleWidth(labelPrefix);
    const stateWidth = visibleWidth(stateLabel);
    const objectiveWidth = Math.max(1, width - 5 - labelWidth - stateWidth);
    const objective = truncateToWidth(
      formatListObjective(goal.objective),
      objectiveWidth,
      ELLIPSIS,
    );
    const textStyle = selected
      ? (text: string) => currentTheme.boldFg('primary', text)
      : (text: string) => currentTheme.fg('text', text);
    let line = prefix + textStyle(labelPrefix + objective);
    if (moving) line += currentTheme.fg('success', stateLabel);
    return line;
  }

  private hint(): string {
    return this.movingGoalId === undefined
      ? '↑↓ navigate · Space select · E edit · D delete · Esc cancel'
      : '↑↓ reorder · Space done · E edit · D delete · Esc cancel';
  }

  private toggleMoving(): void {
    const selected = this.selectedGoal();
    this.movingGoalId = this.movingGoalId === selected?.id ? undefined : selected?.id;
  }

  protected createElements(): ManagerElements {
    const hint = singleLine('', { color: themeColor('textMuted') });
    const moreNote = singleLine('', { color: themeColor('textMuted') });
    const more = new Box();
    more.append(blankRow(), indented(1, moreNote));
    const elements: ManagerElements = {
      root: ruledFrame(),
      hint,
      rows: new Box(),
      more,
      moreNote,
      shown: undefined,
      firstRow: 0,
    };
    this.press.watch(elements.root);
    elements.root.append(
      indented(1, singleLine('Upcoming goals', { color: themeColor('primary'), bold: true })),
      indented(1, hint),
      blankRow(),
      elements.rows,
      more,
      blankRow(),
    );
    return elements;
  }

  protected syncElements(elements: ManagerElements): void {
    const view = this.list.view();
    const shown = view.items.slice(view.page.start, view.page.end);
    showText(elements.hint, this.hint());
    if (
      elements.shown === undefined ||
      elements.firstRow !== view.page.start ||
      elements.shown.length !== shown.length ||
      elements.shown.some((row, offset) => row.goal !== shown[offset])
    ) {
      const rows = shown.map((goal, offset) => {
        const index = view.page.start + offset;
        const row = goalRow(goal, index);
        this.press.bind(row.element, {
          active: () => this.focused && !this.busy,
          selectOnHover: () => this.movingGoalId === undefined,
          shownAt: this.shownAt,
          select: () => {
            if (this.list.view().selectedIndex !== index) {
              this.list.moveTo(index);
              this.updateElements();
            }
          },
          activate: () => {
            if (this.list.view().selectedIndex !== index) this.list.moveTo(index);
            this.toggleMoving();
            this.updateElements();
          },
        });
        return row;
      });
      elements.firstRow = view.page.start;
      elements.shown = rows;
      elements.rows.replaceChildren(
        ...(this.goals.length === 0
          ? [indented(2, singleLine(NO_UPCOMING_GOALS, { color: themeColor('textMuted') }))]
          : rows.map((row) => row.element)),
      );
    }
    elements.shown.forEach(({ goal, pointer, text, state }, offset) => {
      showChoice(pointer, text, view.page.start + offset === view.selectedIndex);
      state.hidden = goal.id !== this.movingGoalId;
    });
    const below = view.items.length - view.page.end;
    elements.more.hidden = this.goals.length === 0 || below <= 0;
    showText(elements.moreNote, `▼ ${String(below)} more`);
  }

  private selectedGoal(): UpcomingGoal | undefined {
    return this.list.selected();
  }

  private async applyQueueAction(action: Exclude<GoalQueueManagerAction, { kind: 'edit' }>) {
    this.busy = true;
    try {
      const result = await this.opts.onAction(action);
      if (result !== undefined) {
        const selectedGoalId = action.kind === 'delete' ? undefined : action.goalId;
        this.goals = result.goals;
        if (!this.goals.some((goal) => goal.id === this.movingGoalId)) {
          this.movingGoalId = undefined;
        }
        this.list = this.createList(selectedGoalId ?? this.movingGoalId);
      }
    } finally {
      this.busy = false;
      this.invalidate();
      this.updateElements();
    }
  }

  private createList(selectedGoalId?: string): SearchableList<UpcomingGoal> {
    const initialIndex = this.goals.findIndex((goal) => goal.id === selectedGoalId);
    return new SearchableList({
      items: this.goals,
      toSearchText: (goal) => goal.objective,
      pageSize: this.opts.pageSize,
      initialIndex: initialIndex === -1 ? 0 : initialIndex,
      searchable: false,
    });
  }
}

function goalRow(goal: UpcomingGoal, index: number): GoalRow {
  const pointer = pointerSpan();
  const text = new Span();
  text.append(span(`${String(index + 1)}. `, { userSelect: 'none' }), formatListObjective(goal.objective));
  const label = singleLine('');
  label.append(pointer, text);
  const state = singleLine(MOVING_STATE, { color: themeColor('success'), flexShrink: 0, userSelect: 'none' });
  const element = new Box();
  Object.assign(element.style, { flexDirection: 'row', paddingRight: 1 });
  element.append(label, state);
  return { goal, element, pointer, text, state };
}

export class GoalQueueEditDialogComponent extends Container implements Focusable {
  focused = false;

  private readonly input = new MultilineTextInput();
  private readonly opts: GoalQueueEditDialogOptions;
  private done = false;
  private error: string | undefined;

  constructor(opts: GoalQueueEditDialogOptions) {
    super();
    this.opts = opts;
    this.input.setValue(opts.goal.objective);
    this.input.onSubmit = (value) => {
      this.submit(value);
    };
  }

  handleInput(data: string): void {
    if (this.done) return;
    if (
      matchesKey(data, Key.escape) ||
      matchesKey(data, Key.ctrl('c')) ||
      matchesKey(data, Key.ctrl('d'))
    ) {
      this.done = true;
      this.opts.onDone({ kind: 'cancel', goalId: this.opts.goal.id });
      return;
    }
    this.error = undefined;
    this.input.handleInput(data);
  }

  override invalidate(): void {
    super.invalidate();
    this.input.invalidate();
  }

  override render(width: number): string[] {
    this.input.focused = this.focused && !this.done;

    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';
    const border = (s: string): string => currentTheme.fg('primary', s);
    const title = truncateToWidth(
      currentTheme.boldFg('textStrong', 'Edit upcoming goal'),
      innerWidth,
      ELLIPSIS,
    );
    const subtitle = truncateToWidth(
      currentTheme.fg(
        this.error === undefined ? 'textDim' : 'warning',
        this.error ?? 'Update the queued objective.',
      ),
      innerWidth,
      ELLIPSIS,
    );
    const inputLines = this.input.render(innerWidth);
    const footer = truncateToWidth(
      currentTheme.fg('textDim', 'Enter submit · Shift-Enter/Ctrl-J newline · Esc cancel'),
      innerWidth,
      ELLIPSIS,
    );
    const contentLines = [title, '', subtitle, '', ...inputLines, '', footer];
    if (safeWidth < 4) {
      return ['', ...contentLines.map((line) => truncateToWidth(line, safeWidth, ELLIPSIS))];
    }

    const lines = [
      '',
      border('╭' + '─'.repeat(safeWidth - 2) + '╮'),
      border('│') + ' '.repeat(safeWidth - 2) + border('│'),
    ];

    for (const content of contentLines) {
      const rightPad = Math.max(0, innerWidth - visibleWidth(content));
      lines.push(border('│') + pad + content + ' '.repeat(rightPad) + border('│'));
    }

    lines.push(border('│') + ' '.repeat(safeWidth - 2) + border('│'));
    lines.push(border('╰' + '─'.repeat(safeWidth - 2) + '╯'));
    lines.push('');

    return lines.map((line) => truncateToWidth(line, safeWidth, ELLIPSIS));
  }

  private submit(value: string): void {
    const objective = value.trim();
    if (objective.length === 0) {
      this.error = 'Goal objective cannot be empty.';
      return;
    }
    if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
      this.error = `Goal objective cannot exceed ${MAX_GOAL_OBJECTIVE_LENGTH} characters; put long content in a file and reference the file path.`;
      return;
    }
    this.opts.onDone({ kind: 'save', goalId: this.opts.goal.id, objective });
  }
}

function formatListObjective(objective: string): string {
  return objective.replaceAll(/\s+/g, ' ').trim();
}
