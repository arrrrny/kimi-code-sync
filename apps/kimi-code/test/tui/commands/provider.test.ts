import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  type ModelAlias,
  type ProviderConfig,
  type RefreshProviderModelsResponse,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands';
import {
  handleProviderCommand,
  handleRefreshCatalogCommand,
  setDefaultModel,
} from '#/tui/commands/provider';
import { promptApiKey, promptKeyProxyUrl } from '#/tui/commands/prompts';

const ESC = String.fromCodePoint(27);

type MountedPanel = {
  handleInput: (data: string) => void;
  render: (width: number) => string[];
};

function makeFlowHost(providers: Record<string, ProviderConfig> = {}) {
  const mounts: MountedPanel[] = [];
  const snapshot: { providers: Record<string, ProviderConfig> } = { providers };
  const replaceConfigSections = vi.fn(async (sections: Record<string, unknown>) => {
    snapshot.providers = sections['providers'] as Record<string, ProviderConfig>;
  });
  const setConfig = vi.fn(async (patch: Record<string, unknown>) => {
    snapshot.providers = patch['providers'] as Record<string, ProviderConfig>;
    return patch;
  });
  const appState: Record<string, unknown> = {
    availableProviders: snapshot.providers,
    availableModels: {},
    model: 'acme/m1',
  };
  const host = {
    state: { appState },
    beginAuthBlock: vi.fn(() => () => {}),
    harness: {
      supportsAtomicSectionReplace: () => true,
      replaceConfigSections,
      setConfig,
      getConfig: vi.fn(async () => ({ providers: snapshot.providers })),
    },
    authFlow: {
      refreshConfigAfterLogin: vi.fn(async () => {
        appState['availableProviders'] = snapshot.providers;
        return false;
      }),
    },
    restoreEditor: vi.fn(),
    mountEditorReplacement: vi.fn((panel: MountedPanel) => {
      mounts.push(panel);
    }),
    showError: vi.fn(),
    showStatus: vi.fn(),
    showNotice: vi.fn(),
    track: vi.fn(),
  } as unknown as SlashCommandHost & {
    harness: { replaceConfigSections: ReturnType<typeof vi.fn>; setConfig: ReturnType<typeof vi.fn> };
    showError: ReturnType<typeof vi.fn>;
    showStatus: ReturnType<typeof vi.fn>;
  };

  const nextMount = async (index: number): Promise<MountedPanel> => {
    await vi.waitFor(() => {
      expect(mounts.length).toBeGreaterThan(index);
    });
    return mounts[index]!;
  };

  return { host, mounts, nextMount, replaceConfigSections, setConfig, snapshot };
}

function submit(panel: MountedPanel, value: string): void {
  if (value.length > 0) panel.handleInput(value);
  panel.handleInput('\r');
}


function makeHost(
  options: {
    refreshReachedLiveSession?: boolean;
    activateReachedLiveSession?: boolean;
  } = {},
) {
  const appState = {
    availableModels: {
      opus: {
        provider: 'compatible',
        model: 'claude-opus-4-7',
        maxContextSize: 200_000,
      } as unknown as ModelAlias,
      k2: {
        provider: 'managed:kimi-code',
        model: 'effort-model',
        maxContextSize: 200_000,
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      } as unknown as ModelAlias,
    },
    availableProviders: {
      compatible: { type: 'anthropic' },
      'managed:kimi-code': { type: 'kimi' },
    },
  };
  const host = {
    state: { appState },
    waitForSessionAssembly: vi.fn(async () => {}),
    harness: {
      setConfig: vi.fn(async () => ({})),
    },
    authFlow: {
      refreshConfigAfterLogin: vi.fn(async () => options.refreshReachedLiveSession === true),
      activateModelAfterLogin: vi.fn(async () => options.activateReachedLiveSession === true),
    },
    track: vi.fn(),
    showStatus: vi.fn(),
  } as unknown as SlashCommandHost & {
    harness: { setConfig: ReturnType<typeof vi.fn> };
    authFlow: {
      refreshConfigAfterLogin: ReturnType<typeof vi.fn>;
      activateModelAfterLogin: ReturnType<typeof vi.fn>;
    };
    waitForSessionAssembly: ReturnType<typeof vi.fn>;
    track: ReturnType<typeof vi.fn>;
  };
  return { host };
}

describe('promptApiKey', () => {
  it('releases auth blocked when the API key prompt is replaced', async () => {
    let replace: (() => void) | undefined;
    const release = vi.fn();
    const host = {
      beginAuthBlock: vi.fn(() => release),
      mountEditorReplacement: vi.fn(
        (
          _dialog: unknown,
          _onDisplaced: unknown,
          onReplaced: (() => void) | undefined,
        ) => {
          replace = onReplaced;
        },
      ),
      restoreEditor: vi.fn(),
    } as unknown as SlashCommandHost;

    const prompt = promptApiKey(host, 'Example provider');
    expect(replace).toBeDefined();
    replace!();

    await expect(prompt).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('holds auth blocked until the prompt resolves', async () => {
    const release = vi.fn();
    const host = {
      beginAuthBlock: vi.fn(() => release),
      mountEditorReplacement: vi.fn((dialog: { handleInput(data: string): void }) => {
        dialog.handleInput('YOUR_API_KEY');
        dialog.handleInput('\r');
      }),
      restoreEditor: vi.fn(),
    } as unknown as SlashCommandHost;

    const prompt = promptApiKey(host, 'Example provider');
    expect(host.beginAuthBlock).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    await expect(prompt).resolves.toBe('YOUR_API_KEY');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('setDefaultModel', () => {
  it('applies an above-default pick to the runtime when only the default effort persists', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'k2', 'max');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'k2',
      thinking: { enabled: true, effort: 'high' },
    });
    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('k2', 'max');
    expect(
      host.authFlow.activateModelAfterLogin.mock.invocationCallOrder[0]!,
    ).toBeGreaterThan(host.authFlow.refreshConfigAfterLogin.mock.invocationCallOrder[0]!);
    expect(host.track).toHaveBeenCalledWith('model_switch', { model: 'k2' });
  });

  it('persists an above-default pick as picked for another provider model', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true, effort: 'xhigh' },
    });
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
  });

  it('does not re-apply the effort when the pick persists', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'high');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true, effort: 'high' },
    });
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
  });

  it('does not re-apply a boolean on pick', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'on');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true },
    });
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
  });

  it('leaves model_switch to the engine when activation changed the bound alias', async () => {
    const { host } = makeHost({ refreshReachedLiveSession: true });

    await setDefaultModel(host, 'opus', 'high');

    expect(host.track).not.toHaveBeenCalled();
  });

  it('leaves model_switch to the engine when a lazy session came live mid-flow and rebounded', async () => {
    const { host } = makeHost({ activateReachedLiveSession: true });

    await setDefaultModel(host, 'k2', 'max');

    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('k2', 'max');
    expect(host.track).not.toHaveBeenCalled();
  });

  it('emits model_switch when a v1-created session only rebinds the same alias', async () => {
    const { host } = makeHost({
      refreshReachedLiveSession: false,
      activateReachedLiveSession: false,
    });

    await setDefaultModel(host, 'k2', 'max');

    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('k2', 'max');
    expect(host.track).toHaveBeenCalledWith('model_switch', { model: 'k2' });
  });

  it('waits for an in-flight lazy creation before activating (v2)', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'high');

    expect(host.waitForSessionAssembly).toHaveBeenCalled();
    expect(
      host.waitForSessionAssembly.mock.invocationCallOrder[0]!,
    ).toBeLessThan(host.harness.setConfig.mock.invocationCallOrder[0]!);
  });

  it('skips the follow-up activation and forwards the picked effort when the gate owns the switch', async () => {
    const { host } = makeHost();
    host.authFlow.refreshConfigAfterLogin = vi.fn(async () => 'gated' as const);

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.authFlow.refreshConfigAfterLogin).toHaveBeenCalledWith('xhigh');
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
  });
});

function makeRefreshHost(result: RefreshProviderModelsResponse | Error) {
  const spinner = { stop: vi.fn() };
  const host = {
    showProgressSpinner: vi.fn(() => spinner),
    showStatus: vi.fn(),
    showError: vi.fn(),
    authFlow: {
      refreshProviderModels: vi.fn(async () => {
        if (result instanceof Error) throw result;
        return result;
      }),
    },
    modelMigration: { retire: vi.fn(async () => {}) },
  } as unknown as SlashCommandHost & {
    showProgressSpinner: ReturnType<typeof vi.fn>;
    showStatus: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    authFlow: { refreshProviderModels: ReturnType<typeof vi.fn> };
    modelMigration: { retire: ReturnType<typeof vi.fn> };
  };
  return { host, spinner };
}

describe('handleProviderCommand refresh', () => {
  it('refreshes every provider and reports added, removed, and failed', async () => {
    const retired = { from: 'kimi/old', to: 'kimi/new', from_display_name: 'Old Model' };
    const { host, spinner } = makeRefreshHost({
      changed: [{ provider_id: 'kimi', provider_name: 'Kimi Code', added: 2, removed: 1 }],
      unchanged: ['other'],
      failed: [{ provider: 'broken', reason: 'HTTP 500' }],
      retired_default: retired,
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.authFlow.refreshProviderModels).toHaveBeenCalledWith(undefined);
    expect(spinner.stop).toHaveBeenCalledWith({ ok: true, label: 'Refresh finished.' });
    expect(host.showStatus).toHaveBeenCalledWith('Kimi Code: +2 / -1 models.', 'warning');
    expect(host.showStatus).toHaveBeenCalledWith(
      'Skipped refreshing broken: HTTP 500',
      'warning',
    );
    expect(host.modelMigration.retire).toHaveBeenCalledWith(retired);
  });

  it('scopes the refresh to one provider when a providerId is given', async () => {
    const { host } = makeRefreshHost({ changed: [], unchanged: ['custom'], failed: [] });

    await handleProviderCommand(host, 'refresh custom');

    expect(host.authFlow.refreshProviderModels).toHaveBeenCalledWith({
      providerId: 'custom',
    });
  });

  it('reports a plain status when nothing was removed', async () => {
    const { host } = makeRefreshHost({
      changed: [{ provider_id: 'kimi', provider_name: 'Kimi Code', added: 1, removed: 0 }],
      unchanged: [],
      failed: [],
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith('Kimi Code: +1 model.', undefined);
    expect(host.modelMigration.retire).not.toHaveBeenCalled();
  });

  it('reports when every provider is already up to date', async () => {
    const { host } = makeRefreshHost({ changed: [], unchanged: ['a', 'b'], failed: [] });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith(
      'No model changes (2 providers up to date).',
    );
  });

  it('surfaces a thrown refresh without routing a retirement', async () => {
    const { host, spinner } = makeRefreshHost(new Error('provider missing does not exist'));

    await handleProviderCommand(host, 'refresh missing');

    expect(spinner.stop).toHaveBeenCalledWith({ ok: false, label: 'Refresh failed.' });
    expect(host.showError).toHaveBeenCalledWith(
      'Failed to refresh models: provider missing does not exist',
    );
    expect(host.modelMigration.retire).not.toHaveBeenCalled();
  });

  it('rejects unknown subcommands with a usage line instead of refreshing', async () => {
    const { host, spinner } = makeRefreshHost({ changed: [], unchanged: [], failed: [] });

    await handleProviderCommand(host, 'refres');

    expect(host.showError).toHaveBeenCalledWith('Usage: /provider [refresh [providerId]]');
    expect(host.showProgressSpinner).not.toHaveBeenCalled();
    expect(host.authFlow.refreshProviderModels).not.toHaveBeenCalled();
    expect(spinner.stop).not.toHaveBeenCalled();
  });

  it('reports metadata-only updates without the model counters', async () => {
    const { host } = makeRefreshHost({
      changed: [{ provider_id: 'custom', provider_name: 'Custom Registry', added: 0, removed: 0 }],
      unchanged: [],
      failed: [],
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith('Custom Registry: model metadata updated.');
  });

  it('rejects surplus arguments after the provider id instead of refreshing', async () => {
    const { host, spinner } = makeRefreshHost({ changed: [], unchanged: [], failed: [] });

    await handleProviderCommand(host, 'refresh custom unexpected');

    expect(host.showError).toHaveBeenCalledWith('Usage: /provider [refresh [providerId]]');
    expect(host.authFlow.refreshProviderModels).not.toHaveBeenCalled();
    expect(spinner.stop).not.toHaveBeenCalled();
  });

  it('handles managed OAuth business membership revocation with the formatted CLI error', async () => {
    const { host } = makeRefreshHost({
      changed: [],
      unchanged: [],
      failed: [{ provider: 'managed:kimi-code', reason: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE }],
    });
    let resolveLogout!: () => void;
    const handleBusinessMembershipRevoked = vi.fn();
    const waitForRevocationLogout = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLogout = resolve;
        }),
    );
    (
      host.authFlow as unknown as {
        handleBusinessMembershipRevoked: ReturnType<typeof vi.fn>;
        waitForRevocationLogout: ReturnType<typeof vi.fn>;
      }
    ).handleBusinessMembershipRevoked = handleBusinessMembershipRevoked;
    (
      host.authFlow as unknown as {
        waitForRevocationLogout: ReturnType<typeof vi.fn>;
      }
    ).waitForRevocationLogout = waitForRevocationLogout;
    (host as unknown as { state: unknown }).state = {
      appState: {
        managedWorkspace: {
          hasBusinessWorkspace: true,
          workspaceName: 'Acme Corp',
          statusWorkspaceLine: 'Alice · Acme Corp',
        },
      },
    };

    let settled = false;
    const command = handleProviderCommand(host, 'refresh').then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(waitForRevocationLogout).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveLogout();
    await command;

    expect(settled).toBe(true);
    expect(handleBusinessMembershipRevoked).toHaveBeenCalledWith('Acme Corp');
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
    expect(host.showStatus).not.toHaveBeenCalledWith(
      expect.stringContaining(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE),
      expect.anything(),
    );
  });
});

describe('handleProviderCommand key flows', () => {
  const acme = (): Record<string, ProviderConfig> => ({
    acme: { type: 'openai', baseUrl: 'https://acme.test' } as ProviderConfig,
  });

  const twoKeyAcme = (): Record<string, ProviderConfig> => ({
    acme: {
      type: 'openai',
      baseUrl: 'https://acme.test',
      apiKeys: {
        key1: { key: 'sk-alpha-secret-value', name: 'work', proxyUrl: 'http://127.0.0.1:8081' },
        key2: { key: 'sk-beta-secret-value', name: 'spare' },
      },
      activeApiKeyId: 'key1',
    },
  });

  it('adds a key through name, secret, then one optional proxy question', async () => {
    const { host, mounts, nextMount, replaceConfigSections } = makeFlowHost(acme());

    void handleProviderCommand(host);
    mounts[0]!.handleInput('a');
    submit(await nextMount(1), 'work');
    submit(await nextMount(2), 'sk-alpha-secret-value');
    const proxy = await nextMount(3);
    expect(proxy.render(80).join('\n')).toContain('proxy URL');

    submit(proxy, '');
    await nextMount(4);

    expect(replaceConfigSections).toHaveBeenCalledTimes(1);
  });

  it('stores no per-key proxy when the proxy answer is empty', async () => {
    const { host, mounts, nextMount, replaceConfigSections } = makeFlowHost(acme());

    void handleProviderCommand(host);
    mounts[0]!.handleInput('a');
    submit(await nextMount(1), 'work');
    submit(await nextMount(2), 'sk-alpha-secret-value');
    submit(await nextMount(3), '');
    await nextMount(4);

    const written = replaceConfigSections.mock.calls[0]![0] as {
      providers: Record<string, ProviderConfig>;
    };
    const entry = written.providers['acme']!.apiKeys!['key1']!;

    expect(entry).toEqual({ key: 'sk-alpha-secret-value', name: 'work' });
    expect(entry.proxyUrl).toBeUndefined();
  });

  it('persists a supplied proxy with the key through the existing write path', async () => {
    const { host, mounts, nextMount, replaceConfigSections, setConfig } = makeFlowHost(acme());

    void handleProviderCommand(host);
    mounts[0]!.handleInput('a');
    submit(await nextMount(1), 'work');
    submit(await nextMount(2), 'sk-alpha-secret-value');
    submit(await nextMount(3), 'http://127.0.0.1:8081');
    await nextMount(4);

    expect(setConfig).not.toHaveBeenCalled();
    const written = replaceConfigSections.mock.calls[0]![0] as {
      providers: Record<string, ProviderConfig>;
    };
    const provider = written.providers['acme']!;

    expect(provider.apiKeys!['key1']).toEqual({
      key: 'sk-alpha-secret-value',
      name: 'work',
      proxyUrl: 'http://127.0.0.1:8081',
    });
    expect(provider.activeApiKeyId).toBe('key1');
  });

  it('abandons the flow and writes nothing when the proxy prompt is cancelled', async () => {
    const { host, mounts, nextMount, replaceConfigSections, setConfig } = makeFlowHost(acme());

    void handleProviderCommand(host);
    mounts[0]!.handleInput('a');
    submit(await nextMount(1), 'work');
    submit(await nextMount(2), 'sk-alpha-secret-value');
    (await nextMount(3)).handleInput(ESC);
    await nextMount(4);

    expect(replaceConfigSections).not.toHaveBeenCalled();
    expect(setConfig).not.toHaveBeenCalled();
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('flips only rotate_keys from the R key, leaving the keys and their proxies alone', async () => {
    const { host, mounts, replaceConfigSections } = makeFlowHost(twoKeyAcme());

    void handleProviderCommand(host);
    mounts[0]!.handleInput('R');
    await vi.waitFor(() => {
      expect(replaceConfigSections).toHaveBeenCalledTimes(1);
    });

    const written = replaceConfigSections.mock.calls[0]![0] as {
      providers: Record<string, ProviderConfig>;
    };
    const provider = written.providers['acme']!;

    expect(provider.rotateKeys).toBe(true);
    expect(provider.activeApiKeyId).toBe('key1');
    expect(provider.apiKeys).toEqual(twoKeyAcme()['acme']!.apiKeys);
    expect(host.showStatus).toHaveBeenCalledWith('Key rotation enabled for acme (2 keys)');
  });

  it('writes nothing when R is pressed on a provider with a single key', async () => {
    const providers: Record<string, ProviderConfig> = {
      acme: {
        type: 'openai',
        baseUrl: 'https://acme.test',
        apiKeys: { key1: { key: 'sk-alpha-secret-value', name: 'work' } },
        activeApiKeyId: 'key1',
      },
    };
    const { host, mounts, replaceConfigSections, setConfig } = makeFlowHost(providers);

    void handleProviderCommand(host);
    mounts[0]!.handleInput('R');
    await vi.waitFor(() => {
      expect(host.showError).toHaveBeenCalled();
    });

    expect(replaceConfigSections).not.toHaveBeenCalled();
    expect(setConfig).not.toHaveBeenCalled();
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('turns rotation back off for a provider that dropped below two keys', async () => {
    const providers: Record<string, ProviderConfig> = {
      acme: {
        type: 'openai',
        baseUrl: 'https://acme.test',
        apiKeys: { key1: { key: 'sk-alpha-secret-value', name: 'work' } },
        activeApiKeyId: 'key1',
        rotateKeys: true,
      },
    };
    const { host, mounts, replaceConfigSections } = makeFlowHost(providers);

    void handleProviderCommand(host);
    mounts[0]!.handleInput('R');
    await vi.waitFor(() => {
      expect(replaceConfigSections).toHaveBeenCalledTimes(1);
    });

    const written = replaceConfigSections.mock.calls[0]![0] as {
      providers: Record<string, ProviderConfig>;
    };
    expect(written.providers['acme']!.rotateKeys).toBe(false);
    expect(host.showError).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith('Key rotation disabled for acme');
  });
});

function makeCatalogHost(
  result:
    | {
        changed: Array<{ providerId: string; providerName: string; added: number; removed: number }>;
        unchanged: string[];
        failed: Array<{ provider: string; reason: string }>;
      }
    | Error,
) {
  const spinner = { stop: vi.fn() };
  const host = {
    showProgressSpinner: vi.fn(() => spinner),
    showStatus: vi.fn(),
    showError: vi.fn(),
    authFlow: {
      refreshCatalogModels: vi.fn(async () => {
        if (result instanceof Error) throw result;
        return result;
      }),
    },
  } as unknown as SlashCommandHost & {
    showError: ReturnType<typeof vi.fn>;
    showStatus: ReturnType<typeof vi.fn>;
    authFlow: { refreshCatalogModels: ReturnType<typeof vi.fn> };
  };
  return { host, spinner };
}

describe('handleRefreshCatalogCommand', () => {
  it('reports both refreshed and failed catalogs for a mixed result', async () => {
    const { host, spinner } = makeCatalogHost({
      changed: [
        { providerId: 'a', providerName: 'a', added: 1, removed: 0 },
        { providerId: 'b', providerName: 'b', added: 1, removed: 0 },
        { providerId: 'c', providerName: 'c', added: 1, removed: 0 },
      ],
      unchanged: [],
      failed: [{ provider: 'broken', reason: 'HTTP 500' }],
    });

    await handleRefreshCatalogCommand(host, undefined);

    expect(spinner.stop).toHaveBeenCalledWith({
      ok: false,
      label: 'Refreshed 3 provider catalogs; 1 catalog failed.',
    });
    expect(host.showError).toHaveBeenCalledWith('Catalog refresh partial: broken: HTTP 500');
  });

  it('keeps the failure-only message when nothing was refreshed', async () => {
    const { host, spinner } = makeCatalogHost({
      changed: [],
      unchanged: [],
      failed: [{ provider: 'broken', reason: 'HTTP 500' }],
    });

    await handleRefreshCatalogCommand(host, undefined);

    expect(spinner.stop).toHaveBeenCalledWith({ ok: false, label: 'Some catalogs failed to refresh.' });
    expect(host.showError).toHaveBeenCalledWith('Catalog refresh partial: broken: HTTP 500');
  });

  it('reports a fully successful refresh with the changed count', async () => {
    const { host, spinner } = makeCatalogHost({
      changed: [{ providerId: 'a', providerName: 'a', added: 2, removed: 1 }],
      unchanged: ['b'],
      failed: [],
    });

    await handleRefreshCatalogCommand(host, undefined);

    expect(spinner.stop).toHaveBeenCalledWith({ ok: true, label: 'Refreshed 1 provider catalog.' });
    expect(host.showStatus).toHaveBeenCalledWith('Refreshed 1 provider catalog.', 'success');
    expect(host.showError).not.toHaveBeenCalled();
  });
});

describe('promptKeyProxyUrl', () => {
  it('resolves undefined when the user cancels', async () => {
    const { host, nextMount } = makeFlowHost();

    const answer = promptKeyProxyUrl(host, 'acme/work');
    const dialog = await nextMount(0);
    dialog.handleInput(ESC);

    await expect(answer).resolves.toBeUndefined();
  });

  it('accepts an empty answer as "no proxy of my own"', { timeout: 3000 }, async () => {
    const { host, nextMount } = makeFlowHost();

    const answer = promptKeyProxyUrl(host, 'acme/work');
    const dialog = await nextMount(0);
    dialog.handleInput('\r');

    await expect(answer).resolves.toStrictEqual({});
  });

  it('resolves a value with surrounding whitespace trimmed', async () => {
    const { host, nextMount } = makeFlowHost();

    const answer = promptKeyProxyUrl(host, 'acme/work');
    const dialog = await nextMount(0);
    submit(dialog, '  http://127.0.0.1:8081  ');

    await expect(answer).resolves.toStrictEqual({ proxyUrl: 'http://127.0.0.1:8081' });
  });

  it('re-prompts on an invalid proxy address instead of resolving it', async () => {
    const { host, nextMount } = makeFlowHost();

    const answer = promptKeyProxyUrl(host, 'acme/work');
    submit(await nextMount(0), 'not-a-url');
    submit(await nextMount(1), 'ftp://127.0.0.1:8081');
    submit(await nextMount(2), 'http://127.0.0.1:8081');

    await expect(answer).resolves.toStrictEqual({ proxyUrl: 'http://127.0.0.1:8081' });
  });
});
