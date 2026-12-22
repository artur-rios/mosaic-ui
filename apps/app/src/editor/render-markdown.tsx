import type { Element, ElementContent, Root, RootContent } from 'hast';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import rehypeReact, { type Options as RehypeReactOptions } from 'rehype-react';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

import { isMermaidInfo, mountDiagram, type ShownDiagram } from '../diagrams/diagram-view';
import type { Theme } from '../theme/theme';
import { mountEmbed, type EmbedFiles } from './embeds';
import { EMBED_ELEMENT, remarkNoteLinks, type ReadModeLinks } from './note-links-plugin';

// Read mode (FR-NO-05): the note's Markdown, GitHub's extensions included, rendered to React elements, never to HTML
// the page parses. HTML written in the note is dropped (remark-rehype keeps none without allowDangerousHtml), so no
// script, frame or handler reaches the page (NFR-19). Links keep only addresses that open a web page, write an email or
// jump inside the note; Markdown images load nothing, remote or not, and show their description. Links to the vault's
// notes and files (UC-21) are the app's to follow: they carry no address (./note-links-plugin.ts). Embeds of the vault's
// images and PDFs (UC-23) show in place, from the vault's bytes only (./embeds.ts). Mermaid code blocks (UC-25) show as
// their diagrams, images of the SVG Pele draws (../diagrams/diagram-view.ts).

const SAFE_ADDRESS = /^(?:https?:|mailto:|#)/iu;
const WEB_ADDRESS = /^https?:/iu;

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function safeLink(element: Element): void {
  const href = textOf(element.properties.href).trim();
  if (!SAFE_ADDRESS.test(href)) {
    delete element.properties.href;
    return;
  }
  if (WEB_ADDRESS.test(href)) {
    element.properties.target = '_blank';
    element.properties.rel = ['noopener', 'noreferrer'];
  }
}

function imagePlaceholder(element: Element): Element {
  const alt = textOf(element.properties.alt).trim();
  return {
    type: 'element',
    tagName: 'span',
    properties: { className: ['note-image'] },
    children: [{ type: 'text', value: alt === '' ? 'Image' : `Image: ${alt}` }],
  };
}

function sanitized<T extends RootContent | ElementContent>(child: T): T | Element {
  if (child.type !== 'element') {
    return child;
  }
  if (child.tagName === 'img') {
    return imagePlaceholder(child);
  }
  if (child.tagName === 'a') {
    safeLink(child);
  }
  child.children = child.children.map(sanitized);
  return child;
}

/** The rehype step that keeps links and images safe, as above. */
export function rehypeSafeNote() {
  return (tree: Root): void => {
    tree.children = tree.children.map(sanitized);
  };
}

/** The tag name of a Mermaid diagram shown in place: read mode's renderer gives it its component. */
const DIAGRAM_ELEMENT = 'mosaic-diagram';

function textContent(node: ElementContent): string {
  return node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textContent).join('') : '';
}

/** The Mermaid diagram a `pre` holds (a block whose language is `mermaid`), as its element, or the `pre` as it is. */
function diagramOf(pre: Element): Element {
  const code = pre.children[0];
  const classes = code?.type === 'element' && code.tagName === 'code' ? code.properties.className : undefined;
  const language = Array.isArray(classes)
    ? classes.find((name) => typeof name === 'string' && name.startsWith('language-'))
    : undefined;
  if (code === undefined || typeof language !== 'string' || !isMermaidInfo(language.slice('language-'.length))) {
    return pre;
  }
  // The block's text, less the line break remark-rehype ends it with.
  const source = textContent(code).replace(/\n$/u, '');
  return { type: 'element', tagName: DIAGRAM_ELEMENT, properties: { dataDiagramSource: source }, children: [] };
}

function withDiagrams<T extends RootContent | ElementContent>(child: T): T | Element {
  if (child.type !== 'element') {
    return child;
  }
  if (child.tagName === 'pre') {
    return diagramOf(child);
  }
  child.children = child.children.map(withDiagrams);
  return child;
}

/** The rehype step that turns Mermaid code blocks into diagrams (UC-25), anywhere in the note (in quotes and lists too). */
export function rehypeDiagrams() {
  return (tree: Root): void => {
    tree.children = tree.children.map(withDiagrams);
  };
}

/** The theme diagrams are drawn in (UC-25 AF-02); light where none is given. */
export const DiagramThemeContext = createContext<Theme>('light');

/** How a diagram is exported (UC-27 step 1), given its text; null where read mode offers no export. */
export const DiagramExportContext = createContext<((source: string) => void) | null>(null);

/**
 * A Mermaid diagram drawn in place (UC-25 step 2), or its error (AF-01), drawn again when the theme switches (AF-02); a
 * diagram drawn offers its export where read mode is given a way (UC-27 step 1).
 */
function NoteDiagram({ 'data-diagram-source': source = '' }: { 'data-diagram-source'?: string }) {
  const theme = useContext(DiagramThemeContext);
  const exporting = useContext(DiagramExportContext);
  // The export the diagram offers is the latest the context gives.
  const latestExport = useRef(exporting);
  useEffect(() => {
    latestExport.current = exporting;
  });
  const offersExport = exporting !== null;
  const host = useRef<HTMLDivElement>(null);
  const shown = useRef<ShownDiagram | null>(null);
  useEffect(() => {
    if (host.current === null) {
      return;
    }
    if (shown.current === null) {
      shown.current = mountDiagram(
        host.current,
        source,
        theme,
        offersExport ? { onExport: (text) => latestExport.current?.(text) } : {},
      );
    } else {
      shown.current.update(source, theme);
    }
  }, [source, theme, offersExport]);
  useEffect(
    () => () => {
      shown.current?.destroy();
      shown.current = null;
    },
    [],
  );
  return <div ref={host} className="note-diagram" />;
}

/** The vault's files, which embeds are read from; none where read mode has no vault to read. */
export const EmbedFilesContext = createContext<EmbedFiles | null>(null);

/**
 * An embed of an image, a PDF or a drawing of the vault, drawn in place (UC-23 step 3, UC-26 step 3); its name where no
 * file can be read. A drawing's is a link that opens it, drawn again when the theme switches.
 */
function NoteEmbed({
  'data-embed-path': path,
  children,
  ...link
}: {
  'data-embed-path'?: string;
  'data-note-link'?: string;
  role?: 'link';
  tabIndex?: number;
  'aria-label'?: string;
  children?: ReactNode;
}) {
  const files = useContext(EmbedFilesContext);
  const theme = useContext(DiagramThemeContext);
  const host = useRef<HTMLSpanElement>(null);
  const drawing = link['data-note-link'] !== undefined;
  const drawnIn = drawing ? theme : 'light';
  useEffect(() => {
    if (files === null || path === undefined || host.current === null) {
      return;
    }
    const shown = mountEmbed(host.current, path, files, { theme: drawnIn });
    return () => {
      shown.destroy();
    };
  }, [files, path, drawnIn]);
  return (
    <span ref={host} className="note-embed-view" data-embed-path={path} {...link}>
      {children}
    </span>
  );
}

const components = {
  [EMBED_ELEMENT]: NoteEmbed,
  [DIAGRAM_ELEMENT]: NoteDiagram,
} as unknown as RehypeReactOptions['components'];

function processorFor(links: ReadModeLinks | null) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkNoteLinks, links)
    .use(remarkRehype)
    .use(rehypeDiagrams)
    .use(rehypeSafeNote)
    .use(rehypeReact, { Fragment, jsx, jsxs, components });
}

const unlinked = processorFor(null).freeze();

/**
 * The note's Markdown as React elements, for read mode; its links to other notes resolved against `links`, when given,
 * so those leading nowhere show as missing.
 */
export function renderMarkdown(text: string, links?: ReadModeLinks): ReactNode {
  return (links === undefined ? unlinked : processorFor(links)).processSync(text).result;
}
