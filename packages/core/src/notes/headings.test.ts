import { describe, expect, it } from 'vitest';

import { findSubpath, headingLinkText, noteHeadings } from './headings';

const NOTE = [
  '---',
  '# not a heading: front matter',
  '---',
  '# Plan',
  'Intro.',
  '## Next steps ##',
  '```',
  '# not a heading: code',
  '```',
  '### Step: one [draft]',
  'A paragraph. ^b12',
  '#hashtag is no heading',
  '## Next steps',
].join('\n');

describe('noteHeadings (UC-21 step 1)', () => {
  it('given a note, when its headings are read, then each ATX heading outside front matter and code is answered', () => {
    // Act
    const headings = noteHeadings(NOTE);

    // Assert
    expect(headings).toEqual([
      { level: 1, text: 'Plan', line: 4 },
      { level: 2, text: 'Next steps', line: 6 },
      { level: 3, text: 'Step: one [draft]', line: 10 },
      { level: 2, text: 'Next steps', line: 13 },
    ]);
  });

  it('given CRLF breaks and an empty heading, when read, then the text has no break and the empty one is left out', () => {
    // Act
    const headings = noteHeadings('# One\r\n#\r\n## Two\r\n');

    // Assert
    expect(headings).toEqual([
      { level: 1, text: 'One', line: 1 },
      { level: 2, text: 'Two', line: 3 },
    ]);
  });
});

describe('headingLinkText', () => {
  it('given a heading with characters a link cannot hold, when linked, then they become spaces', () => {
    // Assert
    expect(headingLinkText('Step: one [draft]')).toBe('Step one draft');
    expect(headingLinkText('A | B # C ^ D')).toBe('A B C D');
  });
});

describe('findSubpath (UC-21 step 3, AF-02)', () => {
  it('given a heading as linked, when found, then its line is answered, compared without case or link marks', () => {
    // Assert
    expect(findSubpath(NOTE, '#Next steps')).toBe(6);
    expect(findSubpath(NOTE, '#step one draft')).toBe(10);
    expect(findSubpath(NOTE, '#Step: one [draft]')).toBe(10);
  });

  it('given nested headings, when linked as a path of headings, then the one under the first is found', () => {
    // Assert
    expect(findSubpath(NOTE, '#Plan#Step one draft')).toBe(10);
    expect(findSubpath(NOTE, '#Step one draft#Next steps')).toBeNull();
    expect(findSubpath(NOTE, '#Plan#Next steps')).toBe(6);
  });

  it('given a block, when linked, then the line holding its identifier is answered', () => {
    // Assert
    expect(findSubpath(NOTE, '#^b12')).toBe(11);
    expect(findSubpath(NOTE, '#^B12')).toBe(11);
  });

  it('given a heading or block the note does not hold, when looked for, then nothing is found (AF-02)', () => {
    // Assert
    expect(findSubpath(NOTE, '#Missing')).toBeNull();
    expect(findSubpath(NOTE, '#^zz')).toBeNull();
    expect(findSubpath(NOTE, '#not a heading: code')).toBeNull();
    expect(findSubpath(NOTE, '#')).toBeNull();
  });
});
