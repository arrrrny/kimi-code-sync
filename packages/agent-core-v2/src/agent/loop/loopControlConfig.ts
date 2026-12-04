import { z } from 'zod';

import { plainObjectToToml } from '#/app/config/toml';
import {
  COMPACTION_TRIGGER_RATIO_MAX,
  COMPACTION_TRIGGER_RATIO_MIN,
} from '#/agent/profile/profile';

export const LoopControlSchema = z.object({
  maxStepsPerTurn: z.number().int().min(0).optional(),
  maxAttemptsPerStep: z.number().int().min(0).optional(),
  maxRalphIterations: z.number().int().min(-1).optional(),
  reservedContextSize: z.number().int().min(0).optional(),
  compactionTriggerRatio: z.number().min(COMPACTION_TRIGGER_RATIO_MIN).max(COMPACTION_TRIGGER_RATIO_MAX).optional(),
  compactionTokenBudget: z.number().int().min(1).optional(),
  compactionMaxAttempts: z.number().int().min(1).optional(),
});

export type LoopControl = z.infer<typeof LoopControlSchema>;

export const loopControlToToml = (value: unknown, rawSnake: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  return plainObjectToToml(value as Record<string, unknown>, rawSnake);
};
