import { describe, expect, it } from 'vitest';

import { mermaidBlocks } from './mermaid-blocks';

// The Mermaid diagrams of a note (UC-25, UC-27): its fenced code blocks whose language is `mermaid`, as the app draws
// them, found for the CLI's export (UC-70, FR-CL-02).

describe('mermaidBlocks', () => {
  it('given a note with Mermaid blocks among other code, when read, then each Mermaid block comes in order, numbered, with its first line and its text', () => {
    // Arrange
    const text = [
      '# Plan', // 1
      '',
      '```mermaid', // 3
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '```ts', // 8
      'const a = 1;',
      '```',
      '',
      '~~~~ Mermaid {title="x"}', // 12
      'sequenceDiagram',
      '  Ada->>Bob: Hi',
      '~~~~',
      '',
      '  ```mermaid', // 17
      '  pie',
      '    "A" : 1',
      '  ```',
    ].join('\r\n');

    // Act
    const blocks = mermaidBlocks(text);

    // Assert
    expect(blocks).toEqual([
      { number: 1, line: 3, text: 'flowchart LR\n  A --> B\n' },
      { number: 2, line: 12, text: 'sequenceDiagram\n  Ada->>Bob: Hi\n' },
      { number: 3, line: 17, text: 'pie\n  "A" : 1\n' },
    ]);
  });

  it('given a Mermaid block left open, when read, then it runs to the end of the note', () => {
    // Act
    const blocks = mermaidBlocks('```mermaid\nflowchart LR\n  A --> B');

    // Assert
    expect(blocks).toEqual([{ number: 1, line: 1, text: 'flowchart LR\n  A --> B\n' }]);
  });

  it('given Mermaid only inside another fence, or none, when read, then there is none', () => {
    // Act
    const blocks = mermaidBlocks('````md\n```mermaid\nflowchart LR\n```\n````\n\nText with `mermaid` in it.');

    // Assert
    expect(blocks).toEqual([]);
  });
});
