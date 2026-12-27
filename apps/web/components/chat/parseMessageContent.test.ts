import { describe, expect, it } from 'vitest';
import {
  extractFakeToolTags,
  parseMessageContent,
} from './parseMessageContent';

describe('parseMessageContent', () => {
  it('turns invented <tool> dumps into clean tool chips', () => {
    const content = [
      '<tool> { "tool": "mcp_cmwvpdwpr0_add", "params": { "a": 458, "b": 762 } } </tool>',
      'The sum of 458 + 762 is 1220.',
    ].join('\n');

    const segments = parseMessageContent(content);
    expect(segments[0]).toMatchObject({
      type: 'tool',
      data: { title: 'add', status: 'done' },
    });
    const markdown = segments.find((segment) => segment.type === 'markdown');
    expect(markdown?.type === 'markdown' && markdown.content).toContain(
      'The sum of 458 + 762 is 1220.',
    );
    expect(markdown?.type === 'markdown' && markdown.content).not.toContain(
      '<tool>',
    );
    expect(extractFakeToolTags(content).tools[0]?.title).toBe('add');
  });

  it('extracts thinking, mcq, and canvas blocks', () => {
    const content = [
      '<thinking>',
      'Consider tradeoffs',
      '</thinking>',
      '',
      'Here is a quiz:',
      '',
      '```mcq',
      JSON.stringify({
        question: '2 + 2?',
        options: ['3', '4', '5'],
        answer: 1,
        explanation: 'Basic math',
      }),
      '```',
      '',
      '```canvas title="Card" language="html"',
      '<div>Hello</div>',
      '```',
      '',
      'Done.',
    ].join('\n');

    const segments = parseMessageContent(content);
    expect(segments.map((segment) => segment.type)).toEqual([
      'thinking',
      'markdown',
      'mcq',
      'canvas',
      'markdown',
    ]);

    const thinking = segments.find((segment) => segment.type === 'thinking');
    expect(thinking).toMatchObject({
      type: 'thinking',
      content: 'Consider tradeoffs',
      streaming: false,
    });

    const mcq = segments.find((segment) => segment.type === 'mcq');
    expect(mcq).toMatchObject({
      type: 'mcq',
      data: {
        question: '2 + 2?',
        options: ['3', '4', '5'],
        answer: 1,
      },
    });

    const canvas = segments.find((segment) => segment.type === 'canvas');
    expect(canvas).toMatchObject({
      type: 'canvas',
      artifact: {
        title: 'Card',
        language: 'html',
        content: '<div>Hello</div>',
      },
    });
  });

  it('keeps ordinary code fences in markdown', () => {
    const segments = parseMessageContent(
      ['```ts', 'const total = 10;', '```'].join('\n'),
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]?.type).toBe('markdown');
  });

  it('parses mcq JSON with curly quotes and never leaves raw mcq code', () => {
    const content = [
      '```mcq',
      '{',
      '  "question": "Delete the GitHub repository “MytestGithub” permanently?",',
      '  "options": ["Yes, delete it permanently", "No, keep it"],',
      '}',
      '```',
    ].join('\n');

    const segments = parseMessageContent(content);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      type: 'mcq',
      data: {
        question: "Delete the GitHub repository 'MytestGithub' permanently?",
        options: ['Yes, delete it permanently', 'No, keep it'],
      },
    });
    expect(segments.some((segment) => segment.type === 'markdown')).toBe(
      false,
    );
  });


  it('omits broken mcq fences instead of rendering Expand JSON', () => {
    const segments = parseMessageContent(
      ['```mcq', '{ "question": "Broken"', '```'].join('\n'),
    );
    expect(segments.find((segment) => segment.type === 'mcq')).toBeUndefined();
    expect(
      segments.every(
        (segment) =>
          segment.type !== 'markdown' || !segment.content.includes('```mcq'),
      ),
    ).toBe(true);
  });


  it('marks incomplete thinking as streaming', () => {
    const segments = parseMessageContent('<thinking>\nStill working');
    expect(segments).toEqual([
      {
        type: 'thinking',
        content: 'Still working',
        streaming: true,
      },
    ]);
  });

  it('extracts collapse and filetree blocks', () => {
    const segments = parseMessageContent(
      [
        '```collapse title="Notes"',
        'Hidden details',
        '```',
        '',
        '```filetree',
        'src',
        '  app.ts',
        '```',
      ].join('\n'),
    );
    expect(segments.map((segment) => segment.type)).toEqual([
      'collapse',
      'filetree',
    ]);
  });

  it('parses tool steps and citation markers', () => {
    const content = [
      'Reading 【policy.pdf】 now.',
      '',
      '```tool',
      JSON.stringify({
        title: 'Scanning files',
        status: 'done',
        detail: '3 matches',
      }),
      '```',
    ].join('\n');

    const segments = parseMessageContent(content);
    expect(segments.some((segment) => segment.type === 'citation')).toBe(true);
    expect(segments.some((segment) => segment.type === 'tool')).toBe(true);
  });

  it('parses csv download fences', () => {
    const segments = parseMessageContent(
      ['```csv title="tasks.csv"', 'ID,Task', '1,Plan', '```'].join('\n'),
    );
    expect(segments).toEqual([
      {
        type: 'download',
        filename: 'tasks.csv',
        content: 'ID,Task\n1,Plan',
        mimeType: 'text/csv;charset=utf-8',
        label: 'tasks.csv',
      },
    ]);
  });
});
