import {
  isAuthRejection,
  rotationCount,
  rotationFailed,
  type LlmRecovery,
  type LlmRecoveryContext,
  type LlmRecoveryEntry,
} from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmErrorMessage } from '@moonshot-ai/core/llm/response';
import type { LlmRequest, LlmRequestModel, ThinkingRequestOptions } from '@moonshot-ai/core/llm/request';

import type { IConfigService } from '#/app/config/config';
import type { IFlagService } from '#/app/flag/flag';
import type { IAgentProfileService } from '#/agent/profile/profile';
import { resolveFallbackModel } from './configSection';

export const FALLBACK_MODEL_STRATEGY = 'fallback_model';
export const FALLBACK_MODEL_WARNING_CODE = 'fallback-model';

export interface FallbackModelSwap {
  readonly model: LlmRequestModel;
  readonly protocol?: LlmRequest['protocol'];
  readonly endpoint?: LlmRequest['endpoint'];
}

export interface FallbackModelRecoveryDeps {
  readonly config: IConfigService;
  readonly flags: IFlagService;
  readonly profile: Pick<IAgentProfileService, 'getSessionModelOverride'>;
  readonly resolveSwap: (
    request: LlmRequest,
    alias: string,
    thinking?: ThinkingRequestOptions['effort'],
  ) => FallbackModelSwap;
}

const FALLBACK_ELIGIBLE_KINDS: ReadonlySet<LlmErrorMessage['kind']> = new Set([
  'provider',
  'timeout',
  'connection',
  'quota_exhausted',
]);

const FALLBACK_MODEL_RESERVE_KEY = 'fallback_reserve';
const FALLBACK_MODEL_RESERVE_MS = 10 * 60 * 1000;

function isRotationEligible(error: LlmErrorMessage): boolean {
  return error.kind === 'rate_limit' || isAuthRejection(error);
}

function isServerSideFault(error: LlmErrorMessage): boolean {
  if (error.kind === 'overloaded') return true;
  return error.kind === 'status' && error.statusCode !== undefined && error.statusCode >= 500;
}

function isModelNotFound(error: LlmErrorMessage): boolean {
  if (error.kind !== 'status') return false;
  if (error.statusCode === 404) return true;
  return /unknown model|model\s+(?:not found|does not exist)|please check the model code/i.test(
    error.message,
  );
}

function rotationAvailable(ctx: LlmRecoveryContext): boolean {
  const applied = ctx.appliedRecoveries;
  if (rotationFailed(applied)) return false;
  const controller = ctx.endpoint?.credentials?.rotation?.();
  if (controller === undefined) return false;
  return rotationCount(applied) < controller.keyCount - 1;
}

function triedAliases(ctx: LlmRecoveryContext): Set<string> {
  const tried = new Set<string>([ctx.request.model.spec.name]);
  for (const record of ctx.appliedRecoveries) {
    if (record.strategy === FALLBACK_MODEL_STRATEGY) tried.add(record.action);
  }
  return tried;
}

export function createFallbackModelRecovery(deps: FallbackModelRecoveryDeps): LlmRecovery {
  return {
    propose: (ctx) => {
      const fallback = resolveFallbackModel(deps.config, deps.flags, {
        fallbackAlias: deps.profile.getSessionModelOverride('fallback'),
      });
      const secondaryFallbackAlias = deps.profile.getSessionModelOverride('fallbackSecondary');
      if (fallback === undefined && secondaryFallbackAlias === undefined) return undefined;

      if (isRotationEligible(ctx.error)) {
        if (rotationAvailable(ctx)) return undefined;
      } else if (
        !FALLBACK_ELIGIBLE_KINDS.has(ctx.error.kind) &&
        !isModelNotFound(ctx.error) &&
        !isServerSideFault(ctx.error)
      ) {
        return undefined;
      }

      const tried = triedAliases(ctx);
      const thinking = ctx.request.model.thinking?.effort;
      const aliases = [fallback?.model, secondaryFallbackAlias ?? fallback?.secondaryModel];
      for (const alias of aliases) {
        if (alias === undefined || tried.has(alias)) continue;
        let swap: FallbackModelSwap;
        try {
          swap = deps.resolveSwap(ctx.request, alias, thinking);
        } catch {
          tried.add(alias);
          continue;
        }
        const entry: LlmRecoveryEntry = {
          strategy: FALLBACK_MODEL_STRATEGY,
          action: alias,
          detail: isServerSideFault(ctx.error)
            ? `${ctx.request.model.spec.name} → ${alias} (server error; fallback reserved for 10 minutes)`
            : `${ctx.request.model.spec.name} → ${alias}`,
          rewrite: (request) => ({
            ...request,
            model: swap.model,
            protocol: swap.protocol ?? request.protocol,
            endpoint: swap.endpoint ?? request.endpoint,
          }),
        };
        if (!isServerSideFault(ctx.error)) return entry;
        const until = Date.now() + FALLBACK_MODEL_RESERVE_MS;
        return {
          ...entry,
          reuse: { key: FALLBACK_MODEL_RESERVE_KEY },
          rewrite: (request) => {
            if (Date.now() >= until) return request;
            let reserved: FallbackModelSwap;
            try {
              reserved = deps.resolveSwap(request, alias, request.model.thinking?.effort);
            } catch {
              return request;
            }
            return {
              ...request,
              model: reserved.model,
              protocol: reserved.protocol ?? request.protocol,
              endpoint: reserved.endpoint ?? request.endpoint,
            };
          },
        };
      }
      return undefined;
    },
  };
}