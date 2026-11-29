import { describe, expect, it } from 'vitest';
import {
  repairGluedCodeFences,
  splitEmbeddedLanguageBlocks,
  splitMarkdownCodeProjects,
} from './code-projects';

describe('repairGluedCodeFences', () => {
  it('inserts closers when languages are glued without blank fences', () => {
    const glued = [
      '```javascript',
      'const x = 1;',
      '```css',
      'body { color: red }',
      '```html',
      '<h1>Hi</h1>',
      '```',
    ].join('\n');

    expect(repairGluedCodeFences(glued)).toBe(
      [
        '```javascript',
        'const x = 1;',
        '```',
        '```css',
        'body { color: red }',
        '```',
        '```html',
        '<h1>Hi</h1>',
        '```',
      ].join('\n'),
    );
  });

  it('repairs six-backtick glued language markers', () => {
    const glued = [
      '```javascript',
      'const x = 1;',
      '``````css',
      'body{}',
      '``````html',
      '<p>hi</p>',
      '```',
    ].join('\n');

    const repaired = repairGluedCodeFences(glued);
    expect(repaired).toContain('```\n```css\n');
    expect(repaired).toContain('```\n```html\n');
  });
});

describe('splitEmbeddedLanguageBlocks', () => {
  it('splits a javascript body that still contains css/html markers', () => {
    const code = [
      'const button = document.getElementById("bump");',
      'let clicks = 0;',
      '```css',
      '.card { color: red }',
      '```html',
      '<div class="card"></div>',
    ].join('\n');

    expect(splitEmbeddedLanguageBlocks('javascript', code)).toEqual([
      {
        language: 'javascript',
        code: 'const button = document.getElementById("bump");\nlet clicks = 0;',
      },
      { language: 'css', code: '.card { color: red }' },
      { language: 'html', code: '<div class="card"></div>' },
    ]);
  });
});

describe('splitMarkdownCodeProjects', () => {
  it('leaves single fences in markdown', () => {
    const content = 'Intro\n\n```js\nconst x = 1;\n```\n\nOutro';
    expect(splitMarkdownCodeProjects(content)).toEqual([
      { type: 'markdown', content },
    ]);
  });

  it('groups consecutive ordinary fences into a code project', () => {
    const content = [
      'Here is a mini site:',
      '',
      '```javascript',
      'console.log("hi")',
      '```',
      '',
      '```css',
      'body { color: red }',
      '```',
      '',
      '```html',
      '<h1>Hi</h1>',
      '```',
      '',
      'Enjoy!',
    ].join('\n');

    const segments = splitMarkdownCodeProjects(content);
    expect(segments).toHaveLength(3);
    expect(segments[1]).toEqual({
      type: 'code-project',
      files: [
        { language: 'javascript', code: 'console.log("hi")' },
        { language: 'css', code: 'body { color: red }' },
        { language: 'html', code: '<h1>Hi</h1>' },
      ],
    });
  });

  it('groups glued javascript/css/html fences from model output', () => {
    const content = [
      '```javascript',
      'const button = document.getElementById("bump");',
      'let value = 0;',
      '```css',
      '.card { color: red }',
      '```html',
      '<div class="card"></div>',
      '```',
    ].join('\n');

    expect(splitMarkdownCodeProjects(content)).toEqual([
      {
        type: 'code-project',
        files: [
          {
            language: 'javascript',
            code: 'const button = document.getElementById("bump");\nlet value = 0;',
          },
          { language: 'css', code: '.card { color: red }' },
          { language: 'html', code: '<div class="card"></div>' },
        ],
      },
    ]);
  });

  it('does not group special fences like mermaid', () => {
    const content = ['```js', '1', '```', '', '```mermaid', 'graph TD', '```'].join(
      '\n',
    );
    expect(splitMarkdownCodeProjects(content)).toEqual([
      { type: 'markdown', content },
    ]);
  });
});
