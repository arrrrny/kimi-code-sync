import { Service } from '#/_base/di/service';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { IAgentProfileService } from '#/agent/profile/profile';
import {
  keyEntries,
  resolveActiveKey,
  rotationEligibility,
} from '#/features/providerCatalog/catalog/provider/apiKeyRotation';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import {
  IAgentKeyRotationService,
  type RotateApiKeyInput,
  type RotateApiKeyResult,
} from './keyRotation';

export class AgentKeyRotationService extends Service implements IAgentKeyRotationService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
  ) {
    super();
  }

  async rotate(input?: RotateApiKeyInput): Promise<RotateApiKeyResult> {
    const providerName = this.resolveProviderName(input);
    if (providerName === undefined) {
      return { outcome: 'unavailable', provider: input?.provider ?? '', reason: 'unknown-provider' };
    }

    const eligibility = rotationEligibility(this.providers, providerName);
    if (!eligibility.eligible) {
      return { outcome: 'unavailable', provider: providerName, reason: eligibility.reason };
    }

    const controller = eligibility.controller;
    const previous = resolveActiveKey(this.providers.getProviderConfig(providerName));
    const target = controller.plan();
    if (target === undefined) {
      return { outcome: 'unavailable', provider: providerName, reason: 'no-active-key' };
    }

    const outcome = await controller.rotate(target.keyId);
    if (outcome.outcome === 'unavailable') {
      return { outcome: 'unavailable', provider: providerName, reason: 'unknown-provider' };
    }
    if (outcome.outcome === 'already-advanced') {
      return {
        outcome: 'already-advanced',
        provider: providerName,
        keyId: outcome.keyId,
        name: outcome.name,
      };
    }

    const entries = keyEntries(this.providers.getProviderConfig(providerName));
    const position = entries.findIndex(([keyId]) => keyId === outcome.keyId) + 1;
    return {
      outcome: 'rotated',
      provider: providerName,
      previousKeyId: previous?.keyId,
      previousName: previous?.entry.name,
      keyId: outcome.keyId,
      name: outcome.name,
      position,
      keyCount: controller.keyCount,
    };
  }

  private resolveProviderName(input?: RotateApiKeyInput): string | undefined {
    if (input?.provider !== undefined) return input.provider;
    const alias = this.profile.getModel();
    if (alias === '') return undefined;
    return this.profile.resolveModel(alias).providerName;
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentKeyRotationService,
  AgentKeyRotationService,
  ScopeActivation.OnScopeCreated,
  'keyRotation',
);