import type { AvailableCommand } from '@agentclientprotocol/sdk';
import type {
  AgentHandle,
  AgentTaskInfo,
  Klient,
  McpServerEntry,
  RotateApiKeyResult,
  SessionHandle,
  UsageStatus,
} from '@moonshot-ai/klient';

export const ACP_BUILTIN_SLASH_COMMANDS = [
  {
    name: 'compact',
    description: 'Compact the conversation context',
    input: { hint: '<optional custom summarization instructions>' },
  },
  {
    name: 'compact-with-handoff',
    description: 'Compact the context, writing a handoff document first',
    input: { hint: '<optional custom summarization instructions>' },
  },
  {
    name: 'rotate',
    description: 'Switch to the next API key for the current provider',
    input: { hint: '[provider]' },
  },
  {
    name: 'status',
    description: 'Show current session status',
  },
  {
    name: 'usage',
    description: 'Show session token usage',
  },
  {
    name: 'mcp',
    description: 'Show MCP server status',
  },
  {
    name: 'tasks',
    description: 'List background tasks',
  },
  {
    name: 'help',
    description: 'Show available ACP commands',
  },
] as const satisfies readonly AvailableCommand[];

export type AcpBuiltinSlashCommandName = (typeof ACP_BUILTIN_SLASH_COMMANDS)[number]['name'];

export const ACP_BUILTIN_SLASH_COMMAND_NAMES = new Set<string>(
  ACP_BUILTIN_SLASH_COMMANDS.map((command) => command.name),
);

export function isAcpBuiltinSlashCommand(name: string): name is AcpBuiltinSlashCommandName {
  return ACP_BUILTIN_SLASH_COMMAND_NAMES.has(name);
}

export interface BuiltinCommandDeps {
  readonly klient: Klient;
  readonly session: SessionHandle;
  readonly agent: AgentHandle;
  readonly sessionId: string;
  readonly modelId: string;
  readonly thinkingEnabled: boolean;
  readonly modeId: string;
  readonly availableCommands: readonly AvailableCommand[];
}

export async function runBuiltinSlashCommand(
  name: AcpBuiltinSlashCommandName,
  deps: BuiltinCommandDeps,
  args = '',
): Promise<string> {
  switch (name) {
    case 'help':
      return helpText(deps.availableCommands);
    case 'status':
      return statusText(await deps.session.get(), deps);
    case 'usage':
      return usageText(
        await deps.agent.getUsage(),
        await deps.agent.getContext(),
        (await deps.klient.global.kosong.listModels()).find((item) => item.model === deps.modelId)
          ?.max_context_size,
      );
    case 'tasks':
      return tasksText(await deps.agent.getTasks({ activeOnly: true }));
    case 'mcp':
      return mcpText(await deps.agent.getMcpServers());
    case 'compact': {
      const result = await deps.agent.compact({
        instruction: args === '' ? undefined : args,
      });
      return result.acceptedAs === 'queue'
        ? 'Context compaction scheduled — it will run right after the current turn finishes.'
        : 'Context compaction started — it runs in the background and the compacted context applies once it finishes.';
    }
    case 'compact-with-handoff': {
      const started = await deps.agent.compact({
        instruction: args === '' ? undefined : args,
        withHandoff: true,
      });
      return started
        ? 'Context compaction started — a handoff document is written first, then the compacted context applies once it finishes.'
        : 'A context compaction is already running.';
    }
    case 'rotate': {
      const result = await deps.agent.rotateApiKey(args === '' ? undefined : { provider: args });
      return rotateText(result);
    }
  }
}

type RotateUnavailableReason = Extract<RotateApiKeyResult, { outcome: 'unavailable' }>['reason'];

function rotateText(result: RotateApiKeyResult): string {
  switch (result.outcome) {
    case 'rotated': {
      const previous =
        result.previousKeyId === undefined
          ? (result.previousName ?? '(none)')
          : `${result.previousName ?? result.previousKeyId} (${result.previousKeyId})`;
      return `Rotated ${result.provider}: ${previous} → ${result.name} (${result.keyId}) — key ${result.position} of ${result.keyCount}.`;
    }
    case 'already-advanced':
      return `${result.provider}: already on ${result.name} (${result.keyId}); no change.`;
    case 'unavailable':
      return `${result.provider}: ${rotateUnavailableText(result.reason)}`;
  }
}

function rotateUnavailableText(reason: RotateUnavailableReason): string {
  switch (reason) {
    case 'rotate-keys-off':
      return 'key rotation is off (rotate_keys = false).';
    case 'single-key':
      return 'only a single key is configured.';
    case 'managed-provider':
      return 'managed provider does not support key rotation.';
    case 'oauth-provider':
      return 'OAuth provider does not support key rotation.';
    case 'unknown-provider':
      return 'unknown provider.';
    case 'no-active-key':
      return 'no active key is configured.';
  }
}

function helpText(commands: readonly AvailableCommand[]): string {
  const lines = commands.map((command) => `/${command.name} — ${command.description}`);
  return ['Available commands:', ...lines].join('\n');
}

function statusText(
  meta: { readonly title?: string; readonly cwd?: string },
  deps: BuiltinCommandDeps,
): string {
  const lines = [
    `Session: ${deps.sessionId}`,
    `Model: ${deps.modelId === '' ? '(unbound)' : deps.modelId} (thinking: ${deps.thinkingEnabled ? 'on' : 'off'})`,
    `Mode: ${deps.modeId}`,
    `Working directory: ${meta.cwd ?? '(unknown)'}`,
  ];
  if (meta.title !== undefined && meta.title !== '') {
    lines.splice(1, 0, `Title: ${meta.title}`);
  }
  return lines.join('\n');
}

function usageText(
  usage: UsageStatus,
  context: { readonly tokenCount: number },
  contextSize: number | undefined,
): string {
  const lines = [
    contextSize !== undefined
      ? `Context: ${context.tokenCount} / ${contextSize} tokens (${Math.round((context.tokenCount / contextSize) * 100)}%)`
      : `Context: ${context.tokenCount} tokens`,
  ];
  const total = usage.total;
  if (total === undefined) {
    lines.push('Session total: no LLM calls yet');
  } else {
    const input =
      total.inputCacheRead === undefined
        ? undefined
        : total.inputOther + total.inputCacheRead + total.inputCacheCreation;
    lines.push(
      input === undefined
        ? `Session total: input unknown, ${total.output} output`
        : `Session total: ${input} input, ${total.output} output`,
    );
  }
  return lines.join('\n');
}

function tasksText(tasks: readonly AgentTaskInfo[]): string {
  if (tasks.length === 0) return 'No background tasks.';
  const lines = tasks.map((task) => `- ${task.taskId}: ${task.description} (${task.status})`);
  return [`Background tasks (${tasks.length}):`, ...lines].join('\n');
}

function mcpText(servers: readonly McpServerEntry[]): string {
  if (servers.length === 0) return 'No MCP servers configured for this session.';
  const lines = servers.map((server) => {
    const line = `- ${server.name} (${server.transport}): ${server.status}, ${server.toolCount} tools`;
    return server.error !== undefined && server.error !== '' ? `${line} — ${server.error}` : line;
  });
  return [`MCP servers (${servers.length}):`, ...lines].join('\n');
}
