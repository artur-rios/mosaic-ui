import type { Element, ElementContent, Root, RootContent } from 'hast';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import rehypeReact, { type Options as RehypeReactOptions } from 'rehype-react';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

import { mountEmbed, type EmbedFiles } from './embeds';
import { EMBED_ELEMENT, remarkNoteLinks, type ReadModeLinks } from './note-links-plugin';

// Read mode (FR-NO-05): the note's Markdown, GitHub's extensions included, rendered to React elements, never to HTML
// the page parses. HTML written in the note is dropped (remark-rehype keeps none without allowDangerousHtml), so no
// script, frame or handler reaches the page (NFR-19). Links keep only addresses that open a web page, write an email or
// jump inside the note; Markdown images load nothing, remote or not, and show their description. Links to the vault's
// notes and files (UC-21) are the app's to follow: they carry no address (./note-links-plugin.ts). Embeds of the vault's
// images and PDFs (UC-23) show in place, from the vault's bytes only (./embeds.ts).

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

/** The vault's files, which embeds are read from; none where read mode has no vault to read. */
export const EmbedFilesContext = createContext<EmbedFiles | null>(null);

/** An embed of an image or a PDF of the vault, drawn in place (UC-23 step 3); its name where no file can be read. */
function NoteEmbed({ 'data-embed-path': path, children }: { 'data-embed-path'?: string; children?: ReactNode }) {
  const files = useContext(EmbedFilesContext);
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (files === null || path === undefined || host.current === null) {
      return;
    }
    const shown = mountEmbed(host.current, path, files);
    return () => {
      shown.destroy();
    };
  }, [files, path]);
  return (
    <span ref={host} className="note-embed-view" data-embed-path={path}>
      {children}
    </span>
  );
}

const components = { [EMBED_ELEMENT]: NoteEmbed } as unknown as RehypeReactOptions['components'];

function processorFor(links: ReadModeLinks | null) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkNoteLinks, links)
    .use(remarkRehype)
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
