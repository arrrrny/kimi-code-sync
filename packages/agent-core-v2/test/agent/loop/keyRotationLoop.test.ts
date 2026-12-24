import { httpError, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { WarningIssued } from '#/agent/profile/profileOps';
import { IEventBus } from '#/app/event/eventBus';

import { createTestAgent, useTestkitModel, type TestAgentOptions } from '../../harness';

describe('Agent loop key rotation', () => {
  const model = useTestkitModel();

  it('rotates to the next key when the provider reports the token is invalid', async () => {
    const local = createTestAgent({
      model: model(),
      initialConfig: {
        defaultModel: 'primary-model',
        providers: {
          'test-provider': {
            type: 'kimi',
            apiKey: 'sk-legacy-key',
            baseUrl: 'https://api.example.test/v1',
            rotateKeys: true,
            activeApiKeyId: 'k1',
            apiKeys: {
              k1: { key: 'sk-live-SECRET-ONE', name: 'primary' },
              k2: { key: 'sk-live-SECRET-TWO', name: 'personal' },
              k3: { key: 'sk-live-SECRET-THREE', name: 'backup' },
            },
          },
        },
        models: {
          'primary-model': {
            provider: 'test-provider',
            model: 'primary-wire-model',
            maxContextSize: 128_000,
            maxOutputSize: 4_096,
            capabilities: ['thinking', 'tool_use'],
          },
        },
        loopControl: { maxAttemptsPerStep: 3 },
      },
    } as unknown as TestAgentOptions);
    try {
      await local.restorePersisted();
      const warnings: WarningIssued[] = [];
      const subscription = local.get(IEventBus).subscribe((event) => {
        if (event instanceof WarningIssued) warnings.push(event);
      });
      model().script(
        httpError(401, { message: 'invalid authentication token' }),
        say('answered on the next key'),
      );

      await local.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await local.untilTurnEnd();
      subscription.dispose();

      const rotations = warnings.filter((warning) => warning.code === 'api-key-rotation');
      expect(rotations).toHaveLength(1);
      expect(rotations[0]?.message).toContain('personal');
      expect(rotations[0]?.message).toContain('k2');
      expect(rotations[0]?.message).not.toContain('sk-live-SECRET-ONE');
      expect(rotations[0]?.message).not.toContain('sk-live-SECRET-TWO');
    } finally {
      await local.dispose();
    }
  });
});
