import type { Theme } from '../theme/theme';
import type { DiagramResult } from './mermaid';

// A Mermaid diagram in a note (UC-25), in live preview and read mode alike: the diagram, or why it cannot be drawn,
// in the element given. The diagram is an image of the SVG ./mermaid.ts draws, from a `data:` address of it: an
// image runs no script and loads nothing from outside, whatever the note's text made it say (NFR-19), so no sanitizer
// is needed. Its colors are the theme's, set in the SVG itself, so a theme switch draws it again (AF-02).
//
// Pele loads with the first diagram shown, not with the app. Drawing is synchronous; an edit redraws once the typing
// pauses, off the keystroke's path, and the diagram shown stays until the new one is ready, so nothing flickers. A
// diagram drawn, never an error, offers its export (UC-27) when the view is given a way to export it.

export type DiagramRenderer = (text: string, theme: Theme) => DiagramResult;

/** Where the renderer comes from: ./mermaid.ts, loaded the first time. */
export type DiagramRendererLoader = () => Promise<{ renderMermaid: DiagramRenderer }>;

/** How long typing in a diagram pauses before it is drawn again. */
export const DIAGRAM_EDIT_DELAY_MS = 250;

const loadMermaid: DiagramRendererLoader = () => import('./mermaid');

/** The renderers loaded, so a diagram mounted after the first shows at once. */
const loaded = new WeakMap<DiagramRendererLoader, DiagramRenderer>();

/** Whether a fenced code block's info string makes it a Mermaid diagram (its language, the first word). */
export function isMermaidInfo(info: string): boolean {
  return info.trim().split(/\s/u, 1)[0]?.toLowerCase() === 'mermaid';
}

export interface DiagramViewOptions {
  /** How long an edit of the text waits for the typing to pause (0: drawn as soon as possible). */
  delayMs?: number;
  /** Told each time something new shows, so the editor can measure it. */
  onShown?: () => void;
  load?: DiagramRendererLoader;
  /**
   * Exports the diagram (UC-27 step 1), given the text of the one shown: an action beside a diagram drawn offers it, and
   * none beside an error (AF-01). Without it, nothing is offered.
   */
  onExport?: (source: string) => void;
}

export interface ShownDiagram {
  /** Settles once the first drawing (or its error) shows. */
  readonly ready: Promise<void>;
  /** The text or the theme changed: an edit is drawn once the typing pauses, a theme switch at once. */
  update(source: string, theme: Theme): void;
  /** Takes it away: nothing pending is drawn. */
  destroy(): void;
}

const CANNOT = 'The diagram cannot be drawn.';

function addressOf(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function exportButton(document: Document, exportShown: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'note-diagram-export';
  button.textContent = 'Export';
  button.setAttribute('aria-label', 'Export the diagram');
  button.addEventListener('click', (event) => {
    event.preventDefault();
    exportShown();
  });
  return button;
}

function errorElement(document: Document, message: string): HTMLElement {
  // A polite status: read out when it changes, without taking the focus or cutting into the typing.
  const box = document.createElement('div');
  box.className = 'note-diagram-error';
  box.setAttribute('role', 'status');
  const title = document.createElement('strong');
  title.textContent = 'This diagram cannot be drawn.';
  const detail = document.createElement('pre');
  detail.textContent = message;
  box.append(title, detail);
  return box;
}

/** Shows the diagram of `source` in `host`, in `theme`'s colors (UC-25 step 2), or its error (AF-01). */
export function mountDiagram(
  host: HTMLElement,
  source: string,
  theme: Theme,
  { delayMs = 0, onShown, load = loadMermaid, onExport }: DiagramViewOptions = {},
): ShownDiagram {
  const document = host.ownerDocument;
  host.classList.add('note-diagram');
  let wanted = { source, theme };
  let shown: DiagramResult | null = null;
  /** The text of the diagram shown, which its export exports. */
  let shownSource = source;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  /** Counts the drawings asked for: an image decoded after a newer one was asked for is not shown. */
  let asked = 0;

  const show = async (result: DiagramResult, drawnSource: string) => {
    if (result === shown) {
      return;
    }
    shown = result;
    const turn = ++asked;
    if ('error' in result) {
      host.replaceChildren(errorElement(document, result.error));
      onShown?.();
      return;
    }
    const image = document.createElement('img');
    image.className = 'note-diagram-image';
    image.alt = result.name;
    image.width = Math.ceil(result.width);
    image.height = Math.ceil(result.height);
    image.src = addressOf(result.svg);
    if (typeof image.decode === 'function') {
      // The diagram shown stays until the new one can be painted at once.
      await image.decode().catch(() => undefined);
    }
    if (!destroyed && turn === asked) {
      shownSource = drawnSource;
      host.replaceChildren(
        ...(onExport === undefined
          ? [image]
          : [
              image,
              exportButton(document, () => {
                onExport(shownSource);
              }),
            ]),
      );
      onShown?.();
    }
  };

  const draw = (renderer: DiagramRenderer | null): Promise<void> => {
    if (destroyed) {
      return Promise.resolve();
    }
    let result: DiagramResult;
    const drawnSource = wanted.source;
    try {
      result = renderer === null ? { error: CANNOT } : renderer(drawnSource, wanted.theme);
    } catch {
      result = { error: CANNOT };
    }
    return show(result, drawnSource);
  };

  const known = loaded.get(load);
  const renderer: Promise<DiagramRenderer | null> =
    known === undefined
      ? load().then(
          (module) => {
            loaded.set(load, module.renderMermaid);
            return module.renderMermaid;
          },
          () => null,
        )
      : Promise.resolve(known);
  // Once loaded, a diagram already drawn shows at once: no empty frame while the editor puts it in place.
  const ready = known === undefined ? renderer.then(draw) : draw(known);

  return {
    ready,
    update(nextSource, nextTheme) {
      if (destroyed || (nextSource === wanted.source && nextTheme === wanted.theme)) {
        return;
      }
      const edited = nextSource !== wanted.source;
      wanted = { source: nextSource, theme: nextTheme };
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(
        () => {
          timer = null;
          void renderer.then(draw);
        },
        edited ? delayMs : 0,
      );
    },
    destroy() {
      destroyed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
