import { describe, expect, it, vi } from 'vitest';

import type { LlmRecoveryContext, LlmRecoveryRecord } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmCredentialProvider, LlmKeyRotationController } from '@moonshot-ai/core/llm/request';
import type { LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';
import { keyRotationRecovery } from '#/credentials/keyRotationRecovery';

const NEXT_KEY = { keyId: 'key2', name: 'personal' };

function controller(overrides: Partial<LlmKeyRotationController> = {}): LlmKeyRotationController {
  return {
    providerName: 'kilo',
    keyCount: 3,
    plan: () => ({ ...NEXT_KEY }),
    rotate: () => Promise.resolve({ outcome: 'rotated', ...NEXT_KEY }),
    ...overrides,
  };
}

function rotationProvider(rotation: LlmKeyRotationController | undefined): LlmCredentialProvider {
  return { resolve: () => undefined, rotation: () => rotation };
}

function context(args: {
  error: LlmRemoteErrorMessage;
  attempt?: number;
  maxAttempts?: number;
  appliedRecoveries?: readonly LlmRecoveryRecord[];
  rotation?: LlmKeyRotationController;
}): LlmRecoveryContext {
  return {
    error: args.error,
    request: {} as LlmRecoveryContext['request'],
    appliedRecoveries: args.appliedRecoveries ?? [],
    attempt: args.attempt ?? 1,
    maxAttempts: args.maxAttempts ?? 10,
    endpoint: { credentials: rotationProvider(args.rotation ?? controller()) },
  };
}

function statusError(statusCode: number, kind: 'status' | 'rate_limit' = 'status'): LlmRemoteErrorMessage {
  return {
    kind,
    message: `status ${statusCode}`,
    statusCode,
    requestId: null,
    retryAfterMs: null,
    headers: null,
  };
}

function authKindError(statusCode: number): LlmRemoteErrorMessage {
  return { ...statusFields(), kind: 'auth', message: `auth ${statusCode}`, statusCode };
}

const refused = statusError(403);
const rateLimited = statusError(429, 'rate_limit');

describe('keyRotationRecovery qualification', () => {
  it('proposes on a 403 at the first attempt', () => {
    expect(keyRotationRecovery.propose(context({ error: refused }))).toMatchObject({
      strategy: 'api_key_rotation',
      action: NEXT_KEY.keyId,
    });
  });

  it('proposes on a 403 at the last allowed attempt', () => {
    expect(
      keyRotationRecovery.propose(context({ error: refused, attempt: 10, maxAttempts: 10 })),
    ).toMatchObject({ strategy: 'api_key_rotation' });
  });

  it('declines a 429 while one attempt of budget is left', () => {
    expect(
      keyRotationRecovery.propose(context({ error: rateLimited, attempt: 9, maxAttempts: 10 })),
    ).toBeUndefined();
  });

  it('proposes on a 429 once the attempt budget is exhausted', () => {
    expect(
      keyRotationRecovery.propose(context({ error: rateLimited, attempt: 10, maxAttempts: 10 })),
    ).toMatchObject({ strategy: 'api_key_rotation' });
  });

  it.each([500, 502, 503, 504, 529])(
    'proposes on a transient %i when server-error rotation is on',
    (code) => {
      expect(
        keyRotationRecovery.propose(
          context({
            error: statusError(code),
            rotation: controller({ rotateKeys: false, rotateKeysOnServerErrors: true }),
          }),
        ),
      ).toMatchObject({ strategy: 'api_key_rotation', action: NEXT_KEY.keyId });
    },
  );

  it('declines a transient 5xx when server-error rotation is off', () => {
    expect(
      keyRotationRecovery.propose(
        context({
          error: statusError(503),
          rotation: controller({ rotateKeys: true, rotateKeysOnServerErrors: false }),
        }),
      ),
    ).toBeUndefined();
  });

  it('declines a 403 when rotateKeys is off but server-error rotation is on', () => {
    expect(
      keyRotationRecovery.propose(
        context({
          error: statusError(403),
          rotation: controller({ rotateKeys: false, rotateKeysOnServerErrors: true }),
        }),
      ),
    ).toBeUndefined();
  });

  it('declines an exhausted 429 when rotateKeys is off even with server-error rotation on', () => {
    expect(
      keyRotationRecovery.propose(
        context({
          error: rateLimited,
          attempt: 10,
          maxAttempts: 10,
          rotation: controller({ rotateKeys: false, rotateKeysOnServerErrors: true }),
        }),
      ),
    ).toBeUndefined();
  });

  it.each([501, 505])('declines a non-transient %i under any flag combination', (code) => {
    expect(
      keyRotationRecovery.propose(
        context({
          error: statusError(code),
          rotation: controller({ rotateKeys: true, rotateKeysOnServerErrors: true }),
        }),
      ),
    ).toBeUndefined();
  });

  it('exhausts on transient 5xx like on 403', () => {
    const threeKeys = controller({ keyCount: 3, rotateKeys: false, rotateKeysOnServerErrors: true });
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(503), rotation: threeKeys, appliedRecoveries: rotationRecords(2) }),
      ),
    ).toBeUndefined();
    expect(
      keyRotationRecovery.exhausted?.(
        context({ error: statusError(503), rotation: threeKeys, appliedRecoveries: rotationRecords(2) }),
      ),
    ).toEqual({
      strategy: 'api_key_rotation',
      action: 'exhausted',
      detail: 'kilo: all 3 configured keys were tried',
    });
  });

  it('never rotates on 5xx with a legacy controller that reports no flags', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(503), rotation: controller() }),
      ),
    ).toBeUndefined();
  });

  it('names the provider and target key without the secret for a 5xx', () => {
    const proposal = keyRotationRecovery.propose(
      context({
        error: statusError(503),
        rotation: controller({ rotateKeys: false, rotateKeysOnServerErrors: true }),
      }),
    );
    expect(proposal?.detail).toBe('kilo → personal (key2)');
    expect(proposal?.detail).not.toContain('sk-');
  });

  it('proposes on a 401 at the last allowed attempt', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(401), attempt: 10, maxAttempts: 10 }),
      ),
    ).toMatchObject({ strategy: 'api_key_rotation' });
  });

  it('proposes on a 401 at the first attempt', () => {
    expect(keyRotationRecovery.propose(context({ error: statusError(401) }))).toMatchObject({
      strategy: 'api_key_rotation',
      action: NEXT_KEY.keyId,
    });
  });

  it('proposes on an auth-kind 401', () => {
    expect(keyRotationRecovery.propose(context({ error: authKindError(401) }))).toMatchObject({
      strategy: 'api_key_rotation',
      action: NEXT_KEY.keyId,
    });
  });

  it('proposes on an auth-kind 403', () => {
    expect(keyRotationRecovery.propose(context({ error: authKindError(403) }))).toMatchObject({
      strategy: 'api_key_rotation',
    });
  });

  it('declines for a non-auth 4xx status', () => {
    expect(keyRotationRecovery.propose(context({ error: statusError(402) }))).toBeUndefined();
  });

  it('keeps the rate-limit rotation while a 401 rotates on the first attempt', () => {
    expect(
      keyRotationRecovery.propose(context({ error: rateLimited, attempt: 9, maxAttempts: 10 })),
    ).toBeUndefined();
    expect(
      keyRotationRecovery.propose(context({ error: rateLimited, attempt: 10, maxAttempts: 10 })),
    ).toMatchObject({ strategy: 'api_key_rotation' });
    expect(keyRotationRecovery.propose(context({ error: statusError(401) }))).toMatchObject({
      strategy: 'api_key_rotation',
    });
  });

  it('declines for a quota-exhausted failure', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: { kind: 'quota_exhausted', message: 'quota', ...statusFields() } }),
      ),
    ).toBeUndefined();
  });

  it('declines for a context-overflow failure', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: { kind: 'context_overflow', message: 'too long', ...statusFields() } }),
      ),
    ).toBeUndefined();
  });

  it('declines for a transport failure', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: { kind: 'connection', message: 'socket closed' } }),
      ),
    ).toBeUndefined();
  });

  it('declines a 401 once keyCount - 1 rotations were applied to this step', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(401), appliedRecoveries: rotationRecords(2) }),
      ),
    ).toBeUndefined();
  });

  it('still proposes a 401 while only keyCount - 2 rotations were applied to this step', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(401), appliedRecoveries: rotationRecords(1) }),
      ),
    ).toMatchObject({ strategy: 'api_key_rotation' });
  });
});

function statusFields(): {
  statusCode: number;
  requestId: null;
  retryAfterMs: null;
  headers: null;
} {
  return { statusCode: 500, requestId: null, retryAfterMs: null, headers: null };
}

describe('keyRotationRecovery cycle bound', () => {
  it('declines when the credential provider exposes no rotation controller', () => {
    const ctx = context({ error: refused });
    expect(
      keyRotationRecovery.propose({ ...ctx, endpoint: { credentials: { resolve: () => undefined } } }),
    ).toBeUndefined();
  });

  it('declines once keyCount - 1 rotations were applied to this step', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: refused, appliedRecoveries: rotationRecords(2) }),
      ),
    ).toBeUndefined();
  });

  it('still proposes while only keyCount - 2 rotations were applied to this step', () => {
    expect(
      keyRotationRecovery.propose(
        context({ error: refused, appliedRecoveries: rotationRecords(1) }),
      ),
    ).toMatchObject({ strategy: 'api_key_rotation' });
  });

  it('declines once a rotation of this step failed to apply', () => {
    expect(
      keyRotationRecovery.propose(
        context({
          error: refused,
          appliedRecoveries: [
            { strategy: 'api_key_rotation', action: 'key2', detail: 'failed', failed: true },
          ],
        }),
      ),
    ).toBeUndefined();
  });
});

describe('keyRotationRecovery exhaustion', () => {
  it('reports the provider and the key count once every key was tried on a 401', () => {
    expect(
      keyRotationRecovery.exhausted?.(
        context({ error: statusError(401), appliedRecoveries: rotationRecords(2) }),
      ),
    ).toEqual({
      strategy: 'api_key_rotation',
      action: 'exhausted',
      detail: 'kilo: all 3 configured keys were tried',
    });
  });

  it('stays silent while a key is still untried in this step', () => {
    expect(
      keyRotationRecovery.exhausted?.(
        context({ error: statusError(401), appliedRecoveries: rotationRecords(1) }),
      ),
    ).toBeUndefined();
  });

  it('stays silent when no rotation was applied to this step', () => {
    expect(
      keyRotationRecovery.exhausted?.(context({ error: statusError(401) })),
    ).toBeUndefined();
  });

  it('stays silent for a failure that never qualified for rotation', () => {
    expect(
      keyRotationRecovery.exhausted?.(
        context({ error: statusError(402), appliedRecoveries: rotationRecords(2) }),
      ),
    ).toBeUndefined();
  });

  it('stays silent when the step only holds a rotation that failed to apply', () => {
    expect(
      keyRotationRecovery.exhausted?.(
        context({
          error: refused,
          rotation: controller({ keyCount: 2 }),
          appliedRecoveries: [{ strategy: 'api_key_rotation', action: 'key2', failed: true }],
        }),
      ),
    ).toBeUndefined();
  });

  it('stays silent when the credential provider exposes no rotation controller', () => {
    const ctx = context({ error: refused, appliedRecoveries: rotationRecords(2) });
    expect(
      keyRotationRecovery.exhausted?.({ ...ctx, endpoint: { credentials: { resolve: () => undefined } } }),
    ).toBeUndefined();
  });

  it('reports no key value', () => {
    const record = keyRotationRecovery.exhausted?.(
      context({ error: refused, appliedRecoveries: rotationRecords(2) }),
    );
    expect(record?.detail).not.toContain('sk-');
  });
});

function rotationRecords(count: number): LlmRecoveryRecord[] {
  return Array.from({ length: count }, () => ({
    strategy: 'api_key_rotation',
    action: 'key1',
  }));
}

describe('keyRotationRecovery proposal', () => {
  it('awaits the controller rotate call for the planned key before the next attempt', async () => {
    const rotate = vi.fn(() => Promise.resolve({ outcome: 'rotated' as const, ...NEXT_KEY }));
    const proposal = keyRotationRecovery.propose(
      context({ error: refused, rotation: controller({ rotate }) }),
    );

    const pending = proposal?.beforeNextAttempt?.();
    expect(rotate).toHaveBeenCalledWith(NEXT_KEY.keyId);
    await pending;
  });

  it('names the provider and the target key without the key value', () => {
    const proposal = keyRotationRecovery.propose(context({ error: refused }));
    expect(proposal?.detail).toBe('kilo → personal (key2)');
    expect(proposal?.detail).not.toContain('sk-');
  });

  it('names the provider and the target key without the key value for a 401', () => {
    const proposal = keyRotationRecovery.propose(context({ error: statusError(401) }));
    expect(proposal?.detail).toBe('kilo → personal (key2)');
    expect(proposal?.detail).not.toContain('sk-');
  });

  it('rejects when the controller reports the planned key is no longer available', async () => {
    const proposal = keyRotationRecovery.propose(
      context({
        error: refused,
        rotation: controller({ rotate: () => Promise.resolve({ outcome: 'unavailable' }) }),
      }),
    );

    await expect(proposal?.beforeNextAttempt?.()).rejects.toThrow(
      'key rotation for kilo is no longer available',
    );
  });
});

describe('acceptance: per-flag matrices, exhaustion bound and report', () => {
  it('A3 only the new flag rotates a 503 but not a 403 or an exhausted 429', () => {
    const onlyNew = controller({ rotateKeys: false, rotateKeysOnServerErrors: true });
    expect(
      keyRotationRecovery.propose(context({ error: statusError(503), rotation: onlyNew })),
    ).toBeDefined();
    expect(
      keyRotationRecovery.propose(context({ error: statusError(403), rotation: onlyNew })),
    ).toBeUndefined();
    expect(
      keyRotationRecovery.propose(
        context({ error: rateLimited, attempt: 10, maxAttempts: 10, rotation: onlyNew }),
      ),
    ).toBeUndefined();
  });

  it('A4 only rotate_keys rotates 403 and an exhausted 429 but not a 503', () => {
    const onlyOld = controller({ rotateKeys: true, rotateKeysOnServerErrors: false });
    expect(
      keyRotationRecovery.propose(context({ error: statusError(403), rotation: onlyOld })),
    ).toBeDefined();
    expect(
      keyRotationRecovery.propose(
        context({ error: rateLimited, attempt: 10, maxAttempts: 10, rotation: onlyOld }),
      ),
    ).toBeDefined();
    expect(
      keyRotationRecovery.propose(context({ error: statusError(503), rotation: onlyOld })),
    ).toBeUndefined();
  });

  it('A5 5xx exhaustion stops at the cycle bound and reports all keys tried without looping', () => {
    const threeKeys = controller({ keyCount: 3, rotateKeys: false, rotateKeysOnServerErrors: true });
    const applied = rotationRecords(2);
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(503), rotation: threeKeys, appliedRecoveries: applied }),
      ),
    ).toBeUndefined();
    expect(
      keyRotationRecovery.propose(
        context({ error: statusError(503), rotation: threeKeys, appliedRecoveries: applied }),
      ),
    ).toBeUndefined();
    expect(
      keyRotationRecovery.exhausted?.(
        context({ error: statusError(503), rotation: threeKeys, appliedRecoveries: applied }),
      ),
    ).toMatchObject({ action: 'exhausted', detail: 'kilo: all 3 configured keys were tried' });
  });

  it('A7 the 5xx rotation report names the provider and key and carries no secret', () => {
    const proposal = keyRotationRecovery.propose(
      context({
        error: statusError(503),
        rotation: controller({ rotateKeys: false, rotateKeysOnServerErrors: true }),
      }),
    );
    expect(proposal?.detail).toContain('kilo');
    expect(proposal?.detail).toContain('personal');
    expect(proposal?.detail).not.toContain('sk-');
  });
});
