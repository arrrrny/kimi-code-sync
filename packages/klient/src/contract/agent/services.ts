import { z } from 'zod';

import { maybe, noResult } from '../helpers.js';
import type { ServiceContract } from '../types.js';
import {
  activateSkillPayloadSchema,
  agentCommandInfoSchema,
  agentTaskInfoSchema,
  permissionModeSchema,
  planDataSchema,
  promptLaunchResultSchema,
  promptPayloadSchema,
  promptWithSkillsPayloadSchema,
  promptWithSkillsResultSchema,
  runShellCommandPayloadSchema,
  environmentBindingSchema,
  setModelResultSchema,
  sessionModelOverrideKindSchema,
  shellCommandResultSchema,
  steerResultSchema,
  steerEntrySchema,
  usageStatusSchema,
} from './schemas.js';

export const agentSkillContract = {
  activate: { input: z.tuple([activateSkillPayloadSchema]), output: promptWithSkillsResultSchema },
  promptWithSkills: {
    input: z.tuple([promptWithSkillsPayloadSchema]),
    output: promptWithSkillsResultSchema,
  },
} satisfies ServiceContract;

export const agentLoopContract = {
  submit: {
    input: z.tuple([promptPayloadSchema]),
    output: promptLaunchResultSchema,
  },
  notifyClient: {
    input: z.tuple([steerEntrySchema]),
    output: steerResultSchema,
  },
  cancelFromUser: { input: z.tuple([z.number().optional()]), output: noResult },
  cancelPrompt: { input: z.tuple([z.string()]), output: noResult },
} satisfies ServiceContract;

export const agentPermissionModeContract = {
  setModeAndBroadcast: { input: z.tuple([permissionModeSchema]), output: noResult },
} satisfies ServiceContract;

export const agentCommandContract = {
  list: { input: z.tuple([]), output: z.array(agentCommandInfoSchema) },
  run: { input: z.tuple([z.string(), z.string().optional()]), output: noResult },
} satisfies ServiceContract;

export const agentEnvironmentBindingContract = {
  current: { input: z.tuple([]), output: environmentBindingSchema },
} satisfies ServiceContract;

export const agentContextMemoryContract = {
  get: { input: z.tuple([]), output: z.array(z.unknown()) },
} satisfies ServiceContract;

export const agentTokenCountingContract = {
  statusSize: { input: z.tuple([]), output: z.number() },
} satisfies ServiceContract;

export const agentShellCommandContract = {
  run: {
    input: z.tuple([runShellCommandPayloadSchema]),
    output: shellCommandResultSchema,
  },
  cancel: { input: z.tuple([z.string()]), output: noResult },
} satisfies ServiceContract;

export const agentProfileContract = {
  getModel: { input: z.tuple([]), output: z.string() },
  setModel: { input: z.tuple([z.string()]), output: setModelResultSchema },
  setThinking: { input: z.tuple([z.string()]), output: noResult },
  getEffectiveThinkingLevel: { input: z.tuple([]), output: z.string() },
  setSessionModelOverride: { input: z.tuple([sessionModelOverrideKindSchema, z.string().nullable()]), output: noResult },
  getSessionModelOverride: { input: z.tuple([sessionModelOverrideKindSchema]), output: maybe(z.string()) },
  getAllSessionModelOverrides: { input: z.tuple([]), output: z.record(z.string(), z.string()) },
} satisfies ServiceContract;

export const agentUsageContract = {
  status: { input: z.tuple([]), output: usageStatusSchema },
} satisfies ServiceContract;

export const agentPlanContract = {
  status: { input: z.tuple([]), output: planDataSchema },
  enter: { input: z.tuple([]), output: noResult },
  clear: { input: z.tuple([]), output: noResult },
  cancel: { input: z.tuple([z.string().optional()]), output: noResult },
} satisfies ServiceContract;

export const mcpServerEntrySchema = z.object({
  name: z.string(),
  transport: z.enum(['stdio', 'http', 'sse']),
  status: z.enum(['pending', 'connected', 'failed', 'disabled', 'needs-auth', 'removed']),
  toolCount: z.number(),
  error: z.string().optional(),
  nextRetryAt: z.number().optional(),
});

export const agentMcpContract = {
  list: { input: z.tuple([]), output: z.array(mcpServerEntrySchema) },
} satisfies ServiceContract;

export const fullCompactionInputSchema = z.object({
  source: z.enum(['manual', 'auto']),
  instruction: z.string().optional(),
  withHandoff: z.boolean().optional(),
});

export const submitManualCompactionInputSchema = z.object({
  promptId: z.string().min(1).optional(),
  instruction: z.string().optional(),
  withHandoff: z.boolean().optional(),
});

export const submitManualCompactionAckSchema = z.object({
  promptId: z.string().min(1),
  acceptedAs: z.enum(['compact', 'queue']),
});

export const agentFullCompactionContract = {
  begin: { input: z.tuple([fullCompactionInputSchema]), output: z.boolean() },
  submitManual: {
    input: z.tuple([submitManualCompactionInputSchema.optional()]),
    output: submitManualCompactionAckSchema,
  },
  cancel: { input: z.tuple([]), output: z.boolean() },
  settled: { input: z.tuple([]), output: z.void() },
} satisfies ServiceContract;

export const rotateApiKeyInputSchema = z.object({
  provider: z.string().optional(),
});

export const rotateApiKeyResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('rotated'),
    provider: z.string(),
    previousKeyId: z.string().optional(),
    previousName: z.string().optional(),
    keyId: z.string(),
    name: z.string(),
    position: z.number(),
    keyCount: z.number(),
  }),
  z.object({
    outcome: z.literal('already-advanced'),
    provider: z.string(),
    keyId: z.string(),
    name: z.string(),
  }),
  z.object({
    outcome: z.literal('unavailable'),
    provider: z.string(),
    reason: z.enum([
      'rotate-keys-off',
      'single-key',
      'managed-provider',
      'oauth-provider',
      'unknown-provider',
      'no-active-key',
    ]),
  }),
]);

export const agentKeyRotationContract = {
  rotate: { input: z.tuple([rotateApiKeyInputSchema]), output: rotateApiKeyResultSchema },
} satisfies ServiceContract;

export const agentTaskContract = {
  list: {
    input: z.tuple([z.boolean().optional(), z.number().optional()]),
    output: z.array(agentTaskInfoSchema),
  },
  stopByUser: { input: z.tuple([z.string()]), output: maybe(agentTaskInfoSchema) },
  stop: {
    input: z.tuple([z.string(), z.string().optional()]),
    output: maybe(agentTaskInfoSchema),
  },
  readOutput: {
    input: z.tuple([z.string(), z.number().optional()]),
    output: z.string(),
  },
} satisfies ServiceContract;
