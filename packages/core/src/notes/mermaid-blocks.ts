import { fencedBlocks } from './links';

// A note's Mermaid diagrams (UC-25): its fenced code blocks whose language, the info string's first word, is `mermaid`
// in any case, as the app draws them. The CLI exports them (UC-27, UC-70): the diagram's source as it is, or its image.

/** A Mermaid diagram of a note. */
export interface MermaidBlock {
  /** Its place among the note's diagrams, from 1. */
  number: number;
  /** The line of its opening fence, from 1. */
  line: number;
  /** Its source: the block's lines, its fence's indentation taken off, each ending with a line break. */
  text: string;
}

const OPENING = /^( {0,3})(`{3,}|~{3,})(.*)$/u;

/** The note's Mermaid diagrams, in order. */
export function mermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  for (const [start, end] of fencedBlocks(text)) {
    const lines = text
      .slice(start, end)
      .split('\n')
      .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
    const opening = OPENING.exec(lines[0] ?? '');
    const [, indent = '', marker = '', info = ''] = opening ?? [];
    if (info.trim().split(/\s/u, 1)[0]?.toLowerCase() !== 'mermaid') {
      continue;
    }
    const last = lines.at(-1) ?? '';
    const closing = new RegExp(`^ {0,3}${marker.startsWith('`') ? '`' : '~'}{${String(marker.length)},}[ \\t]*$`, 'u');
    const body = lines.slice(1, lines.length > 1 && closing.test(last) ? -1 : undefined);
    const outdented = body.map((line) => line.replace(new RegExp(`^ {0,${String(indent.length)}}`, 'u'), ''));
    blocks.push({
      number: blocks.length + 1,
      line: text.slice(0, start).split('\n').length,
      text: outdented.map((line) => `${line}\n`).join(''),
    });
  }
  return blocks;
}
