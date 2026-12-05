import { autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { textChanges, type LinkTargets, type NoteHeading, type WritingMode } from '@mosaic/core';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { FORMATTING_ACTIONS, type FormattingAction } from './formatting';
import { livePreview } from './live-preview';
import {
  followLinks,
  noteLinks,
  wikiLinkCompletions,
  wikiLinkDecorations,
  wikiLinkSyntax,
  type NoteLinksConfig,
} from './wiki-links';

/** Marks a change that came from elsewhere (UC-19 AF-01): it is not the User's typing, so it is not reported back. */
const fromElsewhere = Annotation.define<boolean>();

/** Markdown's look in both modes, from the theme's colors. */
const markdownStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.6em', fontWeight: '700' },
  { tag: tags.heading2, fontSize: '1.4em', fontWeight: '700' },
  { tag: tags.heading3, fontSize: '1.2em', fontWeight: '700' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--mosaic-accent)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--mosaic-muted)' },
  { tag: tags.monospace, fontFamily: 'ui-monospace, monospace' },
  { tag: tags.quote, color: 'var(--mosaic-muted)' },
  { tag: tags.processingInstruction, color: 'var(--mosaic-muted)' },
]);

/** The vault as the editor's links see it (UC-21): what `[[` suggests, what links lead to, and following one. */
export interface NoteEditorLinks {
  /** The open note's path. */
  source: string;
  targets: LinkTargets;
  headings: (path: string) => Promise<NoteHeading[]>;
  follow: (link: { path: string; subpath: string | null }) => void;
}

export interface NoteEditorProps {
  /** The editor's accessible name. */
  label: string;
  /** The note's text, line breaks LF. */
  text: string;
  /** Counts changes of `text` from elsewhere (AF-01): when it moves, the editor takes `text` in, keeping its cursor. */
  external: number;
  mode: WritingMode;
  toolbar: boolean;
  onChange: (text: string) => void;
  onBlur: () => void;
  /** The one action that switches to read mode (FR-NO-05): Ctrl+E, or Cmd+E on a Mac. */
  onToggleReading: () => void;
  /** Links between notes (UC-21); without them, `[[…]]` is plain text. */
  links?: NoteEditorLinks;
  /** A line to put the cursor at and show (a followed link's heading, UC-21 step 3); each new `seq` jumps again. */
  jump?: { line: number; seq: number } | null;
}

/** The links' settings for the editor's state: the callbacks read through `callbacks`, so they are always the latest. */
function linkSettings(
  links: NoteEditorLinks | undefined,
  mode: WritingMode,
  callbacks: { current: { links?: NoteEditorLinks } },
) {
  if (links === undefined) {
    return [];
  }
  const config: NoteLinksConfig = {
    source: links.source,
    targets: links.targets,
    headings: (path) => callbacks.current.links?.headings(path) ?? Promise.resolve([]),
    follow: (link) => {
      callbacks.current.links?.follow(link);
    },
    livePreview: mode === 'live-preview',
  };
  return noteLinks.of(config);
}

/** The formatting toolbar (FR-NO-06): one tab stop, its buttons reached with the arrow keys, Home and End. */
function FormattingToolbar({ onRun, controls }: { onRun: (action: FormattingAction) => void; controls: string }) {
  const [current, setCurrent] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = FORMATTING_ACTIONS.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? (current + 1) % (last + 1)
        : event.key === 'ArrowLeft'
          ? (current + last) % (last + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    setCurrent(next);
    buttons.current[next]?.focus();
  };

  return (
    <div role="toolbar" aria-label="Formatting" aria-controls={controls} className="note-toolbar" onKeyDown={move}>
      {FORMATTING_ACTIONS.map((action, index) => (
        <button
          key={action.id}
          ref={(button) => {
            buttons.current[index] = button;
          }}
          type="button"
          tabIndex={index === current ? 0 : -1}
          title={
            action.shortcut === undefined ? action.label : `${action.label} (${action.shortcut.replace('Mod', 'Ctrl')})`
          }
          aria-keyshortcuts={action.shortcut
            ?.replace('Mod', 'Control')
            .replace(/-([a-z])$/u, (_, key: string) => `+${key.toUpperCase()}`)}
          onMouseDown={(event) => {
            // The editor keeps its selection and focus.
            event.preventDefault();
          }}
          onClick={() => {
            setCurrent(index);
            onRun(action);
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The note's editor (UC-19): CodeMirror with Markdown, in live preview (FR-NO-04) or edit mode (FR-NO-05), with the
 * formatting toolbar when it is on (FR-NO-06). It holds the text with LF breaks, as the note's document gives it; the
 * file's own breaks are kept when it is saved (FR-NO-08). Tab is left to move focus, so the keyboard never stays trapped.
 */
export function NoteEditor({
  label,
  text,
  external,
  mode,
  toolbar,
  onChange,
  onBlur,
  onToggleReading,
  links,
  jump = null,
}: NoteEditorProps) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const modes = useRef(new Compartment());
  const linking = useRef(new Compartment());
  const callbacks = useRef({ onChange, onBlur, onToggleReading, links });
  useEffect(() => {
    callbacks.current = { onChange, onBlur, onToggleReading, links };
  });
  const id = `note-editor-${label.replace(/\W+/gu, '-')}`;

  useEffect(() => {
    if (parent.current === null) {
      return;
    }
    const shortcuts = FORMATTING_ACTIONS.flatMap((action) =>
      action.shortcut === undefined ? [] : [{ key: action.shortcut, run: action.run, preventDefault: true }],
    );
    const created = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: text,
        extensions: [
          history(),
          keymap.of([
            {
              key: 'Mod-e',
              preventDefault: true,
              run: () => {
                callbacks.current.onToggleReading();
                return true;
              },
            },
            ...shortcuts,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
          markdown({ base: markdownLanguage, extensions: [wikiLinkSyntax] }),
          syntaxHighlighting(markdownStyle),
          linking.current.of(linkSettings(links, mode, callbacks)),
          wikiLinkDecorations,
          followLinks,
          autocompletion({ override: [wikiLinkCompletions], icons: false }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, id, spellcheck: 'true' }),
          modes.current.of(mode === 'live-preview' ? livePreview : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((each) => each.annotation(fromElsewhere) === true)) {
              callbacks.current.onChange(update.state.doc.toString());
            }
          }),
          EditorView.domEventHandlers({
            blur: () => {
              callbacks.current.onBlur();
            },
          }),
        ],
      }),
    });
    view.current = created;
    // The note opens for writing (UC-18 step 4): the cursor is in it.
    created.focus();
    return () => {
      created.destroy();
      view.current = null;
    };
    // The editor is made once per note: the text and the mode reach it through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const current = view.current;
    if (current === null) {
      return;
    }
    const changes = textChanges(current.state.doc.toString(), text);
    if (changes.length > 0) {
      // Applied as changes, so the cursor and the selection move with the text around them.
      current.dispatch({ changes, annotations: fromElsewhere.of(true) });
    }
    // Only a change from elsewhere is taken in: the User's own typing is already in the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [external]);

  useEffect(() => {
    view.current?.dispatch({
      effects: [
        modes.current.reconfigure(mode === 'live-preview' ? livePreview : []),
        linking.current.reconfigure(linkSettings(callbacks.current.links, mode, callbacks)),
      ],
    });
    // The callbacks are read through their ref: only what the links resolve against reconfigures them.
  }, [mode, links?.source, links?.targets]);

  useEffect(() => {
    const current = view.current;
    if (current === null || jump === null) {
      return;
    }
    const { doc } = current.state;
    const at = doc.line(Math.min(Math.max(jump.line, 1), doc.lines)).from;
    current.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start' }) });
    current.focus();
    // A jump is asked for by its sequence number: the same line asked again jumps again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.seq]);

  return (
    <div className="note-editor">
      {toolbar ? (
        <FormattingToolbar
          controls={id}
          onRun={(action) => {
            const current = view.current;
            if (current !== null) {
              action.run(current);
              current.focus();
            }
          }}
        />
      ) : null}
      <div ref={parent} className={`note-editor-text note-mode-${mode}`} />
    </div>
  );
}
