import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AnySchema, SchemaOutput } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  AnnotationsSchema,
  AudioContentSchema,
  CallToolResultSchema,
  EmbeddedResourceSchema,
  ErrorCode,
  ImageContentSchema,
  McpError,
  ResourceLinkSchema,
  TextContentSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { isAbortError } from '#/_base/utils/abort';
import { isMcpTransportFailure, McpToolOutcomeUnknownError } from './client-shared';

const REQUEST_TIMEOUT_CODE: number = ErrorCode.RequestTimeout;

let toolResultSchema: typeof CallToolResultSchema | undefined;

function getToolResultSchema(): typeof CallToolResultSchema {
  if (toolResultSchema !== undefined) return toolResultSchema;
  const lastModified = z.union([
    z.iso.datetime({ offset: true }),
    z.iso.datetime({ offset: true, precision: -1 }),
  ]);
  const annotations = AnnotationsSchema.extend({ lastModified: lastModified.optional() }).optional();
  const block = z.union([
    TextContentSchema.extend({ annotations }),
    ImageContentSchema.extend({ annotations }),
    AudioContentSchema.extend({ annotations }),
    ResourceLinkSchema.extend({ annotations }),
    EmbeddedResourceSchema.extend({ annotations }),
  ]);
  toolResultSchema = CallToolResultSchema.extend({
    content: z.array(block).default([]),
  }) as unknown as typeof CallToolResultSchema;
  return toolResultSchema;
}

export class McpSdkClient extends Client {
  override request<T extends AnySchema>(
    request: Parameters<Client['request']>[0],
    resultSchema: T,
    options?: RequestOptions,
  ): Promise<SchemaOutput<T>> {
    const isToolResult = (resultSchema as AnySchema) === CallToolResultSchema;
    return super.request(request, isToolResult ? (getToolResultSchema() as AnySchema as T) : resultSchema, options);
  }

  override async callTool(
    ...[params, resultSchema, options]: Parameters<Client['callTool']>
  ): ReturnType<Client['callTool']> {
    const transport = this.transport;
    const sessionId = transport?.sessionId;
    try {
      return await super.callTool(params, resultSchema, options);
    } catch (error) {
      if (!transport || options?.signal?.aborted || isAbortError(error)) throw error;
      if (sessionId && error instanceof StreamableHTTPError && error.code === 404) {
        throw new McpError(ErrorCode.ConnectionClosed, 'MCP session expired');
      }
      const timedOut = error instanceof McpError && error.code === REQUEST_TIMEOUT_CODE;
      if (error instanceof Error && (isMcpTransportFailure(error) || timedOut)) {
        throw new McpToolOutcomeUnknownError(error);
      }
      throw error;
    }
  }
}
