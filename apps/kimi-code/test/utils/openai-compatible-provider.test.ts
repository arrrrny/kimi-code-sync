import { describe, expect, it } from 'vitest';
import type { KimiConfig, KimiConfigPatch } from '@moonshot-ai/kimi-code-sdk';

import {
  normalizeOpenAiCompatibleBaseUrl,
  openAiCompatibleProviderIdError,
  registerOpenAiCompatibleProvider,
  type OpenAiCompatibleProviderHost,
} from '#/utils/openai-compatible-provider';

const BASE_URL = 'https://api.provider.test/v1';

function modelsPayload(
  models: ReadonlyArray<{ id: string; context_length?: number }>,
): { data: unknown[] } {
  return { data: [...models] };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeHost(initial: KimiConfig): OpenAiCompatibleProviderHost & {
  persisted: () => KimiConfig;
  removed: string[];
} {
  let persisted: KimiConfig = structuredClone(initial);
  const removed: string[] = [];
  return {
    getConfig: async () => structuredClone(persisted),
    setConfig: async (patch: KimiConfigPatch) => {
      const next: Record<string, unknown> = { ...persisted };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        next[key] = value;
      }
      persisted = next as KimiConfig;
      return structuredClone(persisted);
    },
    removeProvider: async (providerId: string) => {
      removed.push(providerId);
      const providers = { ...persisted.providers };
      delete providers[providerId];
      const models = { ...persisted.models };
      for (const [alias, alias_] of Object.entries(models)) {
        if (alias_.provider === providerId) delete models[alias];
      }
      persisted = { ...persisted, providers, models };
      return structuredClone(persisted);
    },
    persisted: () => persisted,
    removed,
  };
}

describe('normalizeOpenAiCompatibleBaseUrl', () => {
  it('keeps a versioned base URL as-is', () => {
    expect(normalizeOpenAiCompatibleBaseUrl(BASE_URL)).toBe(BASE_URL);
  });

  it('strips trailing slashes and surrounding whitespace', () => {
    expect(normalizeOpenAiCompatibleBaseUrl('  https://api.provider.test/v1//  ')).toBe(BASE_URL);
  });

  it('accepts the full chat/completions endpoint from a curl sample', () => {
    expect(normalizeOpenAiCompatibleBaseUrl('https://api.provider.test/v1/chat/completions')).toBe(
      BASE_URL,
    );
  });
});

describe('openAiCompatibleProviderIdError', () => {
  it('accepts a plain name', () => {
    expect(openAiCompatibleProviderIdError('baidu')).toBeUndefined();
  });

  it('rejects an empty name', () => {
    expect(openAiCompatibleProviderIdError('')).toBe('Provider name cannot be empty.');
  });

  it('rejects characters that break config keys and alias prefixes', () => {
    expect(openAiCompatibleProviderIdError('my provider')).toContain('may only contain');
    expect(openAiCompatibleProviderIdError('a/b')).toContain('may only contain');
  });
});

describe('registerOpenAiCompatibleProvider', () => {
  it('writes the provider, its discovered models, and the requested default', async () => {
    const host = makeHost({ providers: {} });
    const requested: string[] = [];
    const result = await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: `${BASE_URL}/`,
      apiKey: '  secret-token  ',
      defaultModel: 'ERNIE-5.5-Flash-Preview',
      fetchImpl: async (input) => {
        requested.push(input instanceof URL ? input.href : input instanceof Request ? input.url : input);
        return jsonResponse(
          modelsPayload([
            { id: 'ernie-5.5-flash-preview', context_length: 1_024_000 },
            { id: 'glm-5', context_length: 131_072 },
          ]),
        );
      },
    });

    expect(requested).toEqual([`${BASE_URL}/models`]);
    expect(result.modelIds).toEqual(['ernie-5.5-flash-preview', 'glm-5']);
    expect(result.defaultModel).toBe('baidu/ernie-5.5-flash-preview');

    const config = host.persisted();
    expect(config.providers['baidu']).toEqual({
      type: 'openai',
      baseUrl: BASE_URL,
      apiKey: 'secret-token',
      displayName: undefined,
      proxyUrl: undefined,
      customHeaders: undefined,
      freeModelsOnly: undefined,
      defaultModel: undefined,
    });
    expect(config.models?.['baidu/ernie-5.5-flash-preview']).toMatchObject({
      provider: 'baidu',
      model: 'ernie-5.5-flash-preview',
      maxContextSize: 1_024_000,
    });
    expect(config.models?.['baidu/glm-5']?.maxContextSize).toBe(131_072);
    expect(config.defaultModel).toBe('baidu/ernie-5.5-flash-preview');
  });

  it('sends the bearer token to the discovery endpoint', async () => {
    const host = makeHost({ providers: {} });
    const headers: Array<Record<string, string>> = [];
    await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: BASE_URL,
      apiKey: 'secret-token',
      fetchImpl: async (_input, init) => {
        headers.push(init?.headers as Record<string, string>);
        return jsonResponse(modelsPayload([{ id: 'glm-5' }]));
      },
    });

    expect(headers[0]?.['Authorization']).toBe('Bearer secret-token');
  });

  it('keeps an unrelated default model when no default is requested', async () => {
    const host = makeHost({
      providers: { other: { type: 'openai', baseUrl: 'https://other.test/v1', apiKey: 'k' } },
      models: { 'other/model-a': { provider: 'other', model: 'model-a', maxContextSize: 8192 } },
      defaultModel: 'other/model-a',
    });

    const result = await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: BASE_URL,
      apiKey: 'secret-token',
      fetchImpl: async () => jsonResponse(modelsPayload([{ id: 'glm-5' }])),
    });

    expect(result.defaultModel).toBe('other/model-a');
    expect(host.persisted().defaultModel).toBe('other/model-a');
  });

  it('re-registers over an existing provider, dropping aliases the endpoint no longer lists', async () => {
    const host = makeHost({
      providers: {
        baidu: {
          type: 'openai',
          baseUrl: 'https://old.test/v1',
          apiKey: 'old',
          proxyUrl: 'http://proxy.test:8080',
          freeModelsOnly: true,
        },
      },
      models: {
        'baidu/gone': { provider: 'baidu', model: 'gone', maxContextSize: 8192 },
      },
      defaultModel: 'baidu/gone',
    });

    const result = await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: BASE_URL,
      apiKey: 'new-token',
      fetchImpl: async () => jsonResponse(modelsPayload([{ id: 'glm-5', context_length: 131_072 }])),
    });

    expect(host.removed).toEqual(['baidu']);
    const config = host.persisted();
    expect(config.providers['baidu']).toMatchObject({
      baseUrl: BASE_URL,
      apiKey: 'new-token',
      proxyUrl: 'http://proxy.test:8080',
      freeModelsOnly: true,
    });
    expect(config.models?.['baidu/gone']).toBeUndefined();
    expect(config.models?.['baidu/glm-5']).toBeDefined();
    expect(result.defaultModel).toBe('baidu/glm-5');
    expect(result.defaultModelNote).toContain('baidu/gone');
    expect(result.defaultModelNote).toContain('baidu/glm-5');
  });

  it('applies freeModelsOnly at registration, keeping only *free* models', async () => {
    const host = makeHost({
      providers: {
        baidu: {
          type: 'openai',
          baseUrl: 'https://old.test/v1',
          apiKey: 'old',
          freeModelsOnly: true,
        },
      },
      models: {},
    });

    const result = await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: BASE_URL,
      apiKey: 'new-token',
      fetchImpl: async () =>
        jsonResponse(
          modelsPayload([
            { id: 'glm-5', context_length: 131_072 },
            { id: 'deepseek-free', context_length: 65_536 },
          ]),
        ),
    });

    expect(result.modelIds).toEqual(['deepseek-free']);
    const config = host.persisted();
    expect(config.models?.['baidu/glm-5']).toBeUndefined();
    expect(config.models?.['baidu/deepseek-free']).toBeDefined();
    expect(result.defaultModel).toBe('baidu/deepseek-free');
  });

  it('keeps the previous default when its alias survives re-registration', async () => {
    const host = makeHost({
      providers: {
        baidu: { type: 'openai', baseUrl: 'https://old.test/v1', apiKey: 'old' },
      },
      models: {
        'baidu/glm-5': { provider: 'baidu', model: 'glm-5', maxContextSize: 131_072 },
        'baidu/ernie-5.5-flash-preview': {
          provider: 'baidu',
          model: 'ernie-5.5-flash-preview',
          maxContextSize: 1_024_000,
        },
      },
      defaultModel: 'baidu/glm-5',
    });

    const result = await registerOpenAiCompatibleProvider(host, {
      providerId: 'baidu',
      baseUrl: BASE_URL,
      apiKey: 'new-token',
      fetchImpl: async () =>
        jsonResponse(
          modelsPayload([
            { id: 'ernie-5.5-flash-preview', context_length: 1_024_000 },
            { id: 'glm-5', context_length: 131_072 },
          ]),
        ),
    });

    expect(result.defaultModel).toBe('baidu/glm-5');
    expect(result.defaultModelNote).toBeUndefined();
  });

  it('refuses a default model the endpoint does not list', async () => {
    const host = makeHost({ providers: {} });

    await expect(
      registerOpenAiCompatibleProvider(host, {
        providerId: 'baidu',
        baseUrl: BASE_URL,
        apiKey: 'secret-token',
        defaultModel: 'nope',
        fetchImpl: async () => jsonResponse(modelsPayload([{ id: 'glm-5' }])),
      }),
    ).rejects.toThrow('Model "nope" is not listed by https://api.provider.test/v1/models.');
    expect(host.persisted().providers['baidu']).toBeUndefined();
  });

  it('reports the discovery HTTP failure instead of writing a broken provider', async () => {
    const host = makeHost({ providers: {} });

    await expect(
      registerOpenAiCompatibleProvider(host, {
        providerId: 'baidu',
        baseUrl: BASE_URL,
        apiKey: 'secret-token',
        fetchImpl: async () => jsonResponse({ error: 'unauthorized' }, 401),
      }),
    ).rejects.toThrow('HTTP 401');
    expect(host.persisted().providers['baidu']).toBeUndefined();
  });

  it('refuses an empty model list', async () => {
    const host = makeHost({ providers: {} });

    await expect(
      registerOpenAiCompatibleProvider(host, {
        providerId: 'baidu',
        baseUrl: BASE_URL,
        apiKey: 'secret-token',
        fetchImpl: async () => jsonResponse(modelsPayload([])),
      }),
    ).rejects.toThrow('lists no usable models');
  });

  it('rejects a base URL that is only a scheme', async () => {
    const host = makeHost({ providers: {} });

    await expect(
      registerOpenAiCompatibleProvider(host, {
        providerId: 'baidu',
        baseUrl: '   ',
        apiKey: 'secret-token',
      }),
    ).rejects.toThrow('Base URL cannot be empty.');
  });
});
