import { describe, expect, it } from 'vitest';

import type { AgentHandle, Klient, RotateApiKeyResult, SessionHandle } from '@moonshot-ai/klient';

import {
  ACP_BUILTIN_SLASH_COMMANDS,
  isAcpBuiltinSlashCommand,
  runBuiltinSlashCommand,
  type BuiltinCommandDeps,
} from '../src/builtin-commands';

function deps(
  rotate: (input?: { provider?: string }) => Promise<RotateApiKeyResult>,
): BuiltinCommandDeps {
  return {
    klient: {} as Klient,
    session: {} as SessionHandle,
    agent: { rotateApiKey: rotate } as unknown as AgentHandle,
    sessionId: 'session-1',
    modelId: 'model-x',
    thinkingEnabled: false,
    modeId: 'default',
    availableCommands: ACP_BUILTIN_SLASH_COMMANDS as unknown as BuiltinCommandDeps['availableCommands'],
  };
}

describe('/rotate builtin command', () => {
  it('is advertised as a builtin slash command', () => {
    expect(isAcpBuiltinSlashCommand('rotate')).toBe(true);
    expect(ACP_BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain('rotate');
  });

  it('reports provider, previous key, new key and the position of keyCount', async () => {
    const text = await runBuiltinSlashCommand(
      'rotate',
      deps(async () => ({
        outcome: 'rotated',
        provider: 'kilo',
        previousKeyId: 'key1',
        previousName: 'work',
        keyId: 'key2',
        name: 'personal',
        position: 2,
        keyCount: 8,
      })),
    );

    expect(text).toContain('kilo');
    expect(text).toContain('work');
    expect(text).toContain('personal');
    expect(text).toContain('2 of 8');
  });

  it('forwards a named provider argument', async () => {
    let received: string | undefined;
    const text = await runBuiltinSlashCommand(
      'rotate',
      deps(async (input) => {
        received = input?.provider;
        return { outcome: 'unavailable', provider: input?.provider ?? '', reason: 'unknown-provider' };
      }),
      'other',
    );

    expect(received).toBe('other');
    expect(text).toContain('other');
  });

  it('explains each ineligible reason distinctly and names the provider', async () => {
    const cases: Array<[RotateApiKeyResult, RegExp]> = [
      [{ outcome: 'unavailable', provider: 'kilo', reason: 'rotate-keys-off' }, /rotate_keys/i],
      [{ outcome: 'unavailable', provider: 'kilo', reason: 'single-key' }, /single key/i],
      [{ outcome: 'unavailable', provider: 'kilo', reason: 'managed-provider' }, /managed/i],
      [{ outcome: 'unavailable', provider: 'kilo', reason: 'oauth-provider' }, /oauth/i],
      [{ outcome: 'unavailable', provider: 'ghost', reason: 'unknown-provider' }, /unknown provider/i],
      [{ outcome: 'unavailable', provider: 'kilo', reason: 'no-active-key' }, /no active key/i],
    ];

    for (const [result, pattern] of cases) {
      const text = await runBuiltinSlashCommand('rotate', deps(async () => result));
      expect(text).toMatch(pattern);
      expect(text).toContain(result.provider);
    }
  });

  it('reports already-advanced as a no-op move', async () => {
    const text = await runBuiltinSlashCommand(
      'rotate',
      deps(async () => ({ outcome: 'already-advanced', provider: 'kilo', keyId: 'key2', name: 'personal' })),
    );

    expect(text).toContain('kilo');
    expect(text).toContain('personal');
    expect(text).toMatch(/already/i);
  });
});

function compactDeps(
  compact: (input?: { instruction?: string; withHandoff?: boolean }) => Promise<boolean>,
): BuiltinCommandDeps {
  return {
    klient: {} as Klient,
    session: {} as SessionHandle,
    agent: { compact } as unknown as AgentHandle,
    sessionId: 'session-1',
    modelId: 'model-x',
    thinkingEnabled: false,
    modeId: 'default',
    availableCommands: ACP_BUILTIN_SLASH_COMMANDS as unknown as BuiltinCommandDeps['availableCommands'],
  };
}

describe('/compact-with-handoff builtin command', () => {
  it('is advertised as a builtin slash command', () => {
    expect(isAcpBuiltinSlashCommand('compact-with-handoff')).toBe(true);
    expect(ACP_BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain('compact-with-handoff');
  });

  it('reaches compact() with withHandoff: true', async () => {
    const calls: Array<{ instruction?: string; withHandoff?: boolean }> = [];
    const text = await runBuiltinSlashCommand(
      'compact-with-handoff',
      compactDeps(async (input) => {
        calls.push(input ?? {});
        return true;
      }),
    );

    expect(calls).toEqual([{ instruction: undefined, withHandoff: true }]);
    expect(text).toMatch(/handoff document/i);
  });

  it('forwards custom instructions alongside withHandoff', async () => {
    const calls: Array<{ instruction?: string; withHandoff?: boolean }> = [];
    await runBuiltinSlashCommand(
      'compact-with-handoff',
      compactDeps(async (input) => {
        calls.push(input ?? {});
        return true;
      }),
      'keep the plan',
    );

    expect(calls).toEqual([{ instruction: 'keep the plan', withHandoff: true }]);
  });
});