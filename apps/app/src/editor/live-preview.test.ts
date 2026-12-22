import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { forceParsing } from '@codemirror/language';
import { afterEach, describe, expect, it } from 'vitest';

import { livePreview } from './live-preview';

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

function editor(doc: string, cursor: number): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [markdown({ base: markdownLanguage }), livePreview],
    }),
  });
  views.push(view);
  // The parser works in time slices: on a busy host the first render may come before it reached the end, and the
  // live preview then shows Markdown as typed until it does. Parse it all now, so what a test reads is settled.
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

function lines(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
}

const NOTE = [
  '# Title',
  'Some **bold**, *italic*, ~~old~~ and `code`.',
  '> quoted',
  'A [link](https://example.com "home") and <https://x.org>.',
  'last line',
].join('\n');

describe('livePreview (FR-NO-04)', () => {
  it('given the cursor on another line, when shown, then the Markdown marks are hidden and the formatting shows', () => {
    // Act
    const view = editor(NOTE, NOTE.length);

    // Assert
    expect(lines(view)).toEqual([
      'Title',
      'Some bold, italic, old and code.',
      'quoted',
      'A link and https://x.org.',
      'last line',
    ]);
    const content = view.contentDOM;
    expect(content.querySelector('.cm-md-h1')?.textContent).toBe('Title');
    expect(content.querySelector('.cm-md-strong')?.textContent).toBe('bold');
    expect(content.querySelector('.cm-md-em')?.textContent).toBe('italic');
    expect(content.querySelector('.cm-md-strike')?.textContent).toBe('old');
    expect(content.querySelector('.cm-md-code')?.textContent).toBe('code');
    expect(content.querySelector('.cm-md-link')?.textContent).toBe('link');
    expect(content.querySelector('.cm-md-quote')?.textContent).toBe('quoted');
  });

  it('given the cursor on a line, when shown, then that line shows its Markdown as typed', () => {
    // Act
    const view = editor(NOTE, NOTE.indexOf('bold'));

    // Assert
    expect(lines(view)[1]).toBe('Some **bold**, *italic*, ~~old~~ and `code`.');
    expect(lines(view)[0]).toBe('Title');
  });

  it('given the cursor moving to another line, when it moves, then the marks follow it', () => {
    // Arrange
    const view = editor(NOTE, 0);

    // Act
    view.dispatch({ selection: EditorSelection.cursor(NOTE.indexOf('quoted')) });

    // Assert
    expect(lines(view)[0]).toBe('Title');
    expect(lines(view)[2]).toBe('> quoted');
  });

  it('given text typed, when the document changes, then the new formatting shows outside the cursor line', () => {
    // Arrange
    const view = editor('plain\nend', 9);

    // Act
    view.dispatch({ changes: { from: 0, to: 5, insert: '**plain**' } });

    // Assert
    expect(lines(view)[0]).toBe('plain');
    expect(view.contentDOM.querySelector('.cm-md-strong')?.textContent).toBe('plain');
  });
});

describe('livePreview across lines', () => {
  it('given a link whose title is on the next line, when shown, then nothing spanning the break is hidden', () => {
    // Act
    const view = editor('[a](https://x.org\n"title")\n\nend', 30);

    // Assert
    expect(lines(view)[0]).toBe('a](https://x.org');
  });
});
