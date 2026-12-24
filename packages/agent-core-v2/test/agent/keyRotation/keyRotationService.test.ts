import { describe, expect, it } from 'vitest';

import type { IAgentProfileService } from '#/agent/profile/profile';
import { keyRotationRecovery } from '#/human/credentials/keyRotationRecovery';
import { createUserMessage } from '@moonshot-ai/core/llm/message';
import type { LlmRecoveryContext } from '@moonshot-ai/core/llm/policy/recovery';
import { createRequester } from '@moonshot-ai/core/llm/requester';
import type {
  LlmCredentialProvider,
  LlmKeyRotationController,
  LlmRequestModel,
} from '@moonshot-ai/core/llm/request';
import type { LlmModule, Protocol } from '@moonshot-ai/core/llm/protocol/protocol';
import type { LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';
import { createKeyedCredentialProvider } from '#/features/providerCatalog/catalog/provider/apiKeyRotation';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import {
  ProviderCatalogService,
  type IProviderCatalogService,
} from '#/features/providerCatalog/catalog/providerCatalogService';

import { AgentKeyRotationService } from '#/agent/keyRotation/keyRotationService';

function service(providers: Record<string, ProviderConfig>): ProviderCatalogService {
  const providers_ = new ProviderCatalogService();
  providers_.loadProviderConfigs({ ...providers }, undefined);
  providers_.loadModelRecords({}, undefined);
  return providers_;
}

const THREE_KEYS: ProviderConfig = {
  type: 'openai',
  apiKeys: {
    key1: { key: 'sk-alpha', name: 'work' },
    key2: { key: 'sk-beta', name: 'personal' },
    key3: { key: 'sk-gamma', name: 'backup' },
  },
  activeApiKeyId: 'key1',
  rotateKeys: true,
};

function profile(providerName: string, model = 'model-x'): IAgentProfileService {
  return {
    getModel: () => model,
    resolveModel: (alias: string) => ({ model: alias, providerName }),
  } as unknown as IAgentProfileService;
}

function rotateService(
  providers: IProviderCatalogService,
  providerName: string,
): AgentKeyRotationService {
  return new AgentKeyRotationService(providers, profile(providerName));
}

function recoveryContext(
  controller: LlmKeyRotationController,
  attempt = 10,
): LlmRecoveryContext {
  return {
    error: { kind: 'rate_limit', message: 'rate limited', retryable: true } as LlmRecoveryContext['error'],
    request: {} as LlmRecoveryContext['request'],
    appliedRecoveries: [],
    endpoint: { credentials: { resolve: () => undefined, rotation: () => controller } },
    attempt,
    maxAttempts: 10,
  };
}

describe('AgentKeyRotationService rotate', () => {
  it('advances the active key of the session provider and reports the move', async () => {
    const providers = service({ kilo: THREE_KEYS });

    const result = await rotateService(providers, 'kilo').rotate();

    expect(result).toEqual({
      outcome: 'rotated',
      provider: 'kilo',
      previousKeyId: 'key1',
      previousName: 'work',
      keyId: 'key2',
      name: 'personal',
      position: 2,
      keyCount: 3,
    });
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key2');
  });

  it('targets a named provider from the input argument', async () => {
    const providers = service({
      kilo: THREE_KEYS,
      other: { ...THREE_KEYS, activeApiKeyId: 'key3' },
    });

    const result = await rotateService(providers, 'kilo').rotate({ provider: 'other' });

    expect(result).toMatchObject({ outcome: 'rotated', provider: 'other', keyId: 'key1' });
    expect(providers.getProviderConfig('other')?.activeApiKeyId).toBe('key1');
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key1');
  });

  it('reports unknown-provider for a bad provider name', async () => {
    const providers = service({ kilo: THREE_KEYS });

    const result = await rotateService(providers, 'kilo').rotate({ provider: 'ghost' });

    expect(result).toEqual({ outcome: 'unavailable', provider: 'ghost', reason: 'unknown-provider' });
  });

  it('reports rotate-keys-off and leaves config untouched', async () => {
    const providers = service({ kilo: { ...THREE_KEYS, rotateKeys: false } });

    const result = await rotateService(providers, 'kilo').rotate();

    expect(result).toEqual({ outcome: 'unavailable', provider: 'kilo', reason: 'rotate-keys-off' });
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key1');
  });

  it('reports single-key and leaves config untouched', async () => {
    const providers = service({
      kilo: {
        type: 'openai',
        apiKeys: { key1: { key: 'sk-alpha', name: 'work' } },
        activeApiKeyId: 'key1',
        rotateKeys: true,
      },
    });

    const result = await rotateService(providers, 'kilo').rotate();

    expect(result).toEqual({ outcome: 'unavailable', provider: 'kilo', reason: 'single-key' });
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key1');
  });

  it('reports managed-provider and oauth-provider distinctly', async () => {
    const managed = service({ 'managed:kimi-code': THREE_KEYS });
    expect(await rotateService(managed, 'managed:kimi-code').rotate()).toEqual({
      outcome: 'unavailable',
      provider: 'managed:kimi-code',
      reason: 'managed-provider',
    });

    const oauth = service({ kilo: { ...THREE_KEYS, oauth: { storage: 'file', key: 'k' } } });
    expect(await rotateService(oauth, 'kilo').rotate()).toEqual({
      outcome: 'unavailable',
      provider: 'kilo',
      reason: 'oauth-provider',
    });
  });

  it('reports already-advanced without advancing twice when a concurrent rotation won', async () => {
    const providers = service({ kilo: THREE_KEYS });
    const rotate = rotateService(providers, 'kilo');

    const [first, second] = await Promise.all([rotate.rotate(), rotate.rotate()]);

    expect([first.outcome, second.outcome].toSorted()).toEqual(['already-advanced', 'rotated']);
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key2');
  });

  it('wraps around after cycling every key', async () => {
    const providers = service({ kilo: THREE_KEYS });
    const rotate = rotateService(providers, 'kilo');

    const seen: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await rotate.rotate();
      expect(result.outcome).toBe('rotated');
      if (result.outcome === 'rotated') seen.push(result.keyId);
    }

    expect(seen).toEqual(['key2', 'key3', 'key1']);
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key1');
  });
});

describe('/rotate and keyRotationRecovery selection matrix', () => {
  const STARTS = [
    { active: 'key1', expected: 'key2' },
    { active: 'key2', expected: 'key3' },
    { active: 'key3', expected: 'key1' },
  ] as const;

  for (const { active, expected } of STARTS) {
    it(`start ${active} of 3 -> ${expected} for both entry points`, async () => {
      const manual = service({ kilo: { ...THREE_KEYS, activeApiKeyId: active } });
      const manualResult = await rotateService(manual, 'kilo').rotate();
      expect(manualResult).toMatchObject({ outcome: 'rotated', keyId: expected });

      const automatic = service({ kilo: { ...THREE_KEYS, activeApiKeyId: active } });
      const controller = createKeyedCredentialProvider({
        providers: automatic,
        providerName: 'kilo',
      }).rotation?.();
      expect(controller).toBeDefined();
      const proposal = await keyRotationRecovery.propose(recoveryContext(controller!, 10));
      expect(proposal?.action).toBe(expected);

      expect(
        manualResult.outcome === 'rotated' ? manualResult.keyId : undefined,
      ).toBe(proposal?.action);
    });
  }
});

const MID_TURN_MODEL: LlmRequestModel = {
  spec: {
    provider: 'kilo',
    name: 'model-x',
    capability: { image_in: false, video_in: false, audio_in: false, thinking: false, tool_use: true },
  },
};

async function* asyncChunks<T>(chunks: readonly T[]): AsyncGenerator<T> {
  for (const chunk of chunks) yield chunk;
}

interface ScriptedProtocolOptions {
  readonly sendStream: Protocol['sendStream'];
  readonly decodeError?: Protocol['decodeError'];
}

function scriptedProtocol(options: ScriptedProtocolOptions): Protocol {
  return {
    media: { kinds: {} },
    encode: (module: LlmModule) => module.content.messages,
    client: () => null,
    send: async () => ({ body: [], headers: { 'x-request-id': 'req-1' } }),
    sendStream: options.sendStream,
    decoder: (_module, sink) => ({
      push: (chunk: { text?: string; finish?: { finishReason: 'completed'; rawFinishReason: 'stop' } }) => {
        if (chunk.text !== undefined) sink.onDelta({ type: 'text', text: chunk.text });
        if (chunk.finish !== undefined) sink.onFinish(chunk.finish);
      },
      end: () => {},
    }),
    replay: (response) => response,
    requestId: (headers) => headers['x-request-id'],
    decodeError:
      options.decodeError ??
      ((error): LlmRemoteErrorMessage => ({
        kind: 'provider',
        message: error instanceof Error ? error.message : String(error),
        retryable: true,
      })),
  };
}

describe('mid-turn /rotate honours the new key on the next attempt', () => {
  it('moves the in-flight turn onto key #2 after a rotation during the backoff ladder', async () => {
    const providers = service({
      kilo: {
        type: 'openai',
        apiKeys: {
          key1: { key: 'sk-alpha', name: 'work' },
          key2: { key: 'sk-beta', name: 'personal' },
        },
        activeApiKeyId: 'key1',
        rotateKeys: true,
      },
    });
    const keyed = createKeyedCredentialProvider({ providers, providerName: 'kilo' });
    const controller = keyed.rotation?.();
    expect(controller).toBeDefined();

    const resolvedKeys: string[] = [];
    const credentials: LlmCredentialProvider = {
      resolve: async () => {
        const credential = await keyed.resolve();
        resolvedKeys.push(credential?.apiKey ?? '');
        return credential;
      },
      rotation: () => keyed.rotation?.(),
    };

    let attempts = 0;
    const protocol = scriptedProtocol({
      sendStream: async () => {
        attempts += 1;
        if (attempts === 1) {
          await controller!.rotate(controller!.plan()!.keyId);
          throw new Error('rate limited');
        }
        return { body: asyncChunks([{ text: 'ok', finish: { finishReason: 'completed', rawFinishReason: 'stop' } }]) };
      },
      decodeError: (): LlmRemoteErrorMessage => ({
        kind: 'rate_limit',
        message: 'rate limited',
        statusCode: 429,
        requestId: null,
        retryAfterMs: 1,
        headers: null,
        retryable: true,
      }),
    });

    const requester = createRequester().with({
      protocol: { base: protocol, stream: true },
      endpoint: { clientFactory: () => null, credentials },
    });

    const outcome = await requester.generate(
      {
        model: MID_TURN_MODEL,
        profile: {},
        content: { messages: [createUserMessage('hi')] },
        policy: { retry: { maxAttemptsPerStep: 10 } },
      },
      { signal: new AbortController().signal },
    );

    expect(outcome.type).toBe('done');
    expect(attempts).toBe(2);
    expect(resolvedKeys).toEqual(['sk-alpha', 'sk-beta']);
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key2');
  });
});

describe('mid-turn 5xx rotation under rotate_keys_on_server_errors', () => {
  it('retries a 503 with the next key in the same turn when the flag is on', async () => {
    const providers = service({
      kilo: {
        type: 'openai',
        apiKeys: {
          key1: { key: 'sk-alpha', name: 'work' },
          key2: { key: 'sk-beta', name: 'personal' },
        },
        activeApiKeyId: 'key1',
        rotateKeys: false,
        rotateKeysOnServerErrors: true,
      },
    });
    const keyed = createKeyedCredentialProvider({ providers, providerName: 'kilo' });
    expect(keyed.rotation?.()).toBeDefined();

    const resolvedKeys: string[] = [];
    const credentials: LlmCredentialProvider = {
      resolve: async () => {
        const credential = await keyed.resolve();
        resolvedKeys.push(credential?.apiKey ?? '');
        return credential;
      },
      rotation: () => keyed.rotation?.(),
    };

    let attempts = 0;
    const protocol = scriptedProtocol({
      sendStream: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('server error');
        return { body: asyncChunks([{ text: 'ok', finish: { finishReason: 'completed', rawFinishReason: 'stop' } }]) };
      },
      decodeError: (): LlmRemoteErrorMessage => ({
        kind: 'status',
        message: 'server error',
        statusCode: 503,
        requestId: null,
        retryAfterMs: null,
        headers: null,
        retryable: true,
      }),
    });

    const requester = createRequester().with({
      protocol: { base: protocol, stream: true },
      endpoint: { clientFactory: () => null, credentials },
    });

    const outcome = await requester.generate(
      {
        model: MID_TURN_MODEL,
        profile: {},
        content: { messages: [createUserMessage('hi')] },
        policy: { retry: { maxAttemptsPerStep: 10 }, recoveries: () => [keyRotationRecovery] },
      },
      { signal: new AbortController().signal },
    );

    expect(outcome.type).toBe('done');
    expect(attempts).toBe(2);
    expect(resolvedKeys).toEqual(['sk-alpha', 'sk-beta']);
    expect(providers.getProviderConfig('kilo')?.activeApiKeyId).toBe('key2');
  });
});