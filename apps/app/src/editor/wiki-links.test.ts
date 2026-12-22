import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { LinkTargets, type NoteHeading } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Compartment } from '@codemirror/state';

import { diagramTheme } from './diagram-preview';
import { livePreview } from './live-preview';
import {
  followLinkAt,
  followLinks,
  noteLinks,
  wikiLinkCompletions,
  wikiLinkDecorations,
  wikiLinkSyntax,
  type NoteLinksConfig,
} from './wiki-links';

// A drawing's preview is drawn by Excalidraw: a stand-in here, which says the theme it drew in.
const renderDrawingSvg = vi.hoisted(() =>
  vi.fn((_scene: unknown, theme: string) => Promise.resolve(`<svg data-theme="${theme}"></svg>`)),
);
vi.mock('../drawings/excalidraw-export', () => ({ renderDrawingSvg }));

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

const TARGETS = new LinkTargets(['Idea.md', 'Ideas/Plan.md', 'Archive/Plan.md', 'Projects/Idea list.md', 'photo.png']);

function config(overrides: Partial<NoteLinksConfig> = {}): NoteLinksConfig {
  return {
    source: 'Daily.md',
    targets: TARGETS,
    headings: vi.fn(() =>
      Promise.resolve<NoteHeading[]>([
        { level: 1, text: 'Idea', line: 1 },
        { level: 2, text: 'Next: steps', line: 3 },
      ]),
    ),
    follow: vi.fn(),
    livePreview: false,
    ...overrides,
  };
}

function state(doc: string, cursor = doc.length, links = config()): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: [wikiLinkSyntax] }), noteLinks.of(links)],
  });
}

function editor(doc: string, cursor: number, links = config(), extra: unknown[] = []): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [
        markdown({ base: markdownLanguage, extensions: [wikiLinkSyntax] }),
        noteLinks.of(links),
        wikiLinkDecorations,
        followLinks,
        ...(extra as []),
      ],
    }),
  });
  views.push(view);
  // The parser works in time slices: on a busy host the first render may come before it reached the end, and the
  // live preview then shows Markdown as typed until it does. Parse it all now, so what a test reads is settled.
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

function nodes(doc: string): string[] {
  const names: string[] = [];
  syntaxTree(state(doc)).iterate({
    enter: (node) => {
      if (node.name !== 'Document' && node.name !== 'Paragraph') {
        names.push(`${node.name} ${doc.slice(node.from, node.to)}`);
      }
    },
  });
  return names;
}

async function complete(doc: string, links = config()): Promise<CompletionResult | null> {
  return wikiLinkCompletions(new CompletionContext(state(doc, doc.length, links), doc.length, false));
}

function labels(result: CompletionResult | null): string[] {
  return (result?.options ?? []).map((option) => option.label);
}

/** Applies a completion as the editor does, and answers the text and where the cursor is. */
function pick(view: EditorView, result: CompletionResult | null, label: string): { text: string; cursor: number } {
  const option = result?.options.find((each: Completion) => each.label === label);
  if (option === undefined || result === null || typeof option.apply !== 'function') {
    throw new Error(`no option ${label}`);
  }
  option.apply(view, option, result.from, result.to ?? view.state.selection.main.head);
  return { text: view.state.doc.toString(), cursor: view.state.selection.main.head };
}

describe('wikiLinkSyntax (FR-NO-11)', () => {
  it('given wikilinks and embeds, when parsed, then each is one link with its marks, not a Markdown link', () => {
    // Assert
    expect(nodes('a [[Idea|the idea]] b')).toEqual([
      'WikiLink [[Idea|the idea]]',
      'WikiLinkMark [[',
      'WikiLinkMark ]]',
    ]);
    expect(nodes('![[photo.png]]')).toEqual(['WikiLink ![[photo.png]]', 'WikiLinkMark ![[', 'WikiLinkMark ]]']);
  });

  it('given brackets that make no wikilink, when parsed, then none is made', () => {
    // Assert
    expect(nodes('\\[[Idea]]').some((node) => node.startsWith('WikiLink'))).toBe(false);
    expect(nodes('`[[Idea]]`').some((node) => node.startsWith('WikiLink'))).toBe(false);
    expect(nodes('[[a [b] c]]').some((node) => node.startsWith('WikiLink'))).toBe(false);
    expect(nodes('[[open\nclosed]]').some((node) => node.startsWith('WikiLink'))).toBe(false);
    expect(nodes('[[]]').some((node) => node.startsWith('WikiLink'))).toBe(false);
  });
});

describe('wikiLinkCompletions (UC-21 step 1)', () => {
  it('given [[ and part of a name, when completed, then notes whose name starts with it come first, then those holding it', async () => {
    // Act
    const result = await complete('See [[ide');

    // Assert
    expect(labels(result)).toEqual(['Idea', 'Idea list']);
    expect(result?.options.map((option) => option.detail)).toEqual([undefined, 'Projects']);
    expect(result?.from).toBe(6);
  });

  it('given [[ alone, when completed, then every note is offered, files that are not notes left out', async () => {
    // Act
    const result = await complete('[[');

    // Assert
    expect(labels(result)).toEqual(['Idea', 'Plan', 'Plan', 'Idea list']);
  });

  it('given ![[, when completed, then files that are not notes are offered too', async () => {
    // Act
    const result = await complete('![[pho');

    // Assert
    expect(labels(result)).toEqual(['photo.png']);
  });

  it('given a note picked, when applied, then the shortest link text that leads to it is written and closed', async () => {
    // Arrange
    const view = editor('See [[pla', 9);
    const result = await complete('See [[pla');

    // Act: two notes are named Plan; the name leads to the one with the shorter path.
    const picked = option(result, 1);
    picked.apply(view, picked.option, result?.from ?? 0, 9);

    // Assert
    expect(result?.options.map((each) => each.detail)).toEqual(['Archive', 'Ideas']);
    expect({ text: view.state.doc.toString(), cursor: view.state.selection.main.head }).toEqual({
      text: 'See [[Plan]]',
      cursor: 12,
    });
  });

  it('given a note whose name leads elsewhere, when picked, then its path is written', async () => {
    // Arrange
    const view = editor('[[pla', 5);
    const result = await complete('[[pla');

    // Act
    const picked = option(result, 0);
    picked.apply(view, picked.option, result?.from ?? 0, 5);

    // Assert
    expect(view.state.doc.toString()).toBe('[[Archive/Plan]]');
  });

  it('given ]] already after the cursor, when a note is picked, then it is not written twice', async () => {
    // Arrange
    const view = editor('[[Ide]]', 5);
    const result = await wikiLinkCompletions(new CompletionContext(view.state, 5, false));

    // Act
    const picked = pick(view, result, 'Idea');

    // Assert
    expect(picked).toEqual({ text: '[[Idea]]', cursor: 8 });
  });

  it('given # after a note, when completed, then the headings of that note are offered and written as a link holds them', async () => {
    // Arrange
    const links = config();
    const view = editor('[[Idea#nex', 10, links);
    const result = await complete('[[Idea#nex', links);

    // Act
    const picked = pick(view, result, 'Next: steps');

    // Assert
    expect(links.headings).toHaveBeenCalledWith('Idea.md');
    expect(labels(result)).toEqual(['Next: steps']);
    expect(picked.text).toBe('[[Idea#Next steps]]');
  });

  it('given [[# in a note, when completed, then the note’s own headings are offered', async () => {
    // Arrange
    const links = config();

    // Act
    const result = await complete('# Top\n## Below\n[[#', links);

    // Assert
    expect(labels(result)).toEqual(['Top', 'Below']);
    expect(links.headings).not.toHaveBeenCalled();
  });

  it('given # after a note that does not exist, when completed, then nothing is offered', async () => {
    // Act
    const result = await complete('[[Nowhere#');

    // Assert
    expect(result).toBeNull();
  });

  it('given | for an alias, inline code, or no [[, when completed, then nothing is offered', async () => {
    // Assert
    expect(await complete('[[Idea|the')).toBeNull();
    expect(await complete('```\n[[Ide')).toBeNull();
    expect(await complete('plain text')).toBeNull();
  });

  it('given no link settings, when completed, then nothing is offered', async () => {
    // Arrange
    const plain = EditorState.create({ doc: '[[Ide', extensions: [markdown({ base: markdownLanguage })] });

    // Act
    const result = await wikiLinkCompletions(new CompletionContext(plain, 5, false));

    // Assert
    expect(result).toBeNull();
  });
});

function option(result: CompletionResult | null, index: number) {
  const picked = result?.options[index];
  if (picked === undefined || typeof picked.apply !== 'function') {
    throw new Error('no option');
  }
  const apply = picked.apply;
  return { option: picked, apply };
}

describe('wikiLinkDecorations (UC-21 AF-01)', () => {
  it('given links to notes that exist and do not, when shown, then the missing ones are marked as such', () => {
    // Act
    const view = editor('[[Idea]] and [[Later|soon]] and [x](Idea.md) and [y](Gone.md)', 0);

    // Assert
    const found = [...view.contentDOM.querySelectorAll('.cm-wikilink')].map((element) => ({
      text: element.textContent,
      missing: element.classList.contains('cm-wikilink-missing'),
      title: element.getAttribute('title'),
    }));
    expect(found).toEqual([
      { text: 'Idea', missing: false, title: 'Idea.md: Ctrl+click or Alt+Enter to open it' },
      { text: 'Later|soon', missing: true, title: 'No note “Later” yet: Ctrl+click or Alt+Enter to create it' },
      { text: 'x', missing: false, title: 'Idea.md: Ctrl+click or Alt+Enter to open it' },
      { text: 'y', missing: true, title: 'No note “Gone.md” yet: Ctrl+click or Alt+Enter to create it' },
    ]);
  });

  it('given live preview, when a wikilink is off the line being edited, then its brackets and target hide behind its alias', () => {
    // Act
    const view = editor('[[Idea]] and [[Idea#Plan|the plan]]\nnext', 40, config({ livePreview: true }), [livePreview]);

    // Assert
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('Idea and the plan');
  });

  it('given live preview, when the cursor is on the link’s line, then the link shows as typed', () => {
    // Act
    const view = editor('[[Idea|the idea]]\nnext', 3, config({ livePreview: true }), [livePreview]);

    // Assert
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('[[Idea|the idea]]');
  });
});

describe('following links (UC-21 step 3)', () => {
  it('given the cursor in a link, when Alt+Enter is pressed, then the link is followed with its heading', () => {
    // Arrange
    const links = config();
    const view = editor('See [[Idea#Plan|the plan]] now', 8, links);

    // Act
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));

    // Assert
    expect(links.follow).toHaveBeenCalledWith({ path: 'Idea', subpath: '#Plan' });
  });

  it('given the cursor off any link, when Alt+Enter is pressed, then nothing is followed', () => {
    // Arrange
    const links = config();
    const view = editor('No [[Idea]] here', 1, links);

    // Act
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));

    // Assert
    expect(links.follow).not.toHaveBeenCalled();
  });

  it.each([
    ['edit mode, Ctrl held', false, true, 30, true],
    ['edit mode, plain click', false, false, 30, false],
    ['live preview, plain click off the line being edited', true, false, 30, true],
    ['live preview, plain click on the line being edited', true, false, 2, false],
    ['live preview, Ctrl held on the line being edited', true, true, 2, true],
  ])('given %s, when a link is clicked, then it is followed: %s', (_case, live, mod, cursor, followed) => {
    // Arrange
    const links = config({ livePreview: live });
    const view = editor('[x](Archive/Plan.md) [[Idea]]\n\nnext line', cursor, links);

    // Act
    const handled = followLinkAt(view, 23, mod);

    // Assert
    expect(handled).toBe(followed);
    expect(links.follow).toHaveBeenCalledTimes(followed ? 1 : 0);
  });

  it('given a click on a Markdown link to a note, when followed, then its path is decoded', () => {
    // Arrange
    const links = config();
    const view = editor('[x](Idea%20list.md#Top)', 0, links);

    // Act
    followLinkAt(view, 1, true);

    // Assert
    expect(links.follow).toHaveBeenCalledWith({ path: 'Idea list.md', subpath: '#Top' });
  });

  it('given a mouse press on a link with Ctrl held, when the editor gets it, then the link is followed and the cursor stays', () => {
    // Arrange
    const links = config();
    const view = editor('[[Idea]]\nnext', 12, links);
    vi.spyOn(view, 'posAtCoords').mockReturnValue(3);

    // Act
    view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true }));

    // Assert
    expect(links.follow).toHaveBeenCalledWith({ path: 'Idea', subpath: null });
    expect(view.state.selection.main.head).toBe(12);
  });

  it('given a mouse press off any link, when the editor gets it, then nothing is followed', () => {
    // Arrange
    const links = config();
    const view = editor('[[Idea]]\nnext', 12, links);
    vi.spyOn(view, 'posAtCoords').mockReturnValue(null);

    // Act
    view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true }));

    // Assert
    expect(links.follow).not.toHaveBeenCalled();
  });
});

describe('embeds in live preview (UC-23 step 3)', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const FILES = new LinkTargets(['Daily.md', 'attachments/photo.png', 'attachments/data.zip']);

  function withFiles(read = vi.fn(() => Promise.resolve(PNG))) {
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: vi.fn() });
    return config({ livePreview: true, targets: FILES, files: { read } });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('given an embed of an image off the line being edited, when shown, then the image takes its place, from the vault', async () => {
    // Arrange
    const read = vi.fn(() => Promise.resolve(PNG));
    const links = withFiles(read);

    // Act
    const view = editor('Look ![[photo.png]] here\nnext', 28, links, [livePreview]);

    // Assert
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('img.note-embed-image')?.getAttribute('src')).toBe('blob:mosaic/1');
    });
    expect(read).toHaveBeenCalledWith('attachments/photo.png');
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('Look  here');
  });

  it('given the cursor on the embed’s line, when shown, then the embed shows as typed and no image', () => {
    // Act
    const view = editor('![[photo.png]]\nnext', 2, withFiles(), [livePreview]);

    // Assert
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('![[photo.png]]');
    expect(view.contentDOM.querySelector('img.note-embed-image')).toBeNull();
  });

  it('given an image shown, when the cursor moves onto its line, then it gives way to the embed as typed', async () => {
    // Arrange
    const view = editor('![[photo.png]]\nnext', 18, withFiles(), [livePreview]);
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('img.note-embed-image')).not.toBeNull();
    });

    // Act
    view.dispatch({ selection: EditorSelection.cursor(3) });

    // Assert
    expect(view.contentDOM.querySelector('img.note-embed-image')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('![[photo.png]]');
  });

  it('given an embed of a file notes cannot show, when shown, then it stays a link by its name (AF-03)', () => {
    // Act
    const view = editor('![[data.zip]]\nnext', 18, withFiles(), [livePreview]);

    // Assert
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('data.zip');
    expect(view.contentDOM.querySelector('img.note-embed-image')).toBeNull();
  });

  it('given an image shown in place, when clicked without Ctrl, then it is not followed: the click goes to the text', () => {
    // Arrange
    const links = withFiles();
    const view = editor('![[photo.png]]\nnext', 18, links, [livePreview]);

    // Act
    const handled = followLinkAt(view, 3, false);

    // Assert
    expect(handled).toBe(false);
    expect(links.follow).not.toHaveBeenCalled();
  });

  it('given edit mode, when an embed is shown, then it stays as typed', () => {
    // Act
    const view = editor('![[photo.png]]\nnext', 18, { ...withFiles(), livePreview: false });

    // Assert
    expect(view.contentDOM.querySelector('img.note-embed-image')).toBeNull();
  });
});

describe('drawings in live preview (UC-26 step 3, FR-DG-06)', () => {
  const DRAWING = new TextEncoder().encode(JSON.stringify({ type: 'excalidraw', elements: [{ type: 'rectangle' }] }));
  const FILES = new LinkTargets(['Daily.md', 'Sketches/Plan.excalidraw']);

  function withDrawings() {
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: vi.fn() });
    return config({ livePreview: true, targets: FILES, files: { read: () => Promise.resolve(DRAWING.slice()) } });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    renderDrawingSvg.mockClear();
  });

  it('given an embed of a drawing off the line being edited, when shown, then its preview takes its place', async () => {
    // Act
    const view = editor('![[Plan.excalidraw]]\nnext', 25, withDrawings(), [livePreview]);

    // Assert
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('img.note-embed-drawing')?.getAttribute('src')).toBe('blob:mosaic/1');
    });
    expect(renderDrawingSvg).toHaveBeenCalledWith(
      expect.objectContaining({ elements: [{ type: 'rectangle' }] }),
      'light',
    );
  });

  it('given a drawing shown in place, when clicked without Ctrl, then it is followed: the drawing opens (FR-DG-05)', () => {
    // Arrange
    const links = withDrawings();
    const view = editor('![[Plan.excalidraw]]\nnext', 25, links, [livePreview]);

    // Act
    const handled = followLinkAt(view, 3, false);

    // Assert
    expect(handled).toBe(true);
    expect(links.follow).toHaveBeenCalledWith({ path: 'Plan.excalidraw', subpath: null });
  });

  it('given a drawing shown in place, when its preview is pressed with the mouse, then the drawing opens', async () => {
    // Arrange
    const links = withDrawings();
    const view = editor('![[Plan.excalidraw]]\nnext', 25, links, [livePreview]);
    const image = await vi.waitFor(() => {
      const shown = view.contentDOM.querySelector('img.note-embed-drawing');
      expect(shown).not.toBeNull();
      return shown as HTMLElement;
    });

    // A browser finds no position of the text under a picture: the preview's own place says where it is.
    vi.spyOn(view, 'posAtCoords').mockReturnValue(null);

    // Act
    const event = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
    image.dispatchEvent(event);

    // Assert
    expect(links.follow).toHaveBeenCalledWith({ path: 'Plan.excalidraw', subpath: null });
    expect(event.defaultPrevented).toBe(true);
  });

  it("given a drawing shown, when the theme switches, then it is drawn again in the new theme's colors", async () => {
    // Arrange
    const theming = new Compartment();
    const view = editor('![[Plan.excalidraw]]\nnext', 25, withDrawings(), [
      livePreview,
      theming.of(diagramTheme.of('light')),
    ]);
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('img.note-embed-drawing')).not.toBeNull();
    });

    // Act
    view.dispatch({ effects: theming.reconfigure(diagramTheme.of('dark')) });

    // Assert
    await vi.waitFor(() => {
      expect(renderDrawingSvg).toHaveBeenCalledWith(expect.anything(), 'dark');
    });
  });

  it('given the vault files read anew, when the editor is given them, then the drawing is shown again from its file', async () => {
    // Arrange
    const links = withDrawings();
    const linking = new Compartment();
    const read = vi.fn(() => Promise.resolve(DRAWING.slice()));
    const view = editor('![[Plan.excalidraw]]\nnext', 25, links, [livePreview, linking.of([])]);
    await vi.waitFor(() => {
      expect(view.contentDOM.querySelector('img.note-embed-drawing')).not.toBeNull();
    });

    // Act
    view.dispatch({ effects: linking.reconfigure(noteLinks.of({ ...links, files: { read } })) });

    // Assert
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledWith('Sketches/Plan.excalidraw');
    });
  });

  it('given an embed of a drawing not in the vault, when shown, then it stays a link marked as not in the vault (AF-03)', () => {
    // Act
    const view = editor('![[Gone.excalidraw]]\nnext', 25, withDrawings(), [livePreview]);

    // Assert
    expect(view.contentDOM.querySelector('img.note-embed-drawing')).toBeNull();
    const link = view.contentDOM.querySelector('.cm-wikilink-missing');
    expect(link?.getAttribute('title')).toBe('“Gone.excalidraw” is not in the vault');
  });
});

describe('following links to tasks (UC-37)', () => {
  const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const LINE = `- [Buy paint](mosaic://task/${ID})\n\nnext line`;

  it.each([
    ['edit mode, Ctrl held', false, true, LINE.length, true],
    ['edit mode, plain click', false, false, LINE.length, false],
    ['live preview, plain click off the line being edited', true, false, LINE.length, true],
    ['live preview, plain click on the line being edited', true, false, 2, false],
  ])('given %s, when a link to a task is clicked, then the task is opened: %s', (_case, live, mod, cursor, opened) => {
    // Arrange
    const openTask = vi.fn();
    const view = editor(LINE, cursor, config({ livePreview: live, openTask }));

    // Act
    const handled = followLinkAt(view, 5, mod);

    // Assert
    expect(handled).toBe(opened);
    expect(openTask.mock.calls).toEqual(opened ? [[ID]] : []);
  });

  it('given the cursor in a link to a task, when Alt+Enter is pressed, then the task is opened, not a note', () => {
    // Arrange
    const links = config({ openTask: vi.fn() });
    const view = editor(LINE, 6, links);

    // Act
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));

    // Assert
    expect(links.openTask).toHaveBeenCalledWith(ID);
    expect(links.follow).not.toHaveBeenCalled();
  });

  it('given other addresses, a link in code, or no way to open tasks, when clicked, then nothing opens', () => {
    // Arrange
    const openTask = vi.fn();
    const text = `[site](https://example.com) [odd](mosaic://settings) \`[code](mosaic://task/${ID})\``;
    const view = editor(text, 0, config({ openTask }));
    const without = editor(LINE, 0, config());

    // Act
    const handled = [3, 32, 60].map((pos) => followLinkAt(view, pos, true));
    const withoutHandled = followLinkAt(without, 5, true);

    // Assert
    expect([...handled, withoutHandled]).toEqual([false, false, false, false]);
    expect(openTask).not.toHaveBeenCalled();
  });

  it('given a link to a task, when shown, then it says how to open the task', () => {
    // Act
    const view = editor(LINE, LINE.length, config({ openTask: vi.fn() }));

    // Assert
    const mark = view.contentDOM.querySelector('.cm-task-link');
    expect([mark?.textContent, mark?.getAttribute('title')]).toEqual([
      'Buy paint',
      'A task: Ctrl+click or Alt+Enter to open it',
    ]);
  });
});
