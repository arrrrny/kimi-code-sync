import { createDecorator } from '#/_base/di/instantiation';

import type { KeyRotationUnavailableReason } from '#/features/providerCatalog/catalog/provider/apiKeyRotation';

export interface RotateApiKeyInput {
  readonly provider?: string;
}

export type RotateApiKeyResult =
  | {
      readonly outcome: 'rotated';
      readonly provider: string;
      readonly previousKeyId?: string;
      readonly previousName?: string;
      readonly keyId: string;
      readonly name: string;
      readonly position: number;
      readonly keyCount: number;
    }
  | {
      readonly outcome: 'already-advanced';
      readonly provider: string;
      readonly keyId: string;
      readonly name: string;
    }
  | {
      readonly outcome: 'unavailable';
      readonly provider: string;
      readonly reason: KeyRotationUnavailableReason;
    };

export interface IAgentKeyRotationService {
  readonly _serviceBrand: undefined;

  rotate(input?: RotateApiKeyInput): Promise<RotateApiKeyResult>;
}

export const IAgentKeyRotationService = createDecorator<IAgentKeyRotationService>('agentKeyRotationService');