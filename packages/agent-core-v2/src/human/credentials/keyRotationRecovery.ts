import {
  API_KEY_ROTATION_STRATEGY,
  isAuthRejection,
  rotationCount,
  rotationFailed,
  type LlmRecovery,
  type LlmRecoveryContext,
} from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmKeyRotationController } from '@moonshot-ai/core/llm/request';
import type { LlmErrorMessage } from '@moonshot-ai/core/llm/response';

export { API_KEY_ROTATION_STRATEGY };

const SERVER_ERROR_STATUSES = new Set([500, 502, 503, 504, 529]);

function isTransientServerError(error: LlmErrorMessage): boolean {
  if (error.kind === 'overloaded') return true;
  return error.kind === 'status'
    && error.statusCode !== undefined
    && SERVER_ERROR_STATUSES.has(error.statusCode);
}

function qualifies(
  error: LlmErrorMessage,
  attempt: number,
  maxAttempts: number,
  controller: LlmKeyRotationController,
): boolean {
  if (isAuthRejection(error)) return controller.rotateKeys !== false;
  if (error.kind === 'rate_limit') {
    return attempt >= maxAttempts && controller.rotateKeys !== false;
  }
  if (isTransientServerError(error)) return controller.rotateKeysOnServerErrors === true;
  return false;
}

function eligible(ctx: LlmRecoveryContext): LlmKeyRotationController | undefined {
  const controller = ctx.endpoint?.credentials?.rotation?.();
  if (controller === undefined) return undefined;
  return qualifies(ctx.error, ctx.attempt, ctx.maxAttempts, controller) ? controller : undefined;
}

function spent(ctx: LlmRecoveryContext, controller: LlmKeyRotationController): boolean {
  return rotationCount(ctx.appliedRecoveries) >= controller.keyCount - 1;
}

function detailOf(controller: LlmKeyRotationController, keyId: string, name: string): string {
  return `${controller.providerName} → ${name} (${keyId})`;
}

function exhaustedDetailOf(controller: LlmKeyRotationController): string {
  return `${controller.providerName}: all ${controller.keyCount} configured keys were tried`;
}

export const keyRotationRecovery: LlmRecovery = {
  propose: (ctx) => {
    const controller = eligible(ctx);
    if (controller === undefined) return undefined;
    if (rotationFailed(ctx.appliedRecoveries)) return undefined;
    if (spent(ctx, controller)) return undefined;
    const target = controller.plan();
    if (target === undefined) return undefined;
    return {
      strategy: API_KEY_ROTATION_STRATEGY,
      action: target.keyId,
      detail: detailOf(controller, target.keyId, target.name),
      beforeNextAttempt: async () => {
        const outcome = await controller.rotate(target.keyId);
        if (outcome.outcome === 'unavailable') {
          throw new Error(`key rotation for ${controller.providerName} is no longer available`);
        }
      },
    };
  },
  exhausted: (ctx) => {
    const controller = eligible(ctx);
    if (controller === undefined) return undefined;
    if (!spent(ctx, controller)) return undefined;
    return {
      strategy: API_KEY_ROTATION_STRATEGY,
      action: 'exhausted',
      detail: exhaustedDetailOf(controller),
    };
  },
};