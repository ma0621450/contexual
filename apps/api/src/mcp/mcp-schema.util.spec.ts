import {
  parseToolsCatalog,
  reviveMcpArguments,
  toSafeAgentParameters,
} from './mcp-schema.util';

describe('mcp-schema.util', () => {
  it('flattens nested object/array properties for provider safety', () => {
    const parameters = toSafeAgentParameters({
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text' },
        filters: {
          type: 'object',
          description: 'Nested filters',
          properties: { tag: { type: 'string' } },
        },
        ids: { type: 'array', description: 'Ids', items: { type: 'string' } },
      },
      required: ['query', 'filters', 'missing'],
    });

    expect(parameters.properties.query).toEqual({
      type: 'string',
      description: 'Search text',
    });
    expect(parameters.properties.filters.type).toBe('string');
    expect(parameters.properties.filters.description).toContain('JSON object');
    expect(parameters.properties.ids.description).toContain('JSON array');
    expect(parameters.required).toEqual(['query', 'filters']);
  });

  it('revives stringified JSON arguments', () => {
    expect(
      reviveMcpArguments({
        plain: 'hello',
        nested: '{"a":1}',
        list: '[1,2]',
        broken: '{nope',
      }),
    ).toEqual({
      plain: 'hello',
      nested: { a: 1 },
      list: [1, 2],
      broken: '{nope',
    });
  });

  it('parses a stored tools catalog', () => {
    const tools = parseToolsCatalog([
      {
        name: 'complex_echo',
        description: 'Echo nested payload',
        inputSchema: {
          type: 'object',
          properties: {
            payload: { type: 'object', properties: { x: { type: 'number' } } },
          },
          required: ['payload'],
        },
      },
      { name: '' },
      null,
    ]);

    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('complex_echo');
    expect(tools[0]?.inputSchema.required).toEqual(['payload']);
  });
});
