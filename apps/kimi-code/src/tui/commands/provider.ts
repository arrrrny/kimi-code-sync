import {
  applyCatalogProvider,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  catalogProviderModels,
  CatalogFetchError,
  RegistryImportError,
  type ImportCustomRegistryResult,
  DEFAULT_CATALOG_URL,
  resolveCatalogImport,
  type Catalog,
  type ModelAlias,
  type RefreshProviderModelsResponse,
  type ProviderConfig,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { SECONDARY_DERIVED_MODEL_ALIAS } from '@moonshot-ai/kimi-code-sdk';

import { TuiDomScreen } from '@moonshot-ai/pi-tui';

import { createKimiCodeUserAgent } from '#/cli/host-identity';
import { fetchCatalogOrBuiltIn } from '#/utils/catalog-fetch';
import { refreshKimiRegion } from '#/utils/region';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import {
  CustomRegistryImportDialogComponent,
  type CustomRegistryImportResult,
  type CustomRegistryImportValue,
} from '../components/dialogs/custom-registry-import';
import { ModelPickerDialog } from '../components/dialogs/model-picker-dialog';
import {
  ProviderManagerComponent,
  type ProviderManagerOptions,
} from '../components/dialogs/provider-manager';
import { TabbedModelSelectorComponent, type TabbedModelSelectorOptions } from '../components/dialogs/tabbed-model-selector';
import { DOCK_MODEL_SELECTOR_ROWS } from '../constant/rendering';
import { DEFAULT_OAUTH_PROVIDER_NAME } from '../constant/kimi-tui';
import { revokeCliBusinessMembership } from '../utils/business-membership';
import { formatErrorMessage } from '../utils/event-payload';
import { thinkingEffortToConfig } from '../utils/thinking-config';
import { effectiveModelForHost, performModelSwitch } from '../utils/model-switch';
import {
  promptApiKey,
  promptBaseUrl,
  promptCatalogProviderSelection,
  promptKeyName,
  promptKeyProxyUrl,
  promptProviderName,
  promptProxyUrl,
} from './prompts';
import type { SlashCommandHost } from './dispatch';
import {
  registerOpenAiCompatibleProvider,
  type RegisterOpenAiCompatibleProviderResult,
} from '#/utils/openai-compatible-provider';

export async function handleProviderCommand(host: SlashCommandHost, rawArgs = ''): Promise<void> {
  const args = rawArgs.trim().split(/\s+/).filter((part) => part.length > 0);
  if (args[0] === 'refresh') {
    if (args.length > 2) {
      host.showError('Usage: /provider [refresh [providerId]]');
      return;
    }
    await handleProviderRefresh(host, args[1]);
    return;
  }
  if (args.length > 0) {
    host.showError('Usage: /provider [refresh [providerId]]');
    return;
  }
  const options = buildProviderManagerOptions(host);
  const component = new ProviderManagerComponent(options);
  host.mountEditorReplacement(component);
}

async function handleProviderRefresh(
  host: SlashCommandHost,
  providerId: string | undefined,
): Promise<void> {
  const spinner = host.showProgressSpinner(
    providerId === undefined
      ? 'Refreshing models for all providers…'
      : `Refreshing models for ${providerId}…`,
  );
  let result: RefreshProviderModelsResponse;
  try {
    result = await host.authFlow.refreshProviderModels(
      providerId === undefined ? undefined : { providerId },
    );
  } catch (error) {
    spinner.stop({ ok: false, label: 'Refresh failed.' });
    host.showError(`Failed to refresh models: ${formatErrorMessage(error)}`);
    return;
  }
  spinner.stop({ ok: true, label: 'Refresh finished.' });
  await reportProviderRefresh(host, result);
  if (result.retired_default !== undefined) {
    await host.modelMigration.retire(result.retired_default);
  }
}

async function reportProviderRefresh(
  host: SlashCommandHost,
  result: RefreshProviderModelsResponse,
): Promise<void> {
  for (const change of result.changed) {
    if (change.added === 0 && change.removed === 0) {
      host.showStatus(`${change.provider_name}: model metadata updated.`);
      continue;
    }
    const parts: string[] = [];
    if (change.added > 0) parts.push(`+${change.added}`);
    if (change.removed > 0) parts.push(`-${change.removed}`);
    const total = change.added + change.removed;
    host.showStatus(
      `${change.provider_name}: ${parts.join(' / ')} model${total === 1 ? '' : 's'}.`,
      change.removed > 0 ? 'warning' : undefined,
    );
  }
  let membershipRevoked = false;
  for (const failure of result.failed) {
    if (
      failure.provider === DEFAULT_OAUTH_PROVIDER_NAME &&
      failure.reason === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
    ) {
      const message = revokeCliBusinessMembership(host);
      host.showError(message);
      membershipRevoked = true;
      continue;
    }
    host.showStatus(`Skipped refreshing ${failure.provider}: ${failure.reason}`, 'warning');
  }
  if (membershipRevoked) {
    await host.authFlow.waitForRevocationLogout?.();
  }
  if (result.changed.length === 0 && result.failed.length === 0) {
    const count = result.unchanged.length;
    host.showStatus(
      `No model changes (${count} provider${count === 1 ? '' : 's'} up to date).`,
    );
  }
}

function buildProviderManagerOptions(host: SlashCommandHost): ProviderManagerOptions {
  const activeProviderId =
    host.state.appState.availableModels[host.state.appState.model]?.provider;
  return {
    providers: host.state.appState.availableProviders,
    activeProviderId,
    onAdd: () => {
      void handleProviderAdd(host).catch((error: unknown) => {
        host.showError(`Add provider failed: ${formatErrorMessage(error)}`);
      });
    },
    onDeleteSource: (providerIds) => {
      void handleProviderManagerDeleteSource(host, providerIds).catch((error: unknown) => {
        host.showError(`Remove provider failed: ${formatErrorMessage(error)}`);
      });
    },
    onAddKey: (providerId) => {
      void handleProviderKeyAdd(host, providerId).catch((error: unknown) => {
        host.showError(`Add API key failed: ${formatErrorMessage(error)}`);
      });
    },
    onRemoveKey: (providerId, keyId) => {
      void handleProviderKeyRemove(host, providerId, keyId).catch((error: unknown) => {
        host.showError(`Remove API key failed: ${formatErrorMessage(error)}`);
      });
    },
    onSetActiveKey: (providerId, keyId) => {
      void handleProviderKeySetActive(host, providerId, keyId).catch((error: unknown) => {
        host.showError(`Set active API key failed: ${formatErrorMessage(error)}`);
      });
    },
    onSetProxyUrl: (providerId) => {
      void handleProviderProxyUrl(host, providerId).catch((error: unknown) => {
        host.showError(`Set proxy URL failed: ${formatErrorMessage(error)}`);
      });
    },
    onToggleRotation: (providerId) => {
      void handleProviderKeyRotationToggle(host, providerId).catch((error: unknown) => {
        host.showError(`Toggle key rotation failed: ${formatErrorMessage(error)}`);
      });
    },
    onClose: () => {
      host.restoreEditor();
    },
  };
}

async function handleProviderManagerDeleteSource(
  host: SlashCommandHost,
  providerIds: readonly string[],
): Promise<void> {
  for (const providerId of providerIds) {
    try {
      await handleProviderDelete(host, providerId);
    } catch (error) {
      const msg = formatErrorMessage(error);
      host.showError(`Failed to delete provider ${providerId}: ${msg}`);
    }
  }
  reopenProviderManager(host);
}

async function handleProviderDelete(host: SlashCommandHost, providerId: string): Promise<void> {
  if (providerId === DEFAULT_OAUTH_PROVIDER_NAME) {
    await host.harness.auth.logout(DEFAULT_OAUTH_PROVIDER_NAME);
    refreshKimiRegion();
    await host.authFlow.refreshConfigAfterLogout();
    return;
  }

  const activeProvider =
    host.state.appState.availableModels[host.state.appState.model]?.provider;
  const config = await host.harness.removeProvider(providerId);
  if (activeProvider === providerId) {
    await host.authFlow.refreshConfigAfterLogout();
  } else {
    host.setAppState({
      availableProviders: config.providers ?? {},
      availableModels: config.models ?? {},
    });
  }
}

async function handleProviderKeyAdd(host: SlashCommandHost, providerId: string): Promise<void> {
  const provider = host.state.appState.availableProviders[providerId];
  if (!provider) {
    host.showError(`Provider ${providerId} not found`);
    return;
  }

  const name = await promptKeyName(host);
  if (name === undefined) {
    reopenProviderManager(host);
    return;
  }

  const apiKey = await promptApiKey(host, `API key for ${providerId}/${name}`);
  if (apiKey === undefined) {
    reopenProviderManager(host);
    return;
  }

  const keyProxy = await promptKeyProxyUrl(host, `${providerId}/${name}`);
  if (keyProxy === undefined) {
    reopenProviderManager(host);
    return;
  }

  const keyId = generateKeyId(provider);

  const config = await host.harness.getConfig();
  const providers = { ...config.providers };
  const existingProvider = providers[providerId];
  if (!existingProvider) {
    host.showError(`Provider ${providerId} not found in config`);
    return;
  }

  const apiKeys = existingProvider.apiKeys ? { ...existingProvider.apiKeys } : {};
  apiKeys[keyId] = { key: apiKey, name, proxyUrl: keyProxy.proxyUrl };

  providers[providerId] = {
    ...existingProvider,
    apiKeys,
    activeApiKeyId: existingProvider.activeApiKeyId ?? keyId,
  };

  if (host.harness.supportsAtomicSectionReplace()) {
    await host.harness.replaceConfigSections({ providers });
  } else {
    await host.harness.setConfig({ providers });
  }
  await host.authFlow.refreshConfigAfterLogin();
  host.showStatus(`Added API key "${name}" to ${providerId}`);
  reopenProviderManager(host);
}

async function handleProviderKeyRemove(host: SlashCommandHost, providerId: string, keyId: string): Promise<void> {
  const config = await host.harness.getConfig();
  const providers = { ...config.providers };
  const provider = providers[providerId];
  if (!provider || !provider.apiKeys || !provider.apiKeys[keyId]) {
    host.showError(`API key not found`);
    return;
  }

  const apiKeys = { ...provider.apiKeys };
  const keyEntry = apiKeys[keyId];
  if (!keyEntry) {
    host.showError(`API key not found`);
    return;
  }
  const keyName = keyEntry.name;
  delete apiKeys[keyId];

  let activeApiKeyId = provider.activeApiKeyId;
  if (activeApiKeyId === keyId) {
    const remainingKeys = Object.keys(apiKeys);
    activeApiKeyId = remainingKeys.length > 0 ? remainingKeys[0] : undefined;
  }

  if (Object.keys(apiKeys).length === 0) {
    const { apiKeys: _, activeApiKeyId: __, ...rest } = provider;
    providers[providerId] = rest;
  } else {
    providers[providerId] = { ...provider, apiKeys, activeApiKeyId };
  }

  if (host.harness.supportsAtomicSectionReplace()) {
    await host.harness.replaceConfigSections({ providers });
  } else {
    await host.harness.setConfig({ providers });
  }
  await host.authFlow.refreshConfigAfterLogin();
  host.showStatus(`Removed API key "${keyName}" from ${providerId}`);
  reopenProviderManager(host);
}

async function handleProviderKeySetActive(host: SlashCommandHost, providerId: string, keyId: string): Promise<void> {
  const config = await host.harness.getConfig();
  const providers = { ...config.providers };
  const provider = providers[providerId];
  if (!provider || !provider.apiKeys || !provider.apiKeys[keyId]) {
    host.showError(`API key not found`);
    return;
  }

  providers[providerId] = { ...provider, activeApiKeyId: keyId };
  if (host.harness.supportsAtomicSectionReplace()) {
    await host.harness.replaceConfigSections({ providers });
  } else {
    await host.harness.setConfig({ providers });
  }
  await host.authFlow.refreshConfigAfterLogin();
  const keyName = provider.apiKeys[keyId].name;
  host.showStatus(`Set active API key to "${keyName}" for ${providerId}`);
  reopenProviderManager(host);
}

async function handleProviderKeyRotationToggle(
  host: SlashCommandHost,
  providerId: string,
): Promise<void> {
  const config = await host.harness.getConfig();
  const providers = { ...config.providers };
  const provider = providers[providerId];
  if (!provider) {
    host.showError(`Provider ${providerId} not found`);
    return;
  }

  const rotateKeys = provider.rotateKeys !== true;
  const keyCount = Object.keys(provider.apiKeys ?? {}).length;
  if (rotateKeys && keyCount < 2) {
    host.showError(
      `Key rotation needs at least two API keys for ${providerId}; only ${String(keyCount)} configured.`,
    );
    return;
  }
  providers[providerId] = { ...provider, rotateKeys };

  if (host.harness.supportsAtomicSectionReplace()) {
    await host.harness.replaceConfigSections({ providers });
  } else {
    await host.harness.setConfig({ providers });
  }
  await host.authFlow.refreshConfigAfterLogin();
  host.showStatus(
    rotateKeys
      ? `Key rotation enabled for ${providerId} (${String(keyCount)} keys)`
      : `Key rotation disabled for ${providerId}`,
  );
  reopenProviderManager(host);
}

function generateKeyId(provider: ProviderConfig): string {
  const existingKeys = provider.apiKeys ? Object.keys(provider.apiKeys) : [];
  let counter = 1;
  let keyId = `key${counter}`;
  while (existingKeys.includes(keyId)) {
    counter++;
    keyId = `key${counter}`;
  }
  return keyId;
}

async function handleProviderAdd(host: SlashCommandHost): Promise<void> {
  const source = await promptProviderAddSource(host);
  if (source === undefined) {
    reopenProviderManager(host);
    return;
  }

  if (source === 'known') {
    await handleCatalogProviderAdd(host);
    return;
  }
  if (source === 'compatible') {
    await handleCompatibleEndpointAdd(host);
    return;
  }
  const handled = await handleCustomRegistryAddViaDialog(host);
  if (!handled) {
    reopenProviderManager(host);
  }
}

async function handleCompatibleEndpointAdd(host: SlashCommandHost): Promise<void> {
  const providerId = await promptProviderName(host);
  if (providerId === undefined) {
    reopenProviderManager(host);
    return;
  }

  const baseUrl = await promptBaseUrl(host, providerId, [
    'Enter the base URL of the OpenAI-compatible Chat Completions endpoint, including the version path, e.g. https://api.example.com/v1. Models are read from <base-url>/models.',
  ]);
  if (baseUrl === undefined) {
    reopenProviderManager(host);
    return;
  }

  const apiKey = await promptApiKey(host, providerId);
  if (apiKey === undefined) {
    reopenProviderManager(host);
    return;
  }

  const spinner = host.showProgressSpinner(`Fetching models from ${baseUrl}`);
  let result: RegisterOpenAiCompatibleProviderResult;
  try {
    result = await registerOpenAiCompatibleProvider(
      {
        getConfig: () => host.harness.getConfig(),
        setConfig: (patch) => host.harness.setConfig(patch),
        removeProvider: (id) => host.harness.removeProvider(id),
      },
      { providerId, baseUrl, apiKey, userAgent: createKimiCodeUserAgent() },
    );
  } catch (error) {
    spinner.stop({ ok: false, label: 'Endpoint registration failed.' });
    host.showError(`Failed to register endpoint: ${formatErrorMessage(error)}`);
    reopenProviderManager(host);
    return;
  }
  spinner.stop({
    ok: true,
    label: `Discovered ${String(result.modelIds.length)} models.`,
  });

  await host.authFlow.refreshConfigAfterLogin();
  host.track('connect', { provider: result.providerId, method: 'openai-compatible' });
  host.showStatus(
    `Provider added: ${result.providerId} (${String(result.modelIds.length)} models)`,
  );
  if (result.defaultModelNote !== undefined) {
    host.showStatus(result.defaultModelNote);
  }

  const stateConfig = await host.harness.getConfig();
  const stateModels = { ...stateConfig.models };
  mountProviderDefaultModelSelector(
    host,
    stateModels,
    stateConfig.providers,
    Object.keys(stateModels).find((alias) => alias.startsWith(`${result.providerId}/`)),
    result.providerId,
  );
}

function reopenProviderManager(host: SlashCommandHost): void {
  const options = buildProviderManagerOptions(host);
  const component = new ProviderManagerComponent(options);
  host.mountEditorReplacement(component);
}

function promptProviderAddSource(
  host: SlashCommandHost,
): Promise<'known' | 'custom' | 'compatible' | undefined> {
  return new Promise((resolve) => {
    const picker = new ChoicePickerComponent({
      title: 'Add provider',
      options: [
        { value: 'known', label: 'Known third-party provider' },
        { value: 'compatible', label: 'OpenAI-compatible endpoint (base URL + token)' },
        { value: 'custom', label: 'Custom registry (api.json)' },
      ],
      onSelect: (value) => {
        host.restoreEditor();
        resolve(
          value === 'known' || value === 'custom' || value === 'compatible' ? value : undefined,
        );
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(picker);
  });
}

async function handleCatalogProviderAdd(host: SlashCommandHost): Promise<void> {
  const controller = new AbortController();
  const cancel = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancel;

  const spinner = host.showLoginProgressSpinner(`Fetching catalog from ${DEFAULT_CATALOG_URL}`);
  let catalog: Catalog | undefined;
  try {
    const loaded = await fetchCatalogOrBuiltIn(DEFAULT_CATALOG_URL, {
      signal: controller.signal,
      userAgent: createKimiCodeUserAgent(),
    });
    catalog = loaded.catalog;
    spinner.stop({
      ok: true,
      label: loaded.fromBuiltIn
        ? 'Catalog loaded from built-in snapshot (models.dev unreachable).'
        : 'Catalog loaded.',
    });
  } catch (error) {
    if (controller.signal.aborted) {
      spinner.stop({ ok: false, label: 'Aborted.' });
    } else {
      const hint = error instanceof CatalogFetchError ? ` (HTTP ${error.status})` : '';
      spinner.stop({ ok: false, label: 'Failed to load catalog.' });
      host.showError(`Failed to fetch catalog${hint}: ${formatErrorMessage(error)}`);
    }
  } finally {
    if (host.cancelInFlight === cancel) host.cancelInFlight = undefined;
  }

  if (catalog === undefined) return;

  const providerId = await promptCatalogProviderSelection(host, catalog);
  if (providerId === undefined) return;
  const entry = catalog[providerId];
  if (entry === undefined) return;

  const models = catalogProviderModels(entry);
  if (models.length === 0) {
    host.showError(`Provider "${providerId}" has no usable models in this catalog.`);
    return;
  }

  let resolution = resolveCatalogImport(entry);
  if (resolution.kind === 'needs-base-url') {
    const entered = await promptBaseUrl(host, entry.name ?? providerId);
    if (entered === undefined) return;
    resolution = resolveCatalogImport(entry, entered);
  }
  if (resolution.kind !== 'ok') {
    if (resolution.kind === 'invalid') {
      if (resolution.reason === 'unknown-explicit-type') {
        host.showError(
          `Provider "${providerId}" declares protocol "${entry.type}" in the catalog, which this client version does not support.`,
        );
      } else if (resolution.reason === 'proprietary-sdk') {
        host.showError(
          `Provider "${providerId}" uses a proprietary SDK this client cannot speak (e.g. Amazon Bedrock or Cohere); it cannot be imported from the catalog.`,
        );
      } else {
        host.showError(
          `Base URL contains an env placeholder or is empty. Enter the resolved URL instead.`,
        );
      }
    }
    return;
  }
  const { wire, baseUrl } = resolution;

  const apiKey = await promptApiKey(host, entry.name ?? providerId);
  if (apiKey === undefined) return;

  const existingConfig = await host.harness.getConfig();
  const previousDefaultModel = existingConfig.defaultModel;
  if (existingConfig.providers[providerId] !== undefined) {
    await host.harness.removeProvider(providerId);
  }

  const config = await host.harness.getConfig();
  applyCatalogProvider(config, {
    providerId,
    wire,
    baseUrl,
    apiKey,
    models,
    selectedModelId: '',
    thinking: false,
  });

  await host.harness.setConfig({
    providers: config.providers,
    models: config.models,
    ...(previousDefaultModel !== undefined && config.models?.[previousDefaultModel] !== undefined
      ? { defaultModel: previousDefaultModel }
      : {}),
  });

  await host.authFlow.refreshConfigAfterLogin();
  host.track('connect', { provider: providerId, method: 'catalog' });
  host.showStatus(`Provider added: ${entry.name ?? providerId}`);
  if (resolution.guessed) {
    host.showStatus(
      `Protocol guessed as "openai" for ${providerId} — edit "type" in config.toml if requests fail.`,
    );
  }

  const stateConfig = await host.harness.getConfig();
  const stateModels = stateConfig.models ?? {};
  const mergedModels = { ...stateModels };
  delete mergedModels[SECONDARY_DERIVED_MODEL_ALIAS];
  mountProviderDefaultModelSelector(
    host,
    mergedModels,
    stateConfig.providers,
    Object.keys(mergedModels).find((alias) => alias.startsWith(`${providerId}/`)),
    providerId,
  );
}

export async function setDefaultModel(
  host: SlashCommandHost,
  alias: string,
  effort: ThinkingEffort,
): Promise<void> {
  const model = host.state.appState.availableModels[alias];
  const thinking = thinkingEffortToConfig(
    effort,
    model === undefined ? undefined : effectiveModelForHost(host, model),
  );
  if (host.session === undefined) {
    await host.waitForSessionAssembly();
  }
  await host.harness.setConfig({
    defaultModel: alias,
    thinking,
  });
  const refreshed = await host.authFlow.refreshConfigAfterLogin(effort);
  const gateOwnsSwitch = refreshed === 'gated';
  let engineTrackedSwitch = refreshed === 'gated' ? true : refreshed;
  if (!gateOwnsSwitch && thinking.effort !== effort && effort !== 'off' && effort !== 'on') {
    engineTrackedSwitch =
      (await host.authFlow.activateModelAfterLogin(alias, effort)) || engineTrackedSwitch;
  }
  if (!engineTrackedSwitch) {
    host.track('model_switch', { model: alias });
  }
  host.showStatus(`Default model set to ${alias} with thinking ${effort}.`);
}

async function handleCustomRegistryAddViaDialog(host: SlashCommandHost): Promise<boolean> {
  const value = await promptCustomRegistryImport(host);
  if (value === undefined) return false;

  let result: ImportCustomRegistryResult;
  try {
    result = await host.harness.importCustomRegistry({
      url: value.url,
      apiKey: value.apiKey,
      setDefaultWhenUnset: false,
    });
  } catch (error) {
    if (error instanceof RegistryImportError && error.phase === 'empty') {
      host.showStatus('Registry contained no providers.');
      return false;
    }
    const phase =
      error instanceof RegistryImportError && error.phase === 'fetch' ? 'import' : 'apply';
    host.showError(`Failed to ${phase} registry: ${formatErrorMessage(error)}`);
    if (
      value.apiKey === undefined &&
      error instanceof RegistryImportError &&
      (error.status === 401 || error.status === 403)
    ) {
      host.showStatus('This registry requires authentication — paste its Bearer token.', 'warning');
    }
    return false;
  }
  try {
    await host.authFlow.refreshConfigAfterLogin();
  } catch (error) {
    host.showError(`Failed to apply registry: ${formatErrorMessage(error)}`);
    return false;
  }
  const addedProviderIds = result.providers.map((provider) => provider.id);
  const count = addedProviderIds.length;
  host.showStatus(
    count === 1
      ? 'Imported 1 provider from registry.'
      : `Imported ${String(count)} providers from registry.`,
    'success',
  );
  for (const [id, envName] of Object.entries(result.credentialEnv)) {
    host.showStatus(
      `provider "${id}" declares credential env var "${envName}" — set api_key_env in config.toml to use it`,
    );
  }

  const stateConfig = await host.harness.getConfig();
  const stateModels = { ...stateConfig.models };
  delete stateModels[SECONDARY_DERIVED_MODEL_ALIAS];
  const firstNewAlias = Object.keys(stateModels).find((a) =>
    addedProviderIds.some((pid) => a.startsWith(`${pid}/`)),
  );
  const firstNewProvider = firstNewAlias
    ? stateModels[firstNewAlias]?.provider
    : addedProviderIds[0];
  mountProviderDefaultModelSelector(host, stateModels, stateConfig.providers, firstNewAlias, firstNewProvider);
  return true;
}

function mountProviderDefaultModelSelector(
  host: SlashCommandHost,
  models: Record<string, ModelAlias>,
  providers: TabbedModelSelectorOptions['providers'],
  selectedValue: string | undefined,
  initialTabId: string | undefined,
): void {
  if (host.state.ui instanceof TuiDomScreen) {
    new ModelPickerDialog(host.state.ui, host.state, {
      models,
      providers,
      currentValue: host.state.appState.model,
      selectedValue,
      currentThinkingEffort: host.state.appState.thinkingEffort,
      initialTabId,
      onSelect: ({ alias, thinking }) => {
        void setDefaultModel(host, alias, thinking).catch((error: unknown) => {
          host.showError(`Set default model failed: ${formatErrorMessage(error)}`);
        });
      },
      onCancel: () => {},
    }).open();
    return;
  }
  const selector = new TabbedModelSelectorComponent({
    models,
    providers,
    currentValue: host.state.appState.model,
    selectedValue,
    currentThinkingEffort: host.state.appState.thinkingEffort,
    initialTabId,
    layout:
      host.state.dockContainer === undefined
        ? undefined
        : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
    onSelect: ({ alias, thinking }) => {
      host.restoreEditor();
      void setDefaultModel(host, alias, thinking).catch((error: unknown) => {
        host.showError(`Set default model failed: ${formatErrorMessage(error)}`);
      });
    },
    onSessionOnlySelect: ({ alias, thinking }) => {
      host.restoreEditor();
      void performModelSwitch(host, alias, thinking, 'session');
    },
    onCancel: () => {
      host.restoreEditor();
    },
  });
  host.mountEditorReplacement(selector);
}

function promptCustomRegistryImport(
  host: SlashCommandHost,
): Promise<CustomRegistryImportValue | undefined> {
  return new Promise((resolve) => {
    const dialog = new CustomRegistryImportDialogComponent(
      (result: CustomRegistryImportResult) => {
        host.restoreEditor();
        resolve(result.kind === 'ok' ? result.value : undefined);
      },
    );
    host.mountEditorReplacement(dialog);
  });
}

async function handleProviderProxyUrl(host: SlashCommandHost, providerId: string): Promise<void> {
  const provider = host.state.appState.availableProviders[providerId];
  if (!provider) {
    host.showError(`Provider ${providerId} not found`);
    return;
  }

  const proxyUrl = await promptProxyUrl(host, providerId);
  if (proxyUrl === undefined) {
    reopenProviderManager(host);
    return;
  }

  const config = await host.harness.getConfig();
  const providers = { ...config.providers };
  const existingProvider = providers[providerId];
  if (!existingProvider) {
    host.showError(`Provider ${providerId} not found in config`);
    return;
  }

  providers[providerId] = {
    ...existingProvider,
    proxyUrl,
  };

  if (host.harness.supportsAtomicSectionReplace()) {
    await host.harness.replaceConfigSections({ providers });
  } else {
    await host.harness.setConfig({ providers });
  }
  await host.authFlow.refreshConfigAfterLogin();
  const display = proxyUrl ? proxyUrl : 'disabled';
  host.showStatus(`Proxy for ${providerId} set to ${display}`);
  reopenProviderManager(host);
}

export async function handleRefreshCatalogCommand(
  host: SlashCommandHost,
  providerId: string | undefined,
): Promise<void> {
  if (providerId !== undefined && host.state.appState.availableProviders[providerId] === undefined) {
    host.showError(`Provider ${providerId} not found`);
    return;
  }

  const spinner = host.showProgressSpinner('Refreshing OpenAI-compatible catalogs…');
  let result: Awaited<ReturnType<typeof host.authFlow.refreshCatalogModels>>;
  try {
    result = await host.authFlow.refreshCatalogModels(providerId);
  } catch (error) {
    spinner.stop({ ok: false, label: 'Catalog refresh failed.' });
    host.showError(`Catalog refresh failed: ${formatErrorMessage(error)}`);
    return;
  }

  const changed = result.changed.length;
  const failed = result.failed.length;
  if (failed > 0) {
    const reasons = result.failed
      .map((f) => `${f.provider}: ${f.reason}`)
      .join('; ');
    const label =
      changed === 0
        ? 'Some catalogs failed to refresh.'
        : `Refreshed ${String(changed)} provider catalog${changed === 1 ? '' : 's'}; ${String(failed)} catalog${failed === 1 ? '' : 's'} failed.`;
    spinner.stop({ ok: false, label });
    host.showError(`Catalog refresh partial: ${reasons}`);
    return;
  }

  const label =
    changed === 0
      ? 'Catalogs up to date.'
      : `Refreshed ${String(changed)} provider catalog${changed === 1 ? '' : 's'}.`;
  spinner.stop({ ok: true, label });
  host.showStatus(label, 'success');
}
