import type {
  LlmCredential,
  LlmCredentialProvider,
  LlmKeyRotationController,
  LlmKeyRotationOutcome,
} from '@moonshot-ai/core/llm/request';

import { nonEmpty } from '../model/model-auth';
import type { IProviderCatalogService } from '../providerCatalogService';

import type { ProviderConfig } from './provider';

export interface ProviderApiKey {
  key: string;
  name: string;
  proxyUrl?: string;
}

declare module './provider' {
  interface ProviderConfig {
    proxyUrl?: string;
    apiKeys?: Record<string, ProviderApiKey>;
    activeApiKeyId?: string;
    rotateKeys?: boolean;
    rotateKeysOnServerErrors?: boolean;
    freeModelsOnly?: boolean;
  }
}

const MANAGED_PROVIDER_PREFIX = 'managed:';

const rotationChains = new Map<string, Promise<void>>();

interface ResolvedKey {
  readonly keyId: string;
  readonly entry: ProviderApiKey;
}

export function keyEntries(config: ProviderConfig | undefined): Array<[string, ProviderApiKey]> {
  if (config?.apiKeys === undefined) return [];
  return Object.entries(config.apiKeys);
}

export function resolveActiveKey(config: ProviderConfig | undefined): ResolvedKey | undefined {
  const entries = keyEntries(config);
  if (entries.length === 0) return undefined;
  const activeId = config?.activeApiKeyId;
  const match = entries.find(([keyId]) => keyId === activeId);
  return match === undefined ? undefined : { keyId: match[0], entry: match[1] };
}

function planNext(config: ProviderConfig | undefined): ResolvedKey | undefined {
  const entries = keyEntries(config);
  if (entries.length === 0) return undefined;
  const activeId = config?.activeApiKeyId;
  const index = entries.findIndex(([keyId]) => keyId === activeId);
  const next = entries[(index + 1) % entries.length];
  return next === undefined ? undefined : { keyId: next[0], entry: next[1] };
}

function credentialOf(
  config: ProviderConfig | undefined,
  fallbackApiKey: string | undefined,
): LlmCredential | undefined {
  const active = resolveActiveKey(config);
  if (active !== undefined) {
    const proxyUrl = nonEmpty(active.entry.proxyUrl) ?? nonEmpty(config?.proxyUrl);
    return { apiKey: active.entry.key, proxyUrl };
  }
  const legacy = nonEmpty(config?.apiKey) ?? nonEmpty(fallbackApiKey);
  if (legacy === undefined) return undefined;
  return { apiKey: legacy, proxyUrl: nonEmpty(config?.proxyUrl) };
}

class ApiKeyRotationController implements LlmKeyRotationController {
  constructor(
    private readonly providers: IProviderCatalogService,
    readonly providerName: string,
  ) {}

  get keyCount(): number {
    return keyEntries(this.providers.getProviderConfig(this.providerName)).length;
  }

  get rotateKeys(): boolean {
    return this.providers.getProviderConfig(this.providerName)?.rotateKeys === true;
  }

  get rotateKeysOnServerErrors(): boolean {
    return this.providers.getProviderConfig(this.providerName)?.rotateKeysOnServerErrors === true;
  }

  plan(): { readonly keyId: string; readonly name: string } | undefined {
    const next = planNext(this.providers.getProviderConfig(this.providerName));
    return next === undefined ? undefined : { keyId: next.keyId, name: next.entry.name };
  }

  async rotate(expectedKeyId: string | undefined): Promise<LlmKeyRotationOutcome> {
    return this.serialize(() => this.apply(expectedKeyId));
  }

  private async apply(expectedKeyId: string | undefined): Promise<LlmKeyRotationOutcome> {
    const config = this.providers.getProviderConfig(this.providerName);
    if (config === undefined) return { outcome: 'unavailable' };
    const next = planNext(config);
    if (next === undefined) return { outcome: 'unavailable' };
    if (next.keyId !== expectedKeyId) {
      const active = resolveActiveKey(config);
      if (active === undefined) return { outcome: 'unavailable' };
      return { outcome: 'already-advanced', keyId: active.keyId, name: active.entry.name };
    }
    await this.providers.setProviderConfig(this.providerName, {
      ...config,
      activeApiKeyId: next.keyId,
    });
    return { outcome: 'rotated', keyId: next.keyId, name: next.entry.name };
  }

  private async serialize(run: () => Promise<LlmKeyRotationOutcome>): Promise<LlmKeyRotationOutcome> {
    const previous = rotationChains.get(this.providerName) ?? Promise.resolve();
    const result = previous.then(run, run);
    rotationChains.set(
      this.providerName,
      result.then(
        () => {},
        () => {},
      ),
    );
    return result;
  }
}

function rotationFor(
  providers: IProviderCatalogService,
  providerName: string,
): LlmKeyRotationController | undefined {
  const eligibility = rotationEligibility(providers, providerName);
  return eligibility.eligible ? eligibility.controller : undefined;
}

export type KeyRotationUnavailableReason =
  | 'rotate-keys-off'
  | 'single-key'
  | 'managed-provider'
  | 'oauth-provider'
  | 'unknown-provider'
  | 'no-active-key';

export type KeyRotationEligibility =
  | { readonly eligible: true; readonly controller: LlmKeyRotationController }
  | { readonly eligible: false; readonly reason: KeyRotationUnavailableReason };

export function rotationEligibility(
  providers: IProviderCatalogService,
  providerName: string,
): KeyRotationEligibility {
  if (providerName.startsWith(MANAGED_PROVIDER_PREFIX)) {
    return { eligible: false, reason: 'managed-provider' };
  }
  const config = providers.getProviderConfig(providerName);
  if (config === undefined) return { eligible: false, reason: 'unknown-provider' };
  if (config.oauth !== undefined) return { eligible: false, reason: 'oauth-provider' };
  if (config.rotateKeys !== true && config.rotateKeysOnServerErrors !== true) {
    return { eligible: false, reason: 'rotate-keys-off' };
  }
  if (keyEntries(config).length < 2) return { eligible: false, reason: 'single-key' };
  return { eligible: true, controller: new ApiKeyRotationController(providers, providerName) };
}

export function createKeyedCredentialProvider(args: {
  readonly providers: IProviderCatalogService;
  readonly providerName: string;
  readonly fallbackApiKey?: string;
}): LlmCredentialProvider {
  return {
    resolve: () => credentialOf(args.providers.getProviderConfig(args.providerName), args.fallbackApiKey),
    rotation: () => rotationFor(args.providers, args.providerName),
    get keyCount() {
      return keyEntries(args.providers.getProviderConfig(args.providerName)).length;
    },
  };
}
