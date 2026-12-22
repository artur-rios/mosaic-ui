import { describe, expect, it } from 'vitest';

import {
  checklistLineAt,
  checklistLines,
  findChecklistLine,
  linkedChecklistLine,
  taskIdOfLink,
  taskLinkOf,
  taskOfChecklistLine,
  withChecklistLineLinked,
  type ChecklistLine,
} from './checklist-lines';

const TASK = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

/** The line numbers (from 0) and texts of the unticked checklist lines of `text`. */
function found(text: string): [number, string][] {
  return checklistLines(text).map((line) => [line.line, line.text]);
}

function lineOf(text: string, index: number): ChecklistLine {
  const line = checklistLineAt(text, index);
  if (line === null) {
    throw new Error(`no checklist line at ${String(index)}`);
  }
  return line;
}

describe('checklistLines (UC-37 step 1)', () => {
  it('given each list marker, when the lines are read, then every unticked checklist line is found with its text', () => {
    // Arrange
    const text = ['- [ ] Dash', '* [ ] Star', '+ [ ] Plus', '1. [ ] Numbered', '12) [ ] Parenthesis'].join('\n');

    // Act
    const lines = found(text);

    // Assert
    expect(lines).toEqual([
      [0, 'Dash'],
      [1, 'Star'],
      [2, 'Plus'],
      [3, 'Numbered'],
      [4, 'Parenthesis'],
    ]);
  });

  it('given an indented line, when it is read, then its indentation, marker and the space after it are kept apart', () => {
    // Act
    const line = lineOf('- Groceries\n  10.  [ ]   Buy paint  ', 1);

    // Assert
    expect(line).toEqual({
      line: 1,
      indent: '  ',
      marker: '10.',
      gap: '  ',
      text: 'Buy paint',
      raw: '  10.  [ ]   Buy paint  ',
    });
  });

  it('given ticked lines, plain items and lines that only look alike, when read, then none of them is found', () => {
    // Arrange
    const text = [
      '- [x] Done',
      '- [X] Done too',
      '- Not a checklist line',
      '- [ ]',
      '- [ ]   ',
      '- [ ]no space',
      '-[ ] no space after the marker',
      '[ ] no marker',
      'Text - [ ] in the middle',
      '- [  ] two spaces',
    ].join('\n');

    // Act
    const lines = found(text);

    // Assert
    expect(lines).toEqual([]);
  });

  it('given lines in fenced code, a comment and front matter, when read, then only those outside are found', () => {
    // Arrange
    const text = [
      '---',
      'list:',
      '- [ ] in front matter',
      '---',
      '```',
      '- [ ] in a code block',
      '```',
      '~~~md',
      '- [ ] in a tilde block',
      '~~~',
      '%%',
      '- [ ] in a comment',
      '%%',
      '- [ ] Outside',
    ].join('\n');

    // Act
    const lines = found(text);

    // Assert
    expect(lines).toEqual([[13, 'Outside']]);
  });

  it('given a code block that is never closed, when read, then nothing after its fence is found', () => {
    // Act
    const lines = found('- [ ] Before\n```\n- [ ] After');

    // Assert
    expect(lines).toEqual([[0, 'Before']]);
  });

  it('given lines indented four columns, when read, then those in a list are found and indented code is not', () => {
    // Arrange
    const text = [
      '    - [ ] indented code at the start',
      'A paragraph.',
      '',
      '    - [ ] indented code after a paragraph',
      '\t- [ ] indented code with a tab',
      '',
      '- Groceries',
      '  more about groceries',
      '    - [ ] Nested deep',
      '',
      '\t- [ ] Nested with a tab',
    ].join('\n');

    // Act
    const lines = found(text);

    // Assert
    expect(lines).toEqual([
      [8, 'Nested deep'],
      [10, 'Nested with a tab'],
    ]);
  });

  it('given CRLF line breaks, when read, then the line break is no part of the text', () => {
    // Act
    const line = lineOf('- [ ] One\r\n- [ ] Two\r\n', 0);

    // Assert
    expect([line.text, line.raw]).toEqual(['One', '- [ ] One']);
  });

  it('given a line number out of the note, when its line is asked for, then there is none', () => {
    // Act
    const lines = [checklistLineAt('- [ ] One', -1), checklistLineAt('- [ ] One', 1), checklistLineAt('', 0)];

    // Assert
    expect(lines).toEqual([null, null, null]);
  });
});

describe('taskOfChecklistLine (UC-37 step 3, AF-01)', () => {
  it('given a short text, when the task is proposed, then the text is its title and it has no description', () => {
    // Act
    const proposed = taskOfChecklistLine('Buy paint');

    // Assert
    expect(proposed).toEqual({ title: 'Buy paint', description: null, split: false });
  });

  it('given exactly 200 characters, when the task is proposed, then they are all the title', () => {
    // Arrange
    const text = 'a'.repeat(200);

    // Act
    const proposed = taskOfChecklistLine(text);

    // Assert
    expect(proposed).toEqual({ title: text, description: null, split: false });
  });

  it('given a longer text, when the task is proposed, then the first 200 characters are the title and the rest the description', () => {
    // Arrange
    const text = `${'a'.repeat(199)}b and then the rest`;

    // Act
    const proposed = taskOfChecklistLine(text);

    // Assert
    expect(proposed).toEqual({ title: `${'a'.repeat(199)}b`, description: 'and then the rest', split: true });
  });

  it('given characters outside the basic plane, when the text is split, then each counts as one and none is cut', () => {
    // Arrange
    const text = '🎨'.repeat(201);

    // Act
    const proposed = taskOfChecklistLine(text);

    // Assert
    expect([Array.from(proposed.title).length, proposed.description]).toEqual([200, '🎨']);
  });
});

describe('linkedChecklistLine (UC-37 step 4)', () => {
  it('given a checklist line, when it is linked, then it is a list item linking to the task, its checkbox dropped', () => {
    // Act
    const linked = linkedChecklistLine(lineOf('- [ ] Buy paint', 0), TASK);

    // Assert
    expect(linked).toBe(`- [Buy paint](mosaic://task/${TASK})`);
  });

  it('given an indented numbered line, when it is linked, then its indentation, marker and spacing are kept', () => {
    // Act
    const linked = linkedChecklistLine(lineOf('- Groceries\n\t 3)  [ ] Buy paint ', 1), TASK);

    // Assert
    expect(linked).toBe(`\t 3)  [Buy paint](mosaic://task/${TASK})`);
  });

  it('given brackets in the text, when linked, then they are escaped, escapes and code spans staying as they are', () => {
    // Act
    const linked = linkedChecklistLine(lineOf('* [ ] Read [[Plan]] and \\*this\\* `a[0]` [x](y) ]', 0), TASK);

    // Assert
    expect(linked).toBe(`* [Read \\[\\[Plan\\]\\] and \\*this\\* \`a[0]\` \\[x\\](y) \\]](mosaic://task/${TASK})`);
  });

  it('given a text ending with a backslash or an open code span, when linked, then the link still closes', () => {
    // Act
    const linked = [
      linkedChecklistLine(lineOf('- [ ] Ends with \\', 0), TASK),
      linkedChecklistLine(lineOf('- [ ] An `open [span', 0), TASK),
    ];

    // Assert
    expect(linked).toEqual([
      `- [Ends with \\\\](mosaic://task/${TASK})`,
      `- [An \`open \\[span](mosaic://task/${TASK})`,
    ]);
  });
});

describe('findChecklistLine and withChecklistLineLinked (UC-37 step 4)', () => {
  const NOTE = '# Plans\n- [ ] Buy paint\n- [ ] Call the plumber\n';

  it('given the note as it was, when the line is linked, then only that line changes', () => {
    // Arrange
    const original = lineOf(NOTE, 1);

    // Act
    const next = withChecklistLineLinked(NOTE, original, TASK);

    // Assert
    expect(next).toBe(`# Plans\n- [Buy paint](mosaic://task/${TASK})\n- [ ] Call the plumber\n`);
  });

  it('given lines added above it meanwhile, when the line is linked, then the same line is found by its text', () => {
    // Arrange
    const original = lineOf(NOTE, 1);
    const changed = `Added on another device\n\n${NOTE.replace('- [ ] Buy paint', '  * [ ] Buy paint')}`;

    // Act
    const next = withChecklistLineLinked(changed, original, TASK);

    // Assert
    expect(next).toBe(
      `Added on another device\n\n# Plans\n  * [Buy paint](mosaic://task/${TASK})\n- [ ] Call the plumber\n`,
    );
  });

  it('given the line gone, ticked or changed meanwhile, when it is looked for, then it is not found', () => {
    // Arrange
    const original = lineOf(NOTE, 1);

    // Act
    const found = [
      findChecklistLine('# Plans\n- [ ] Call the plumber\n', original),
      findChecklistLine(NOTE.replace('[ ] Buy', '[x] Buy'), original),
      findChecklistLine(NOTE.replace('Buy paint', 'Buy white paint'), original),
      findChecklistLine(`\`\`\`\n${NOTE}`, original),
    ];

    // Assert
    expect(found).toEqual([null, null, null, null]);
  });

  it('given the same text on two lines and neither where it was, when it is looked for, then it is too ambiguous to find', () => {
    // Arrange
    const original = lineOf(NOTE, 1);
    const changed = `New first line\n${NOTE}- [ ] Buy paint\n`;

    // Act
    const next = withChecklistLineLinked(changed, original, TASK);

    // Assert
    expect(next).toBeNull();
  });

  it('given the same text on two lines and one still where it was, when it is linked, then that one is', () => {
    // Arrange
    const original = lineOf(NOTE, 1);
    const changed = `${NOTE}- [ ] Buy paint\n`;

    // Act
    const next = withChecklistLineLinked(changed, original, TASK);

    // Assert
    expect(next).toBe(`# Plans\n- [Buy paint](mosaic://task/${TASK})\n- [ ] Call the plumber\n- [ ] Buy paint\n`);
  });
});

describe('taskLinkOf and taskIdOfLink (UC-37)', () => {
  it('given a task id, when its link is made and read back, then it names the task', () => {
    // Act
    const link = taskLinkOf(TASK);

    // Assert
    expect([link, taskIdOfLink(link), taskIdOfLink(` MOSAIC://task/${TASK.toUpperCase()} `)]).toEqual([
      `mosaic://task/${TASK}`,
      TASK,
      TASK,
    ]);
  });

  it('given other addresses, when read as task links, then none names a task', () => {
    // Act
    const ids = [
      'mosaic://reset-password?token=x',
      'mosaic://task/',
      'mosaic://task/not-an-id',
      `mosaic://task/${TASK}/more`,
      `mosaic://task/${TASK}?x=1`,
      `https://example.com/task/${TASK}`,
      `Notes/${TASK}.md`,
    ].map(taskIdOfLink);

    // Assert
    expect(ids).toEqual([null, null, null, null, null, null, null]);
  });
});
