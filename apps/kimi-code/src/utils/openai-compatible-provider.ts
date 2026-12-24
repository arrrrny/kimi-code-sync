import { applyOpenAiCompatibleCatalog } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';
import { fetchOpenAIProviderModels } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/openai-compatible';
import type { KimiConfig, KimiConfigPatch } from '@moonshot-ai/kimi-code-sdk';

export interface OpenAiCompatibleProviderHost {
  getConfig(): Promise<KimiConfig>;
  setConfig(patch: KimiConfigPatch): Promise<KimiConfig>;
  removeProvider(providerId: string): Promise<KimiConfig>;
}

export interface RegisterOpenAiCompatibleProviderOptions {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModel?: string;
  readonly userAgent?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface RegisterOpenAiCompatibleProviderResult {
  readonly providerId: string;
  readonly modelIds: readonly string[];
  readonly defaultModel: string;
  readonly defaultModelNote?: string;
}

const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';

export function normalizeOpenAiCompatibleBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed.endsWith(CHAT_COMPLETIONS_SUFFIX)
    ? trimmed.slice(0, -CHAT_COMPLETIONS_SUFFIX.length).replace(/\/+$/, '')
    : trimmed;
}

export function openAiCompatibleProviderIdError(providerId: string): string | undefined {
  if (providerId.length === 0) return 'Provider name cannot be empty.';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(providerId)) {
    return `Provider name "${providerId}" may only contain letters, digits, dot, underscore and dash.`;
  }
  return undefined;
}

function matchRequestedModel(
  models: readonly { readonly id: string }[],
  requested: string | undefined,
): { readonly id: string } | undefined {
  if (requested === undefined || requested.length === 0) return undefined;
  return (
    models.find((model) => model.id === requested) ??
    models.find((model) => model.id.toLowerCase() === requested.toLowerCase())
  );
}

export async function registerOpenAiCompatibleProvider(
  host: OpenAiCompatibleProviderHost,
  options: RegisterOpenAiCompatibleProviderOptions,
): Promise<RegisterOpenAiCompatibleProviderResult> {
  const providerId = options.providerId.trim();
  const idError = openAiCompatibleProviderIdError(providerId);
  if (idError !== undefined) throw new Error(idError);

  const baseUrl = normalizeOpenAiCompatibleBaseUrl(options.baseUrl);
  if (baseUrl.length === 0) throw new Error('Base URL cannot be empty.');

  const apiKey = options.apiKey.trim();
  if (apiKey.length === 0) throw new Error('API key cannot be empty.');

  const models = await fetchOpenAIProviderModels(baseUrl, apiKey, {
    userAgent: options.userAgent,
    fetchImpl: options.fetchImpl,
  });

  let config = await host.getConfig();
  const previousDefault = config.defaultModel;
  const previous = config.providers[providerId];

  const freeModelsOnly = previous?.freeModelsOnly ?? false;
  const registeredModels =
    freeModelsOnly && models.some((model) => model.id.toLowerCase().includes('free'))
      ? models.filter((model) => model.id.toLowerCase().includes('free'))
      : models;
  const firstModel = registeredModels[0];
  if (firstModel === undefined) {
    throw new Error(`The endpoint at ${baseUrl}/models lists no usable models.`);
  }

  const requested = options.defaultModel?.trim();
  const selected = matchRequestedModel(registeredModels, requested);
  if (selected === undefined && requested !== undefined && requested.length > 0) {
    throw new Error(`Model "${requested}" is not listed by ${baseUrl}/models.`);
  }

  if (previous !== undefined) config = await host.removeProvider(providerId);

  config.providers[providerId] = {
    type: 'openai',
    displayName: previous?.displayName,
    baseUrl,
    apiKey,
    proxyUrl: previous?.proxyUrl,
    customHeaders: previous?.customHeaders,
    freeModelsOnly: previous?.freeModelsOnly,
    defaultModel: previous?.defaultModel,
  };

  const aliasPrefix = `${providerId}/`;
  applyOpenAiCompatibleCatalog(config, providerId, registeredModels, aliasPrefix);

  const previousDefaultStillValid =
    previousDefault !== undefined && config.models?.[previousDefault] !== undefined;
  const defaultModel =
    selected !== undefined
      ? `${aliasPrefix}${selected.id}`
      : previousDefaultStillValid
        ? previousDefault
        : `${aliasPrefix}${firstModel.id}`;
  config.defaultModel = defaultModel;

  const droppedPreviousDefault =
    selected === undefined &&
    previousDefault !== undefined &&
    previousDefault.startsWith(aliasPrefix) &&
    !previousDefaultStillValid;
  const defaultModelNote = droppedPreviousDefault
    ? `Previous default model ${previousDefault} is no longer listed; switched to ${defaultModel}.`
    : undefined;

  await host.setConfig({
    providers: config.providers,
    models: config.models,
    defaultModel,
  });

  return {
    providerId,
    modelIds: registeredModels.map((model) => model.id),
    defaultModel,
    defaultModelNote,
  };
}
