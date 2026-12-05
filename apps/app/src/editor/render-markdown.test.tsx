import { render } from '@testing-library/react';
import { LinkTargets } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { renderMarkdown } from './render-markdown';

function rendered(text: string): HTMLElement {
  return render(<div data-testid="read">{renderMarkdown(text)}</div>).getByTestId('read');
}

describe('renderMarkdown (read mode, FR-NO-05)', () => {
  it('given Markdown with GitHub extensions, when rendered, then headings, emphasis, lists, tasks and tables show', () => {
    // Act
    const view = rendered(
      '# Title\n\nSome **bold**, *italic* and ~~gone~~ `code`.\n\n- [x] done\n- [ ] to do\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
    );

    // Assert
    expect(view.querySelector('h1')?.textContent).toBe('Title');
    expect(view.querySelector('strong')?.textContent).toBe('bold');
    expect(view.querySelector('em')?.textContent).toBe('italic');
    expect(view.querySelector('del')?.textContent).toBe('gone');
    expect(view.querySelector('code')?.textContent).toBe('code');
    expect(view.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(view.querySelector('td')?.textContent).toBe('1');
  });

  it('given HTML in the note, when rendered, then none of it reaches the page (NFR-19)', () => {
    // Act
    const view = rendered(
      'Before\n\n<script>window.hacked = true</script>\n\n<img src="x" onerror="window.hacked = true">\n\n<iframe src="https://example.com"></iframe>\n\nAfter <b onclick="x()">bold</b>\n',
    );

    // Assert
    expect(view.querySelector('script, img, iframe, b, [onerror], [onclick]')).toBeNull();
    expect(view.textContent).not.toContain('hacked');
    expect(view.textContent).toContain('Before');
    expect(view.textContent).toContain('After');
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'Other%20note.md',
  ])('given a link to %s, when rendered, then it has no address to follow', (address) => {
    // Act
    const view = rendered(`[click me](${address})`);

    // Assert
    const link = view.querySelector('a');
    expect(link?.textContent).toBe('click me');
    expect(link?.hasAttribute('href')).toBe(false);
  });

  it('given web, mail and in-note links, when rendered, then they keep their address, web ones opening apart', () => {
    // Act
    const view = rendered('[site](https://example.com/a) [mail](mailto:ada@example.com) [top](#title) <https://x.org>');

    // Assert
    const links = [...view.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/a',
      'mailto:ada@example.com',
      '#title',
      'https://x.org',
    ]);
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[2]?.hasAttribute('target')).toBe(false);
  });

  it('given images, remote or not, when rendered, then nothing is loaded and their description shows', () => {
    // Act
    const view = rendered('![a tracking pixel](https://tracker.example/p.png) ![diagram](diagram.png) ![](x.png)');

    // Assert
    expect(view.querySelector('img')).toBeNull();
    const placeholders = [...view.querySelectorAll('.note-image')].map((each) => each.textContent);
    expect(placeholders).toEqual(['Image: a tracking pixel', 'Image: diagram', 'Image']);
  });
});

describe('renderMarkdown links between notes (UC-21, FR-NO-11)', () => {
  const links = { source: 'Daily/Today.md', targets: new LinkTargets(['Idea.md', 'Daily/Plan.md', 'photo.png']) };

  function linked(text: string): HTMLElement {
    return render(<div data-testid="read">{renderMarkdown(text, links)}</div>).getByTestId('read');
  }

  function noteLinksIn(view: HTMLElement) {
    return [...view.querySelectorAll('a[data-note-link]')].map((link) => ({
      text: link.textContent,
      path: link.getAttribute('data-note-link'),
      subpath: link.getAttribute('data-note-subpath'),
      className: link.getAttribute('class'),
      label: link.getAttribute('aria-label'),
    }));
  }

  it('given wikilinks, when rendered, then each is a link to its note, by its alias or its target, with no address (NFR-19)', () => {
    // Act
    const view = linked('See [[Idea|the idea]], [[Idea#Next steps]] and [[#Top]].');

    // Assert
    expect(noteLinksIn(view)).toEqual([
      { text: 'the idea', path: 'Idea', subpath: null, className: 'note-link', label: null },
      { text: 'Idea > Next steps', path: 'Idea', subpath: '#Next steps', className: 'note-link', label: null },
      { text: 'Top', path: '', subpath: '#Top', className: 'note-link', label: null },
    ]);
    const first = view.querySelector('a[data-note-link]');
    expect(first?.hasAttribute('href')).toBe(false);
    expect(first?.getAttribute('role')).toBe('link');
    expect(first?.getAttribute('tabindex')).toBe('0');
    expect(view.textContent).toBe('See the idea, Idea > Next steps and Top.');
  });

  it('given links to notes and files that do not exist, when rendered, then they show as missing and say so (AF-01)', () => {
    // Act
    const view = linked('[[Later]] and ![[gone.png]]');

    // Assert
    expect(noteLinksIn(view)).toEqual([
      {
        text: 'Later',
        path: 'Later',
        subpath: null,
        className: 'note-link note-link-missing',
        label: 'Later (no note yet: follow it to create it)',
      },
      {
        text: 'gone.png',
        path: 'gone.png',
        subpath: null,
        className: 'note-link note-embed note-link-missing',
        label: 'gone.png (not in the vault)',
      },
    ]);
  });

  it('given embeds and links to a note beside this one, when rendered, then they lead to it', () => {
    // Act
    const view = linked('![[photo.png]] [[Plan]] [x](Plan.md) [y](../Idea.md) [web](https://example.com)');

    // Assert
    expect(noteLinksIn(view).map(({ text, path, className }) => ({ text, path, className }))).toEqual([
      { text: 'photo.png', path: 'photo.png', className: 'note-link note-embed' },
      { text: 'Plan', path: 'Plan', className: 'note-link' },
      { text: 'x', path: 'Plan.md', className: 'note-link' },
      { text: 'y', path: '../Idea.md', className: 'note-link' },
    ]);
    expect(view.querySelector('a[href="https://example.com"]')?.textContent).toBe('web');
  });

  it('given wikilinks in code, escaped, or in emphasis and tables, when rendered, then only real links become links', () => {
    // Act
    const view = linked(
      '`[[Idea]]` \\[[Idea]] &amp; **[[Idea]]**\n\n```\n[[Idea]]\n```\n\n| a |\n| - |\n| [[Idea\\|in a table]] |\n',
    );

    // Assert
    expect(noteLinksIn(view).map((link) => link.text)).toEqual(['Idea', 'in a table']);
    expect(view.querySelector('strong a[data-note-link]')?.textContent).toBe('Idea');
    expect(view.querySelector('code')?.textContent).toBe('[[Idea]]');
    expect(view.textContent).toContain('[[Idea]] & ');
  });

  it('given no vault to resolve against, when rendered, then wikilinks are links all the same', () => {
    // Act
    const view = rendered('[[Idea]]');

    // Assert
    expect(view.querySelector('a[data-note-link]')?.getAttribute('class')).toBe('note-link');
  });
});

describe('renderMarkdown tags (UC-22, FR-NO-13)', () => {
  it('given tags, when rendered, then each is a link to its search, with no address, and code or addresses are left alone', () => {
    // Act
    const view = rendered(
      '# Title #Work\n\nSome #idea/next, `#code`, [web](https://example.com/#x) and [see #inside](https://example.com).\n',
    );

    // Assert
    const tags = [...view.querySelectorAll('[data-note-tag]')];
    expect(tags.map((tag) => [tag.textContent, tag.getAttribute('data-note-tag'), tag.getAttribute('role')])).toEqual([
      ['#Work', 'Work', 'link'],
      ['#idea/next', 'idea/next', 'link'],
    ]);
    expect(tags.every((tag) => !tag.hasAttribute('href') && tag.getAttribute('tabindex') === '0')).toBe(true);
    expect(view.querySelector('h1')?.textContent).toBe('Title #Work');
    expect(view.textContent).toContain('see #inside');
  });

  it('given a tag beside a wikilink, when rendered, then both show, in order', () => {
    // Act
    const view = rendered('See [[Idea]] #todo and [[Plan]].\n');

    // Assert
    expect(view.querySelector('p')?.textContent).toBe('See Idea #todo and Plan.');
    expect([...view.querySelectorAll('a')].map((anchor) => anchor.textContent)).toEqual(['Idea', '#todo', 'Plan']);
  });
});
