import type { Element, ElementContent, Root, RootContent } from 'hast';
import type { ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import rehypeReact from 'rehype-react';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

// Read mode (FR-NO-05): the note's Markdown, GitHub's extensions included, rendered to React elements, never to HTML
// the page parses. HTML written in the note is dropped (remark-rehype keeps none without allowDangerousHtml), so no
// script, frame or handler reaches the page (NFR-19). Links keep only addresses that open a web page, write an email or
// jump inside the note; images load nothing, remote or not, and show their description (embeds come with UC-23).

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

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  .use(rehypeSafeNote)
  .use(rehypeReact, { Fragment, jsx, jsxs })
  .freeze();

/** The note's Markdown as React elements, for read mode. */
export function renderMarkdown(text: string): ReactNode {
  return processor.processSync(text).result;
}
