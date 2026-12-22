import { describe, expect, it, vi } from 'vitest';

import { renderMermaid } from './mermaid';

// Pele failing on its own (a defect of it, not of the text): the note is never the worse for it.
vi.mock('pele', async (original) => ({
  ...(await original<typeof import('pele')>()),
  render: () => {
    throw new RangeError('Maximum call stack size exceeded');
  },
}));

describe('renderMermaid when Pele fails (UC-25 AF-01)', () => {
  it('given Pele throwing something of its own, when rendered, then answers that the diagram cannot be drawn', () => {
    // Act
    const result = renderMermaid('flowchart LR\n  A --> B', 'light');

    // Assert
    expect(result).toEqual({ error: 'The diagram cannot be drawn.' });
  });
});
