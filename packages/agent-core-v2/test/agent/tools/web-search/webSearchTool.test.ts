import { describe, expect, it, vi } from 'vitest';

import { IConfigService } from '#/app/config/config';
import { SUBSCRIPTION_SECTION } from '#/app/subscription/configSection';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';
import type { WebSearchProvider } from '#/features/web/tools/web-search/web-search';
import { WebSearchTool } from '#/features/web/tools/web-search/webSearchTool';
import type { IAgentLoopService } from '#/agent/loop/loop';

import { executeTool, toolResultText } from '../../../tools/fixtures/execute-tool';

function makeProvider(
  search: WebSearchProvider['search'],
): IWebSearchProviderService {
  return {
    _serviceBrand: undefined,
    getWebSearchProvider: () => ({ search }),
    hasWebSearchProvider: () => true,
  } as unknown as IWebSearchProviderService;
}

function makeConfig(value: Record<string, boolean> | undefined): IConfigService {
  return {
    _serviceBrand: undefined,
    get: ((domain: string) =>
      domain === SUBSCRIPTION_SECTION ? value : undefined) as IConfigService['get'],
  } as unknown as IConfigService;
}

function makeLoop(): IAgentLoopService {
  return {
    _serviceBrand: undefined,
    getModel: () => 'kimi-k2',
  } as unknown as IAgentLoopService;
}

function run(tool: WebSearchTool) {
  return executeTool(tool, {
    args: { query: 'q' },
    toolCallId: 't1',
    turnId: 1,
    signal: new AbortController().signal,
  });
}

const DISABLED_MESSAGE = 'Web search is disabled by configuration.';

describe('WebSearchTool', () => {
  it('returns a disabled error when web_search is disabled', async () => {
    const search = vi.fn(async () => []) as unknown as WebSearchProvider['search'];
    const tool = new WebSearchTool(makeProvider(search), makeConfig({ web_search: false }), makeLoop());

    const result = await run(tool);

    expect(result.outcome.type).toBe('failed');
    expect(toolResultText(result)).toBe(DISABLED_MESSAGE);
    expect(search).not.toHaveBeenCalled();
  });

  it('reports the disabled message even when the provider reports available (backstop)', async () => {
    const search = vi.fn(async () => []) as unknown as WebSearchProvider['search'];
    const availableProvider = {
      _serviceBrand: undefined,
      getWebSearchProvider: () => ({ search }),
      hasWebSearchProvider: () => true,
    } as unknown as IWebSearchProviderService;
    const tool = new WebSearchTool(availableProvider, makeConfig({ web_search: false }), makeLoop());

    const result = await run(tool);

    expect(result.outcome.type).toBe('failed');
    expect(toolResultText(result)).toBe(DISABLED_MESSAGE);
    expect(search).not.toHaveBeenCalled();
  });

  it('uses the provider normally when web_search is enabled', async () => {
    const search = vi.fn(async () => [
      { title: 'T', url: 'https://example.com', snippet: 'S' },
    ]) as unknown as WebSearchProvider['search'];
    const tool = new WebSearchTool(makeProvider(search), makeConfig(undefined), makeLoop());

    const result = await run(tool);

    expect(result.outcome.type).toBe('success');
    expect(toolResultText(result)).toContain('https://example.com');
    expect(search).toHaveBeenCalledTimes(1);
  });
});
