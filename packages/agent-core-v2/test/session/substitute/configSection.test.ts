
import { describe, expect, it } from 'vitest';

import type { IConfigService } from '#/app/config/config';
import type { IFlagService } from '#/app/flag/flag';
import {
  DEFAULT_SUBSTITUTE_MODEL_COOLDOWN_MS,
  SUBSTITUTE_MODEL_SECTION,
  resolveSubstituteCooldownMs,
  resolveSubstituteModelAlias,
} from '#/session/substitute/configSection';
import { SUBSTITUTE_MODEL_FLAG_ID } from '#/session/substitute/flag';

function stubs(
  section: Record<string, unknown> | undefined,
  flagEnabled = true,
): { config: IConfigService; flags: IFlagService } {
  const config = {
    get: (domain: string) =>
      domain === SUBSTITUTE_MODEL_SECTION ? section : undefined,
  } as unknown as IConfigService;
  const flags = {
    enabled: (id: string) => flagEnabled && id === SUBSTITUTE_MODEL_FLAG_ID,
  } as unknown as IFlagService;
  return { config, flags };
}

describe('resolveSubstituteModelAlias', () => {
  it('returns undefined when the flag is disabled', () => {
    const { config, flags } = stubs({ defaultModel: 'sub/model' }, false);
    expect(resolveSubstituteModelAlias(config, flags)).toBeUndefined();
  });

  it('returns the configured default model when the flag is on', () => {
    const { config, flags } = stubs({ defaultModel: 'sub/model' });
    expect(resolveSubstituteModelAlias(config, flags)).toBe('sub/model');
  });

  it('prefers a session override over the configured default, flag off', () => {
    const { config, flags } = stubs({ defaultModel: 'sub/model' }, false);
    expect(resolveSubstituteModelAlias(config, flags, { substituteAlias: 'session/sub' })).toBe(
      'session/sub',
    );
  });

  it('prefers a session override over the configured default, flag on', () => {
    const { config, flags } = stubs({ defaultModel: 'sub/model' });
    expect(resolveSubstituteModelAlias(config, flags, { substituteAlias: 'session/sub' })).toBe(
      'session/sub',
    );
  });
});

describe('resolveSubstituteCooldownMs', () => {
  it('falls back to the default cooldown', () => {
    const { config, flags } = stubs(undefined);
    expect(resolveSubstituteCooldownMs(config, flags)).toBe(DEFAULT_SUBSTITUTE_MODEL_COOLDOWN_MS);
  });

  it('reads the configured cooldown', () => {
    const { config, flags } = stubs({ cooldownMs: 60_000 });
    expect(resolveSubstituteCooldownMs(config, flags)).toBe(60_000);
  });
});
