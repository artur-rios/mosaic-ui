import { autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { textChanges, type ChecklistLine, type LinkTargets, type NoteHeading, type WritingMode } from '@mosaic/core';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import type { Theme } from '../theme/theme';
import { checklistTaskButtons, checklistTasks, makeTaskKeymap } from './checklist-tasks';
import { diagramExport, diagramPreview, diagramTheme } from './diagram-preview';
import type { EmbedFiles } from './embeds';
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
  { tag: tags.link, color: 'var(--bf-accent)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--bf-muted)' },
  { tag: tags.monospace, fontFamily: 'var(--bf-font-mono)' },
  { tag: tags.quote, color: 'var(--bf-muted)' },
  { tag: tags.processingInstruction, color: 'var(--bf-muted)' },
]);

/**
 * CodeMirror scrolls the caret into view itself and does not read the page's `scroll-padding-bottom`, which keeps what
 * is scrolled to above the phone's bar (../theme/shell.css): it is told the same room.
 */
const aboveTheBar = EditorView.coveredMargins.of((view) => {
  const bar = Number.parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingBottom);
  return bar > 0 ? { elt: view.dom, bottom: window.innerHeight - bar } : null;
});

/** The vault as the editor's links see it (UC-21): what `[[` suggests, what links lead to, and following one. */
export interface NoteEditorLinks {
  /** The open note's path. */
  source: string;
  targets: LinkTargets;
  headings: (path: string) => Promise<NoteHeading[]>;
  follow: (link: { path: string; subpath: string | null }) => void;
  /** The vault's files, which live preview shows embedded images and PDFs from (UC-23). */
  files?: EmbedFiles;
  /** Opens the task a link names (UC-37: a checklist line turned into a task); without it, such a link opens nothing. */
  openTask?: (id: string) => void;
}

/** How files came to the note (UC-23 step 1): picked, dropped onto the text, or pasted. */
export type AttachVia = 'pick' | 'drop' | 'paste';

/** Something a clipboard or a drag carries: its files, and whether it has text. */
interface Carried {
  readonly files: ArrayLike<File> | null;
  readonly types: readonly string[];
}

function filesOf(carried: Carried | null): File[] {
  return carried?.files === null || carried === null ? [] : Array.from(carried.files);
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
  /**
   * Adds files to the note (UC-23): answers the embeds to insert at the cursor, none when nothing was added. Without
   * it, nothing can be attached here.
   */
  attach?: (files: readonly File[], via: AttachVia) => Promise<readonly string[]>;
  /** The theme, whose colors live preview draws Mermaid diagrams in (UC-25). */
  theme?: Theme;
  /** Exports a diagram, given its text (UC-27 step 1); without it, live preview's diagrams offer no export. */
  onExportDiagram?: (source: string) => void;
  /**
   * Makes a task of an unticked checklist line (UC-37 step 1): offered beside each in live preview, and by Ctrl+Shift+Enter
   * on the line at the cursor. Without it, no line offers one.
   */
  onMakeTask?: (line: ChecklistLine) => void;
}

/**
 * What live preview adds to the editor: the formatting (FR-NO-04), the diagrams (UC-25), and Make a task beside each
 * checklist line (UC-37).
 */
const LIVE_PREVIEW = [livePreview, diagramPreview, checklistTaskButtons];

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
    ...(links.files === undefined ? {} : { files: links.files }),
    ...(links.openTask === undefined
      ? {}
      : {
          openTask: (id: string) => {
            callbacks.current.links?.openTask?.(id);
          },
        }),
  };
  return noteLinks.of(config);
}

/** Making tasks of checklist lines (UC-37), read through `callbacks`, so it is always the latest; none without one. */
function taskSettings(offered: boolean, callbacks: { current: { onMakeTask?: (line: ChecklistLine) => void } }) {
  return checklistTasks.of(
    offered
      ? {
          make: (line) => {
            callbacks.current.onMakeTask?.(line);
          },
        }
      : null,
  );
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
          className="button-quiet button-small"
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
  attach,
  theme = 'light',
  onExportDiagram,
  onMakeTask,
}: NoteEditorProps) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const modes = useRef(new Compartment());
  const linking = useRef(new Compartment());
  const theming = useRef(new Compartment());
  const tasking = useRef(new Compartment());
  const callbacks = useRef({ onChange, onBlur, onToggleReading, links, attach, onExportDiagram, onMakeTask });
  useEffect(() => {
    callbacks.current = { onChange, onBlur, onToggleReading, links, attach, onExportDiagram, onMakeTask };
  });

  /** Adds `files` and inserts their embeds where the cursor is once they are in the vault (steps 2 and 3). */
  const attachFiles = async (target: EditorView, files: readonly File[], via: AttachVia) => {
    const adding = callbacks.current.attach;
    if (adding === undefined || files.length === 0) {
      return;
    }
    const embeds = await adding(files, via);
    if (embeds.length === 0 || view.current !== target) {
      return;
    }
    const { from, to } = target.state.selection.main;
    const insert = embeds.join('\n');
    target.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      userEvent: 'input.paste',
      scrollIntoView: true,
    });
  };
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
          ]),
          makeTaskKeymap,
          keymap.of([...historyKeymap, ...defaultKeymap]),
          markdown({ base: markdownLanguage, extensions: [wikiLinkSyntax] }),
          syntaxHighlighting(markdownStyle),
          linking.current.of(linkSettings(links, mode, callbacks)),
          wikiLinkDecorations,
          followLinks,
          autocompletion({ override: [wikiLinkCompletions], icons: false }),
          EditorView.lineWrapping,
          aboveTheBar,
          EditorView.contentAttributes.of({ 'aria-label': label, id, spellcheck: 'true' }),
          modes.current.of(mode === 'live-preview' ? LIVE_PREVIEW : []),
          theming.current.of(diagramTheme.of(theme)),
          tasking.current.of(taskSettings(onMakeTask !== undefined, callbacks)),
          diagramExport.of(
            onExportDiagram === undefined
              ? null
              : (source) => {
                  callbacks.current.onExportDiagram?.(source);
                },
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((each) => each.annotation(fromElsewhere) === true)) {
              callbacks.current.onChange(update.state.doc.toString());
            }
          }),
          EditorView.domEventHandlers({
            blur: () => {
              callbacks.current.onBlur();
            },
            // A file pasted (an image copied, above all) is attached; anything pasted with text is text.
            paste: (event, target) => {
              const files = filesOf(event.clipboardData);
              if (
                callbacks.current.attach === undefined ||
                files.length === 0 ||
                event.clipboardData?.types.includes('text/plain')
              ) {
                return false;
              }
              event.preventDefault();
              void attachFiles(target, files, 'paste');
              return true;
            },
            // Files dropped onto the text are attached where they fell.
            drop: (event, target) => {
              const files = filesOf(event.dataTransfer);
              if (callbacks.current.attach === undefined || files.length === 0) {
                return false;
              }
              event.preventDefault();
              const at = target.posAtCoords({ x: event.clientX, y: event.clientY });
              if (at !== null) {
                target.dispatch({ selection: { anchor: at } });
              }
              void attachFiles(target, files, 'drop');
              return true;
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
        modes.current.reconfigure(mode === 'live-preview' ? LIVE_PREVIEW : []),
        linking.current.reconfigure(linkSettings(callbacks.current.links, mode, callbacks)),
      ],
    });
    // The callbacks are read through their ref: only what the links resolve against, and the files embeds show (given
    // anew when one changed), reconfigure them.
  }, [mode, links?.source, links?.targets, links?.files]);

  const offersTasks = onMakeTask !== undefined;
  useEffect(() => {
    view.current?.dispatch({ effects: tasking.current.reconfigure(taskSettings(offersTasks, callbacks)) });
  }, [offersTasks]);

  useEffect(() => {
    // A theme switch draws the diagrams again in its colors (UC-25 AF-02).
    view.current?.dispatch({ effects: theming.current.reconfigure(diagramTheme.of(theme)) });
  }, [theme]);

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
      {attach === undefined ? null : (
        <div className="note-attach">
          <label>
            Attach a file
            <input
              type="file"
              multiple
              className="visually-hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                // The same file can be picked again.
                event.target.value = '';
                if (view.current !== null) {
                  void attachFiles(view.current, files, 'pick');
                }
              }}
            />
          </label>
        </div>
      )}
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
