import { render } from '@testing-library/react';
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
