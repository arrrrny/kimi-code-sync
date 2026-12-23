import type { LlmRecovery, LlmRecoveryContext, LlmRecoveryEntry } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmRequest, LlmRequestModel } from '@moonshot-ai/core/llm/request';

import type { IConfigService } from '#/app/config/config';
import type { IFlagService } from '#/app/flag/flag';
import type { IAgentProfileService } from '#/agent/profile/profile';

import { resolveSubstituteCooldownMs, resolveSubstituteModelAlias } from './configSection';

export const SUBSTITUTE_MODEL_STRATEGY = 'substitute_model';
export const SUBSTITUTE_MODEL_WARNING_CODE = 'substitute-model';

export interface SubstituteModelSwap {
  readonly model: LlmRequestModel;
  readonly protocol?: LlmRequest['protocol'];
  readonly endpoint?: LlmRequest['endpoint'];
}

export interface SubstituteModelRecoveryDeps {
  readonly config: IConfigService;
  readonly flags: IFlagService;
  readonly profile: Pick<IAgentProfileService, 'getSessionModelOverride'>;
  readonly resolveSwap: (request: LlmRequest, alias: string) => SubstituteModelSwap;
}

const SUBSTITUTE_MODEL_RESERVE_KEY = 'substitute_reserve';

function isRateLimit(error: LlmRecoveryContext['error']): boolean {
  return error.kind === 'rate_limit';
}

export function createSubstituteModelRecovery(deps: SubstituteModelRecoveryDeps): LlmRecovery {
  return {
    propose: (ctx) => {
      if (!isRateLimit(ctx.error)) return undefined;
      const alias = resolveSubstituteModelAlias(deps.config, deps.flags, {
        substituteAlias: deps.profile.getSessionModelOverride('substitute'),
      });
      if (alias === undefined || alias === ctx.request.model.spec.name) return undefined;
      let swap: SubstituteModelSwap;
      try {
        swap = deps.resolveSwap(ctx.request, alias);
      } catch {
        return undefined;
      }
      const until = Date.now() + resolveSubstituteCooldownMs(deps.config, deps.flags);
      const entry: LlmRecoveryEntry = {
        strategy: SUBSTITUTE_MODEL_STRATEGY,
        action: alias,
        detail: `${ctx.request.model.spec.name} → ${alias} (rate limited; substitute reserved until the cooldown ends)`,
        reuse: { key: SUBSTITUTE_MODEL_RESERVE_KEY },
        rewrite: (request) => {
          const effective = request === ctx.request ? swap : deps.resolveSwap(request, alias);
          if (Date.now() >= until) return request;
          return {
            ...request,
            model: effective.model,
            protocol: effective.protocol ?? request.protocol,
            endpoint: effective.endpoint ?? request.endpoint,
          };
        },
      };
      return entry;
    },
  };
}
