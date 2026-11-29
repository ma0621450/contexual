import type { AgentToolDefinition } from '../chat/chat-tools';
import type { McpDiscoveredTool } from './mcp-client.service';

/**
 * Convert MCP JSON Schema into a provider-safe tool parameters object.
 * Deeply nested / exotic schemas (common in playground servers) are flattened
 * so OpenAI/Anthropic/Gemini tool calling does not reject the request.
 */
export function toSafeAgentParameters(
  inputSchema: McpDiscoveredTool['inputSchema'],
): AgentToolDefinition['parameters'] {
  const properties: Record<string, { type: string; description: string }> = {};
  for (const [key, value] of Object.entries(inputSchema.properties ?? {})) {
    properties[key] = simplifyProperty(key, value);
  }

  const required = (inputSchema.required ?? []).filter((name) =>
    Object.prototype.hasOwnProperty.call(properties, name),
  );

  return {
    type: 'object',
    properties,
    required,
  };
}

function simplifyProperty(
  key: string,
  value: unknown,
): { type: string; description: string } {
  if (!value || typeof value !== 'object') {
    return { type: 'string', description: key };
  }

  const schema = value as {
    type?: unknown;
    description?: unknown;
    enum?: unknown;
    items?: unknown;
    properties?: unknown;
  };
  const description =
    typeof schema.description === 'string' && schema.description.trim()
      ? schema.description.trim()
      : key;

  const rawType = Array.isArray(schema.type)
    ? String(schema.type[0] ?? 'string')
    : typeof schema.type === 'string'
      ? schema.type
      : 'string';

  if (rawType === 'number' || rawType === 'integer') {
    return { type: 'number', description };
  }
  if (rawType === 'boolean') {
    return { type: 'boolean', description };
  }
  if (rawType === 'array') {
    return {
      type: 'string',
      description: `${description} (JSON array)`,
    };
  }
  if (rawType === 'object' || schema.properties) {
    return {
      type: 'string',
      description: `${description} (JSON object)`,
    };
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return {
      type: 'string',
      description: `${description} (one of: ${schema.enum.map(String).join(', ')})`,
    };
  }
  return { type: 'string', description };
}

/** Best-effort: if the model stringified nested JSON args, parse them back. */
export function reviveMcpArguments(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...args };
  for (const [key, value] of Object.entries(next)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (
      !(trimmed.startsWith('{') || trimmed.startsWith('[')) ||
      trimmed.length < 2
    ) {
      continue;
    }
    try {
      next[key] = JSON.parse(trimmed) as unknown;
    } catch {
      // keep original string
    }
  }
  return next;
}

export function parseToolsCatalog(raw: unknown): McpDiscoveredTool[] {
  if (!Array.isArray(raw)) return [];
  const tools: McpDiscoveredTool[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.name !== 'string' || !row.name.trim()) continue;
    const description =
      typeof row.description === 'string' && row.description.trim()
        ? row.description.trim()
        : `MCP tool ${row.name}`;
    const inputSchema =
      row.inputSchema && typeof row.inputSchema === 'object'
        ? (row.inputSchema as McpDiscoveredTool['inputSchema'])
        : { type: 'object' as const, properties: {} };
    tools.push({
      name: row.name,
      description,
      inputSchema: {
        type: 'object',
        properties:
          inputSchema.properties && typeof inputSchema.properties === 'object'
            ? inputSchema.properties
            : {},
        required: Array.isArray(inputSchema.required)
          ? inputSchema.required.filter(
              (entry): entry is string => typeof entry === 'string',
            )
          : undefined,
      },
    });
  }
  return tools;
}
