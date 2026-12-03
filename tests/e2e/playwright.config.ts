import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { defineConfig } from '@playwright/test';

import type { SurfaceOptions } from './support/scenario';

const SCENARIOS = ['scenarios/**/*.spec.ts', 'self-test/**/*.spec.ts'];

const TUI_FULLSCREEN_UNSUPPORTED = [
  'scenarios/layout/narrow-window-keeps-the-reply-whole.spec.ts',
  'scenarios/layout/narrow-window-wraps-chinese-text.spec.ts',
  'scenarios/shell/backgrounded-command-reports-back-when-it-finishes.spec.ts',
  'scenarios/shell/command-card-survives-restart.spec.ts',
  'scenarios/shell/failing-command-shows-its-output.spec.ts',
  'scenarios/shell/read-workspace-and-home.spec.ts',
  'scenarios/shell/reject-command.spec.ts',
  'scenarios/shell/run-command.spec.ts',
  'scenarios/terminal/command-output-cannot-switch-the-terminal-screen.spec.ts',
  'scenarios/turn/queued-message-is-steered-into-the-running-turn.spec.ts',
  'scenarios/turn/steer-reaches-the-running-turn.spec.ts',
  'scenarios/turn/steered-message-ends-a-wait-for-a-background-command.spec.ts',
  'scenarios/turn/stop-running-command.spec.ts',
  'self-test/resize.spec.ts',
];

export default defineConfig<SurfaceOptions>({
  testDir: '.',
  testMatch: SCENARIOS,
  outputDir: 'test-results',
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  retries: 0,
  forbidOnly: true,
  timeout: TIMEOUTS.server * 4,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }], ['./support/run-summary.ts']],
  projects: [
    { name: 'tui', use: { surface: 'tui' } },
    { name: 'tui-kitty', use: { surface: 'tui', variant: 'kitty-keyboard' } },
    { name: 'tui-fullscreen', testIgnore: TUI_FULLSCREEN_UNSUPPORTED, use: { surface: 'tui', variant: 'fullscreen' } },
    { name: 'acp', testMatch: [...SCENARIOS, 'surfaces/acp-*.spec.ts'], use: { surface: 'acp' } },
    { name: 'acp-bare', use: { surface: 'acp', variant: 'bare-editor' } },
    { name: 'desktop', use: { surface: 'desktop' }, workers: process.env['E2E_HEADED'] === '1' || process.platform !== 'darwin' ? 1 : 2 },
    { name: 'web', testMatch: [...SCENARIOS, 'surfaces/web-*.spec.ts'], use: { surface: 'web' } },
  ],
});
