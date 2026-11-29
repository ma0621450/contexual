import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { buildCodePreview, CodeScreen } from './CodeScreen';

describe('buildCodePreview', () => {
  it('combines html css and js into one preview document', () => {
    const preview = buildCodePreview([
      { language: 'javascript', code: 'document.body.dataset.ok = "1"' },
      { language: 'css', code: 'body{color:red}' },
      { language: 'html', code: '<h1>Hi</h1>' },
    ]);
    expect(preview?.language).toBe('html');
    expect(preview?.content).toContain('<h1>Hi</h1>');
    expect(preview?.content).toContain('body{color:red}');
    expect(preview?.content).toContain('document.body.dataset.ok');
  });

  it('returns null when nothing is previewable', () => {
    expect(
      buildCodePreview([{ language: 'python', code: 'print(1)' }]),
    ).toBeNull();
  });
});

describe('CodeScreen', () => {
  it('shows language tabs copy download and expand', () => {
    render(
      <CodeScreen
        files={[
          { language: 'javascript', code: 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;' },
          { language: 'css', code: 'body{}' },
          { language: 'html', code: '<p>Hi</p>' },
        ]}
      />,
    );

    expect(screen.getByRole('tab', { name: 'Javascript' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'CSS' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'HTML' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview code' })).toBeInTheDocument();
  });

  it('opens a single preview dialog when Preview is clicked', async () => {
    const user = userEvent.setup();
    render(
      <CodeScreen files={[{ language: 'html', code: '<h1>Hello</h1>' }]} />,
    );

    await user.click(screen.getByRole('button', { name: 'Preview code' }));
    expect(screen.getByTitle('HTML preview')).toBeInTheDocument();
  });

  it('hides Preview for non-previewable languages', () => {
    render(
      <CodeScreen files={[{ language: 'python', code: 'print(1)' }]} />,
    );
    expect(
      screen.queryByRole('button', { name: 'Preview code' }),
    ).not.toBeInTheDocument();
  });
});
