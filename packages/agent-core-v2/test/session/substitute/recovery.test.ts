
import { describe, expect, it, vi } from 'vitest';

import type { LlmRecoveryContext } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmErrorMessage } from '@moonshot-ai/core/llm/response';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';

import type { IConfigService } from '#/app/config/config';
import type { IFlagService } from '#/app/flag/flag';
import { SUBSTITUTE_MODEL_SECTION } from '#/session/substitute/configSection';
import {
  SUBSTITUTE_MODEL_STRATEGY,
  createSubstituteModelRecovery,
  type SubstituteModelSwap,
} from '#/session/substitute/recovery';
import { SUBSTITUTE_MODEL_FLAG_ID } from '#/session/substitute/flag';

function makeRequest(name: string): LlmRequest {
  return {
    protocol: { base: {} as never },
    model: { spec: { provider: 'test', name } },
    content: { messages: [] },
  };
}

function errorOf(kind: LlmErrorMessage['kind'], statusCode?: number): LlmErrorMessage {
  return statusCode === undefined
    ? ({ kind, message: kind } as LlmErrorMessage)
    : ({ kind, message: kind, statusCode } as LlmErrorMessage);
}

function ctx(error: LlmErrorMessage, request: LlmRequest): LlmRecoveryContext {
  return { error, request, appliedRecoveries: [], attempt: 1, maxAttempts: 10 };
}

function deps(options: {
  readonly section?: { defaultModel?: string; cooldownMs?: number };
  readonly enabled?: boolean;
  readonly override?: string;
}): {
  config: IConfigService;
  flags: IFlagService;
  profile: { getSessionModelOverride(kind: string): string | undefined };
  resolveSwap(request: LlmRequest, alias: string): SubstituteModelSwap;
} {
  const config = {
    get: (domain: string) =>
      domain === SUBSTITUTE_MODEL_SECTION ? options.section : undefined,
  } as unknown as IConfigService;
  const flags = {
    enabled: (id: string) => (options.enabled ?? true) && id === SUBSTITUTE_MODEL_FLAG_ID,
  } as unknown as IFlagService;
  return {
    config,
    flags,
    profile: { getSessionModelOverride: (kind: string) => (kind === 'substitute' ? options.override : undefined) },
    resolveSwap: (_request: LlmRequest, alias: string) => ({
      model: { spec: { provider: 'test', name: alias } },
    }),
  };
}

describe('createSubstituteModelRecovery', () => {
  it('S1: proposes the configured substitute on a rate limit', async () => {
    const recovery = createSubstituteModelRecovery(deps({ section: { defaultModel: 'sub/model' } }));
    const request = makeRequest('primary');
    const entry = await recovery.propose(ctx(errorOf('rate_limit', 429), request));
    expect(entry?.strategy).toBe(SUBSTITUTE_MODEL_STRATEGY);
    expect(entry?.action).toBe('sub/model');
    expect(entry?.rewrite?.(request).model.spec.name).toBe('sub/model');
  });

  it('S2: a session substitute override wins with the flag off', async () => {
    const recovery = createSubstituteModelRecovery(
      deps({ section: undefined, enabled: false, override: 'session/sub' }),
    );
    const entry = await recovery.propose(ctx(errorOf('rate_limit', 429), makeRequest('primary')));
    expect(entry?.action).toBe('session/sub');
  });

  it('S3: returns undefined when unset anywhere', async () => {
    const recovery = createSubstituteModelRecovery(deps({}));
    expect(await recovery.propose(ctx(errorOf('rate_limit', 429), makeRequest('primary')))).toBeUndefined();
  });

  it('S4: does not propose for errors that are not rate limits', async () => {
    for (const kind of ['provider', 'timeout', 'connection', 'quota_exhausted', 'auth'] as const) {
      const recovery = createSubstituteModelRecovery(deps({ section: { defaultModel: 'sub/model' } }));
      expect(await recovery.propose(ctx(errorOf(kind), makeRequest('primary')))).toBeUndefined();
    }
  });

  it('S5: does not re-propose the alias already in use', async () => {
    const recovery = createSubstituteModelRecovery(deps({ section: { defaultModel: 'sub/model' } }));
    expect(await recovery.propose(ctx(errorOf('rate_limit', 429), makeRequest('sub/model')))).toBeUndefined();
  });

  it('S6: rewrites once and carries the cooldown reuse key', async () => {
    const recovery = createSubstituteModelRecovery(
      deps({ section: { defaultModel: 'sub/model', cooldownMs: 60_000 } }),
    );
    const request = makeRequest('primary');
    const entry = await recovery.propose(ctx(errorOf('rate_limit', 429), request));
    expect(entry?.reuse?.key).toBeDefined();
    expect(entry?.detail).toContain('primary');
    expect(entry?.detail).toContain('sub/model');
  });

  it('S7: skips the swap when the resolver throws', async () => {
    const base = deps({ section: { defaultModel: 'sub/model' } });
    const recovery = createSubstituteModelRecovery({
      ...base,
      resolveSwap: () => {
        throw new Error('unknown alias');
      },
    });
    expect(await recovery.propose(ctx(errorOf('rate_limit', 429), makeRequest('primary')))).toBeUndefined();
  });

  it('S8: carries the coded warning code for the UI', () => {
    expect(SUBSTITUTE_MODEL_STRATEGY).toBe('substitute_model');
  });

  it('S9: carries the swap endpoint/protocol into the rewritten request', async () => {
    const base = deps({ section: { defaultModel: 'sub/model' } });
    const recovery = createSubstituteModelRecovery({
      ...base,
      resolveSwap: () => ({
        model: { spec: { provider: 'other', name: 'sub/model' } },
        protocol: { base: {} as never, recoveryKey: 'swap-route' },
        endpoint: { baseUrl: 'https://other.example' },
      }),
    });
    const request = makeRequest('primary');
    const entry = await recovery.propose(ctx(errorOf('rate_limit', 429), request));
    const rewritten = entry!.rewrite!(request);
    expect(rewritten.model.spec.name).toBe('sub/model');
    expect(rewritten.protocol.recoveryKey).toBe('swap-route');
    expect(rewritten.endpoint?.baseUrl).toBe('https://other.example');
  });
});
