import { describe, expect, it, vi } from 'vitest';

import {
  createRecoveryMemory,
  type LlmRecoveryContext,
  type LlmRecoveryRecord,
} from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmErrorMessage } from '@moonshot-ai/core/llm/response';
import type {
  LlmEndpoint,
  LlmKeyRotationController,
  LlmRequest,
} from '@moonshot-ai/core/llm/request';

import type { IConfigService } from '#/app/config/config';
import type { IFlagService } from '#/app/flag/flag';
import { FALLBACK_MODEL_SECTION } from '#/features/providerCatalog/config/configSection';
import { createFallbackModelRecovery, type FallbackModelSwap } from '#/session/fallback/recovery';

function makeRequest(name: string): LlmRequest {
  return {
    protocol: { base: {} as never },
    model: { spec: { provider: 'test', name } },
    content: { messages: [] },
  };
}

function makeRoutedRequest(name: string): LlmRequest {
  return {
    ...makeRequest(name),
    protocol: { base: {} as never, recoveryKey: 'test-route' },
  };
}

function errorOf(kind: LlmErrorMessage['kind'], statusCode?: number): LlmErrorMessage {
  return statusCode === undefined
    ? ({ kind, message: kind } as LlmErrorMessage)
    : ({ kind, message: kind, statusCode } as LlmErrorMessage);
}

function ctx(args: {
  error: LlmErrorMessage;
  request: LlmRequest;
  appliedRecoveries?: readonly LlmRecoveryRecord[];
  endpoint?: LlmEndpoint;
}): LlmRecoveryContext {
  return {
    error: args.error,
    request: args.request,
    appliedRecoveries: args.appliedRecoveries ?? [],
    endpoint: args.endpoint,
    attempt: 1,
    maxAttempts: 10,
  };
}

function deps(options: {
  readonly fallback?: { model?: string; secondaryModel?: string };
  readonly enabled?: boolean;
  readonly overrides?: { fallback?: string; fallbackSecondary?: string };
  readonly resolve?: (request: LlmRequest, alias: string, thinking?: string) => FallbackModelSwap;
}): {
  readonly config: IConfigService;
  readonly flags: IFlagService;
  readonly profile: { getSessionModelOverride(kind: string): string | undefined };
  readonly resolveSwap: (request: LlmRequest, alias: string, thinking?: string) => FallbackModelSwap;
} {
  const resolveSwap =
    options.resolve ??
    ((_request: LlmRequest, alias: string, thinking?: string): FallbackModelSwap => ({
      model: {
        spec: { provider: 'test', name: alias },
        thinking: thinking === undefined ? undefined : { effort: thinking as never },
      },
    }));
  const config = {
    get: (domain: string) =>
      domain === FALLBACK_MODEL_SECTION ? options.fallback : undefined,
  } as unknown as IConfigService;
  const flags = { enabled: () => options.enabled ?? true } as unknown as IFlagService;
  return {
    config,
    flags,
    profile: {
      getSessionModelOverride: (kind: string) =>
        (options.overrides as Record<string, string | undefined> | undefined)?.[kind],
    },
    resolveSwap,
  };
}

function rotationController(keyCount: number): LlmKeyRotationController {
  return {
    providerName: 'test',
    keyCount,
    plan: () => undefined,
    rotate: async () => ({ outcome: 'unavailable' }),
  };
}

function endpointWithRotation(controller: LlmKeyRotationController | undefined): LlmEndpoint {
  return { credentials: { resolve: () => undefined, rotation: () => controller } };
}

function rotationRecord(action: string, failed = false): LlmRecoveryRecord {
  return { strategy: 'api_key_rotation', action, failed };
}

describe('createFallbackModelRecovery', () => {
  it('U1: proposes a model-switch rewrite on a provider error', async () => {
    const d = deps({ fallback: { model: 'fb1' } });
    const recovery = createFallbackModelRecovery(d);
    const request = makeRequest('primary');
    const entry = await recovery.propose(ctx({ error: errorOf('provider'), request }));
    expect(entry?.strategy).toBe('fallback_model');
    expect(entry?.action).toBe('fb1');
    const rewritten = entry?.rewrite ? entry.rewrite(request) : request;
    expect(rewritten.model.spec.name).toBe('fb1');
  });

  it('U2: proposes for timeout, network, and quota_exhausted', async () => {
    for (const kind of ['timeout', 'connection', 'quota_exhausted'] as const) {
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const entry = await recovery.propose(ctx({ error: errorOf(kind), request: makeRequest('primary') }));
      expect(entry?.action).toBe('fb1');
    }
  });

  it('U3: returns undefined when no fallback model is configured', async () => {
    const d = deps({ fallback: undefined });
    const recovery = createFallbackModelRecovery(d);
    expect(
      await recovery.propose(ctx({ error: errorOf('provider'), request: makeRequest('primary') })),
    ).toBeUndefined();
  });

  it('U3b: returns undefined when the flag is disabled', async () => {
    const d = deps({ fallback: { model: 'fb1' }, enabled: false });
    const recovery = createFallbackModelRecovery(d);
    expect(
      await recovery.propose(ctx({ error: errorOf('provider'), request: makeRequest('primary') })),
    ).toBeUndefined();
  });

  it('U4: yields to key rotation on rate_limit/auth while keys remain', async () => {
    for (const error of [errorOf('rate_limit', 429), errorOf('auth', 401)]) {
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const entry = await recovery.propose(
        ctx({
          error,
          request: makeRequest('primary'),
          endpoint: endpointWithRotation(rotationController(3)),
        }),
      );
      expect(entry).toBeUndefined();
    }
  });

  it('U5: claims the turn on rate_limit once rotation is exhausted', async () => {
    const d = deps({ fallback: { model: 'fb1' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({
        error: errorOf('rate_limit', 429),
        request: makeRequest('primary'),
        appliedRecoveries: [rotationRecord('k1'), rotationRecord('k2')],
        endpoint: endpointWithRotation(rotationController(3)),
      }),
    );
    expect(entry?.action).toBe('fb1');
  });

  it('U5b: claims the turn after a failed key rotation, including auth rejections', async () => {
    for (const error of [errorOf('rate_limit', 429), errorOf('auth', 401)]) {
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const entry = await recovery.propose(
        ctx({
          error,
          request: makeRequest('primary'),
          appliedRecoveries: [rotationRecord('k1', true)],
          endpoint: endpointWithRotation(rotationController(3)),
        }),
      );
      expect(entry?.action).toBe('fb1');
    }
  });

  it('U6: skips a tier equal to the current model', async () => {
    const d = deps({ fallback: { model: 'fb1', secondaryModel: 'fb2' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('timeout'), request: makeRequest('fb1') }),
    );
    expect(entry?.action).toBe('fb2');
  });

  it('U7: skips a tier whose alias cannot be resolved', async () => {
    const d = deps({
      fallback: { model: 'ghost', secondaryModel: 'fb2' },
      resolve: (_request, alias) => {
        if (alias === 'ghost') throw new Error('unknown alias');
        return { model: { spec: { provider: 'test', name: alias } } };
      },
    });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('provider'), request: makeRequest('primary') }),
    );
    expect(entry?.action).toBe('fb2');
  });

  it('U8: returns undefined once every tier has been tried', async () => {
    const d = deps({ fallback: { model: 'fb1', secondaryModel: 'fb2' } });
    const recovery = createFallbackModelRecovery(d);
    const applied: LlmRecoveryRecord[] = [
      { strategy: 'fallback_model', action: 'fb1' },
    ];
    const entry = await recovery.propose(
      ctx({
        error: errorOf('timeout'),
        request: makeRequest('fb2'),
        appliedRecoveries: applied,
      }),
    );
    expect(entry).toBeUndefined();
  });

  it('U9: the rewrite swaps the endpoint to the fallback provider', async () => {
    const d = deps({
      fallback: { model: 'fb1' },
      resolve: (_request, alias) => ({
        model: { spec: { provider: 'test', name: alias } },
        endpoint: { baseUrl: 'https://fallback.example' },
      }),
    });
    const recovery = createFallbackModelRecovery(d);
    const request: LlmRequest = {
      ...makeRequest('primary'),
      endpoint: { baseUrl: 'https://primary.example' },
    };
    const entry = await recovery.propose(ctx({ error: errorOf('provider'), request }));
    const rewritten = entry?.rewrite ? entry.rewrite(request) : request;
    expect(rewritten.endpoint?.baseUrl).toBe('https://fallback.example');
  });

  it('U10: a model-not-found 404 is eligible and yields to the secondary tier', async () => {
    const d = deps({ fallback: { model: 'fb1', secondaryModel: 'fb2' } });
    const recovery = createFallbackModelRecovery(d);
    const first = await recovery.propose(
      ctx({ error: errorOf('status', 404), request: makeRequest('primary') }),
    );
    expect(first?.action).toBe('fb1');
    const applied: LlmRecoveryRecord[] = [{ strategy: 'fallback_model', action: 'fb1' }];
    const second = await recovery.propose(
      ctx({
        error: {
          kind: 'status',
          message: 'Unknown Model, please check the model code',
          statusCode: 400,
        } as LlmErrorMessage,
        request: makeRequest('fb1'),
        appliedRecoveries: applied,
      }),
    );
    expect(second?.action).toBe('fb2');
  });

  it('ignores non-retryable client errors', async () => {
    const d = deps({ fallback: { model: 'fb1' } });
    const recovery = createFallbackModelRecovery(d);
    expect(
      await recovery.propose(ctx({ error: errorOf('unknown', 400), request: makeRequest('primary') })),
    ).toBeUndefined();
  });
});

describe('createFallbackModelRecovery server-side faults (US5)', () => {
  it('U11: proposes for 5xx status errors like [provider.api_error] fetch failed', async () => {
    for (const statusCode of [500, 502, 503, 504]) {
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const entry = await recovery.propose(
        ctx({ error: errorOf('status', statusCode), request: makeRequest('primary') }),
      );
      expect(entry?.action).toBe('fb1');
    }
  });

  it('U12: proposes for the overloaded kind', async () => {
    const d = deps({ fallback: { model: 'fb1' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('overloaded', 529), request: makeRequest('primary') }),
    );
    expect(entry?.action).toBe('fb1');
  });

  it('U13: still declines plain 4xx status errors', async () => {
    const d = deps({ fallback: { model: 'fb1' } });
    const recovery = createFallbackModelRecovery(d);
    for (const statusCode of [400, 422]) {
      expect(
        await recovery.propose(
          ctx({ error: errorOf('status', statusCode), request: makeRequest('primary') }),
        ),
      ).toBeUndefined();
    }
  });

  it('U16: transient failures do not arm a reservation', async () => {
    for (const kind of ['provider', 'timeout', 'connection', 'quota_exhausted'] as const) {
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const entry = await recovery.propose(
        ctx({ error: errorOf(kind), request: makeRequest('primary') }),
      );
      expect(entry?.reuse).toBeUndefined();
    }
  });

  it('U14: a server-fault proposal is persisted by the recovery memory and serves later requests', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const memory = createRecoveryMemory();
      const request = makeRoutedRequest('primary');

      const entry = await recovery.propose(ctx({ error: errorOf('status', 500), request }));
      expect(entry?.reuse?.key).toBeTypeOf('string');
      memory.record(request, entry!);

      const seeded = memory.read(request);
      expect(seeded).toHaveLength(1);
      const served = seeded[0]!.rewrite!(request);
      expect(served).not.toBe(request);
      expect(served.model.spec.name).toBe('fb1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('U15: the reservation expires after ten minutes and the primary is used again', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const d = deps({ fallback: { model: 'fb1' } });
      const recovery = createFallbackModelRecovery(d);
      const memory = createRecoveryMemory();
      const request = makeRoutedRequest('primary');

      const entry = await recovery.propose(ctx({ error: errorOf('status', 500), request }));
      memory.record(request, entry!);
      expect(memory.read(request)).toHaveLength(1);

      vi.setSystemTime(new Date('2026-01-01T00:10:00Z'));
      expect(entry?.rewrite!(request)).toBe(request);
      expect(memory.read(request)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('A6: fault serves the fallback, a tier advance re-arms the reserve, expiry returns to the primary', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const d = deps({ fallback: { model: 'fb1', secondaryModel: 'fb2' } });
      const recovery = createFallbackModelRecovery(d);
      const memory = createRecoveryMemory();
      const request = makeRoutedRequest('primary');

      const first = await recovery.propose(ctx({ error: errorOf('status', 500), request }));
      expect(first?.action).toBe('fb1');
      memory.record(request, first!);

      expect(
        memory.read(request).map((seeded) => seeded.rewrite!(request).model.spec.name),
      ).toEqual(['fb1']);

      vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));
      const advanced = await recovery.propose(
        ctx({
          error: errorOf('status', 500),
          request,
          appliedRecoveries: [{ strategy: 'fallback_model', action: 'fb1' }],
        }),
      );
      expect(advanced?.action).toBe('fb2');
      expect(advanced?.reuse?.key).toBe(first?.reuse?.key);
      memory.record(request, advanced!);

      expect(
        memory.read(request).map((seeded) => seeded.rewrite!(request).model.spec.name),
      ).toEqual(['fb2']);

      vi.setSystemTime(new Date('2026-01-01T00:15:00Z'));
      expect(memory.read(request)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('U18: a session fallback override reaches the recovery without config or flag', async () => {
    const d = deps({ fallback: undefined, enabled: false, overrides: { fallback: 'session/fb' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('provider'), request: makeRequest('primary') }),
    );
    expect(entry?.strategy).toBe('fallback_model');
    expect(entry?.action).toBe('session/fb');
  });

  it('U19: the session fallback override outranks the configured fallback alias', async () => {
    const d = deps({ fallback: { model: 'config/fb' }, overrides: { fallback: 'session/fb' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('provider'), request: makeRequest('primary') }),
    );
    expect(entry?.action).toBe('session/fb');
  });

  it('U20: a session fallbackSecondary override is usable without config', async () => {
    const d = deps({ fallback: undefined, overrides: { fallbackSecondary: 'session/fb2' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({ error: errorOf('provider'), request: makeRequest('primary') }),
    );
    expect(entry?.action).toBe('session/fb2');
  });

  it('U21: the secondary override applies after the primary override is tried', async () => {
    const d = deps({
      fallback: undefined,
      overrides: { fallback: 'session/fb', fallbackSecondary: 'session/fb2' },
    });
    const recovery = createFallbackModelRecovery(d);
    const first = await recovery.propose(
      ctx({ error: errorOf('provider'), request: makeRequest('primary') }),
    );
    expect(first?.action).toBe('session/fb');
    const second = await recovery.propose(
      ctx({
        error: errorOf('provider'),
        request: makeRequest('primary'),
        appliedRecoveries: [{ strategy: 'fallback_model', action: 'session/fb' }],
      }),
    );
    expect(second?.action).toBe('session/fb2');
  });

  it('U22: the fallback override still yields to key rotation while keys remain', async () => {
    const d = deps({ fallback: undefined, overrides: { fallback: 'session/fb' } });
    const recovery = createFallbackModelRecovery(d);
    const entry = await recovery.propose(
      ctx({
        error: errorOf('rate_limit', 429),
        request: makeRequest('primary'),
        endpoint: endpointWithRotation(rotationController(3)),
      }),
    );
    expect(entry).toBeUndefined();
  });

  it('U17: the fallback strategy maps to a coded user-visible warning', async () => {
    const mod = await import('#/session/fallback/recovery');
    expect(mod.FALLBACK_MODEL_STRATEGY).toBe('fallback_model');
    expect(mod.FALLBACK_MODEL_WARNING_CODE).toBe('fallback-model');
  });
});