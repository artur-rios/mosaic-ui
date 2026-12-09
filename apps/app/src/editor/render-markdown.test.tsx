import { render, screen } from '@testing-library/react';
import { LinkTargets } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ShownPdf } from './pdf-view';
import { DiagramExportContext, DiagramThemeContext, EmbedFilesContext, renderMarkdown } from './render-markdown';

const pdfShown = vi.hoisted(() => ({ calls: [] as Uint8Array[] }));

vi.mock('./pdf-view', () => ({
  renderPdf: (container: HTMLElement, bytes: Uint8Array): ShownPdf => {
    pdfShown.calls.push(bytes);
    container.textContent = 'a drawn PDF';
    return { ready: Promise.resolve(), destroy: () => undefined };
  },
}));

// A drawing's preview is drawn by Excalidraw: a stand-in here, which says the theme it drew in.
const renderDrawingSvg = vi.hoisted(() =>
  vi.fn((_scene: unknown, theme: string) => Promise.resolve(`<svg data-theme="${theme}"></svg>`)),
);
vi.mock('../drawings/excalidraw-export', () => ({ renderDrawingSvg }));

afterEach(() => {
  vi.unstubAllGlobals();
  pdfShown.calls = [];
  renderDrawingSvg.mockClear();
});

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
  const links = {
    source: 'Daily/Today.md',
    targets: new LinkTargets(['Idea.md', 'Daily/Plan.md', 'archive.zip', 'photo.png']),
  };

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
    const view = linked('![[archive.zip]] [[Plan]] [x](Plan.md) [y](../Idea.md) [web](https://example.com)');

    // Assert
    expect(noteLinksIn(view).map(({ text, path, className }) => ({ text, path, className }))).toEqual([
      { text: 'archive.zip', path: 'archive.zip', className: 'note-link note-embed' },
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

describe('renderMarkdown embeds of attachments (UC-23 step 3)', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const links = {
    source: 'Trip.md',
    targets: new LinkTargets(['Trip.md', 'attachments/photo.png', 'attachments/paper.pdf', 'attachments/data.zip']),
  };

  function embedded(text: string, read = vi.fn(() => Promise.resolve(PNG))) {
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: () => undefined });
    const view = render(
      <EmbedFilesContext.Provider value={{ read }}>
        <div data-testid="read">{renderMarkdown(text, links)}</div>
      </EmbedFilesContext.Provider>,
    ).getByTestId('read');
    return { view, read };
  }

  it('given an embed of an image of the vault, when rendered, then the image shows in place from its bytes, not as a link', async () => {
    // Act
    const { view, read } = embedded('Look: ![[photo.png]]');

    // Assert
    const image = await screen.findByRole('img', { name: 'photo.png' });
    expect(image.getAttribute('src')).toBe('blob:mosaic/1');
    expect(read).toHaveBeenCalledWith('attachments/photo.png');
    expect(view.querySelector('a[data-note-link]')).toBeNull();
  });

  it('given an embed of a PDF of the vault, when rendered, then it is drawn in place from its bytes', async () => {
    // Act
    const { view } = embedded('![[paper.pdf]]');

    // Assert
    await screen.findByRole('group', { name: 'paper.pdf' });
    expect(pdfShown.calls).toEqual([PNG]);
    expect(view.textContent).toBe('a drawn PDF');
  });

  it('given an embed of a file notes cannot show, when rendered, then it is a link to it, which opens it with the system (AF-03)', () => {
    // Act
    const { view, read } = embedded('![[data.zip]]');

    // Assert
    const link = view.querySelector('a[data-note-link]');
    expect(link?.textContent).toBe('data.zip');
    expect(link?.getAttribute('class')).toBe('note-link note-embed');
    expect(read).not.toHaveBeenCalled();
  });

  it('given an embed of an image and no vault files to read, when rendered, then its name shows and nothing loads', () => {
    // Act
    const view = render(<div data-testid="read">{renderMarkdown('![[photo.png]]', links)}</div>).getByTestId('read');

    // Assert
    expect(view.querySelector('img')).toBeNull();
    expect(view.textContent).toBe('photo.png');
  });
});

describe('renderMarkdown embeds of drawings (UC-26 step 3, FR-DG-06)', () => {
  const DRAWING = new TextEncoder().encode(JSON.stringify({ type: 'excalidraw', elements: [{ type: 'rectangle' }] }));
  const links = { source: 'Trip.md', targets: new LinkTargets(['Trip.md', 'Sketches/Plan.excalidraw']) };

  function embedded(text: string, theme: 'light' | 'dark' = 'light') {
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: () => undefined });
    const read = vi.fn(() => Promise.resolve(DRAWING.slice()));
    const view = render(
      <DiagramThemeContext value={theme}>
        <EmbedFilesContext.Provider value={{ read }}>
          <div data-testid="read">{renderMarkdown(text, links)}</div>
        </EmbedFilesContext.Provider>
      </DiagramThemeContext>,
    ).getByTestId('read');
    return { view, read };
  }

  it('given an embed of a drawing, when rendered, then its preview shows in the theme, as a link that opens the drawing', async () => {
    // Act
    const { view, read } = embedded('![[Plan.excalidraw]]', 'dark');

    // Assert
    const image = await screen.findByRole('img', { name: 'Drawing Plan.excalidraw: open it to draw' });
    expect(image.getAttribute('src')).toBe('blob:mosaic/1');
    expect(read).toHaveBeenCalledWith('Sketches/Plan.excalidraw');
    expect(renderDrawingSvg).toHaveBeenCalledWith(expect.anything(), 'dark');
    const link = view.querySelector('[data-note-link]');
    expect(link?.getAttribute('data-note-link')).toBe('Sketches/Plan.excalidraw');
    expect(link?.getAttribute('role')).toBe('link');
    expect(link?.getAttribute('tabindex')).toBe('0');
    expect(link?.getAttribute('aria-label')).toBe('Open the drawing Plan.excalidraw');
    expect(link?.contains(image)).toBe(true);
  });

  it('given an embed of a drawing not in the vault, when rendered, then it is a link marked as not in the vault (AF-03)', () => {
    // Act
    const { view, read } = embedded('![[Gone.excalidraw]]');

    // Assert
    const link = view.querySelector('a[data-note-link]');
    expect(link?.getAttribute('class')).toBe('note-link note-embed note-link-missing');
    expect(link?.getAttribute('aria-label')).toBe('Gone.excalidraw (not in the vault)');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('renderMarkdown diagrams (UC-25, FR-DG-01)', () => {
  const NOTE = '# Plan\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n\nAfter the diagram.\n';

  function diagramIn(text: string, theme: 'light' | 'dark' = 'light') {
    const tree = (shown: 'light' | 'dark') => (
      <DiagramThemeContext value={shown}>
        <div data-testid="read">{renderMarkdown(text)}</div>
      </DiagramThemeContext>
    );
    const result = render(tree(theme));
    return {
      view: result.getByTestId('read'),
      switchTo: (next: 'light' | 'dark') => {
        result.rerender(tree(next));
      },
    };
  }

  function svgOf(image: HTMLElement): string {
    return decodeURIComponent((image as HTMLImageElement).src);
  }

  it('given a Mermaid block, when rendered, then its diagram shows in its place, the rest of the note around it', async () => {
    // Act
    const { view } = diagramIn(NOTE);

    // Assert
    const image = await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(svgOf(image)).toContain('>Start</text>');
    expect(view.querySelector('pre, code')).toBeNull();
    expect(view.querySelector('h1')?.textContent).toBe('Plan');
    expect(view.querySelector('p')?.textContent).toBe('After the diagram.');
  });

  it('given Mermaid blocks in a quote and in a list, when rendered, then both show as diagrams', async () => {
    // Act
    diagramIn(
      '> ```mermaid\n> flowchart LR\n>   A[Quoted] --> B\n> ```\n\n- item\n\n  ```mermaid\n  flowchart LR\n    C[Listed] --> D\n  ```\n',
    );

    // Assert
    await vi.waitFor(() => {
      const images = screen.getAllByRole('img', { name: 'Mermaid diagram' }).map(svgOf);
      expect(images).toHaveLength(2);
      expect(images[0]).toContain('>Quoted</text>');
      expect(images[1]).toContain('>Listed</text>');
    });
  });

  it('given code in another language, when rendered, then it stays code', () => {
    // Act
    const { view } = diagramIn('```js\nflowchart LR\n```\n');

    // Assert
    expect(view.querySelector('code')?.textContent).toBe('flowchart LR\n');
    expect(view.querySelector('.note-diagram')).toBeNull();
  });

  it('given invalid diagram text, when rendered, then the error shows in its place and the rest of the note renders (AF-01)', async () => {
    // Act
    const { view } = diagramIn('```mermaid\nflowchart LR\n  A --> [[[\n```\n\nSome **bold** after.\n');

    // Assert
    const error = await screen.findByRole('status');
    expect(error.textContent).toContain('Parse error');
    expect(view.querySelector('p > strong')?.textContent).toBe('bold');
  });

  it('given the theme switched, when rendered again, then the diagram is drawn in the new theme’s colors (AF-02)', async () => {
    // Arrange
    const { switchTo } = diagramIn(NOTE, 'light');
    expect(svgOf(await screen.findByRole('img', { name: 'Mermaid diagram' }))).toContain('--pele-fg:#1f2a44;');

    // Act
    switchTo('dark');

    // Assert
    await vi.waitFor(() => {
      expect(svgOf(screen.getByRole('img', { name: 'Mermaid diagram' }))).toContain('--pele-fg:#f5f1e8;');
    });
  });

  it('given a hostile diagram, when rendered, then nothing in it runs (NFR-19)', async () => {
    // Act
    const { view } = diagramIn(
      '```mermaid\nflowchart LR\n  A["<script>window.__pwned = 1</script>"] --> B["<img src=x onerror=window.__pwned=1>"]\n  click A "javascript:window.__pwned = 1"\n```\n',
    );

    // Assert
    const image = await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(view.querySelectorAll('script, [onerror], [onclick], a, svg')).toHaveLength(0);
    expect(image.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true);
    expect((window as { __pwned?: unknown }).__pwned).toBeUndefined();
  });
});

describe('renderMarkdown: exporting diagrams (UC-27 step 1)', () => {
  it('given a way to export, when a diagram shows in read mode, then its action exports its text', async () => {
    // Arrange
    const onExport = vi.fn();
    render(
      <DiagramExportContext value={onExport}>
        {renderMarkdown('```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n')}
      </DiagramExportContext>,
    );

    // Act
    (await screen.findByRole('button', { name: 'Export the diagram' })).click();

    // Assert
    expect(onExport).toHaveBeenCalledWith('flowchart LR\n  A[Start] --> B[Done]');
  });

  it('given a way to export, when an invalid diagram shows in read mode, then no export is offered (AF-01)', async () => {
    // Act
    render(
      <DiagramExportContext value={vi.fn()}>
        {renderMarkdown('```mermaid\nflowchart LR\n  A --> [[[\n```\n')}
      </DiagramExportContext>,
    );

    // Assert
    await screen.findByRole('status');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('renderMarkdown checklist lines and links to tasks (UC-37)', () => {
  const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const LINKS = { source: 'Plans.md', targets: new LinkTargets(['Plans.md']) };

  function readWith(text: string, makeTasks: boolean): HTMLElement {
    return render(<div>{renderMarkdown(text, { ...LINKS, makeTasks })}</div>).container;
  }

  it('given a way to make tasks, when rendered, then each unticked checklist line offers one, naming its line', () => {
    // Act
    const view = readWith('# Plans\n\n- [ ] Buy paint\n- [x] Sand the walls\n  1. [ ] Call *the* plumber\n', true);

    // Assert
    const buttons = [...view.querySelectorAll('button')];
    expect(buttons.map((button) => [button.textContent, button.getAttribute('aria-label')])).toEqual([
      ['Make a task', 'Make a task of “Buy paint”'],
      ['Make a task', 'Make a task of “Call *the* plumber”'],
    ]);
    expect(buttons.map((button) => [button.type, button.dataset.checklistLine])).toEqual([
      ['button', '2'],
      ['button', '4'],
    ]);
  });

  it('given no way to make tasks, or a line in code, when rendered, then no line offers one', () => {
    // Act
    const without = readWith('- [ ] Buy paint\n', false);
    const inCode = readWith('```\n- [ ] Buy paint\n```\n', true);

    // Assert
    expect([without.querySelector('button'), inCode.querySelector('button')]).toEqual([null, null]);
  });

  it('given a link to a task, when rendered, then it is a link the app follows, with no address (NFR-19)', () => {
    // Act
    const view = rendered(`- [Buy paint](mosaic://task/${ID})\n- [odd](mosaic://settings)\n`);

    // Assert
    const link = screen.getByRole('link', { name: 'Buy paint' });
    expect([link.getAttribute('href'), link.dataset.taskLink, link.getAttribute('tabindex'), link.className]).toEqual([
      null,
      ID,
      '0',
      'note-task-link',
    ]);
    expect(view.querySelector('a:not([data-task-link])')?.getAttribute('href')).toBeNull();
  });
});
