import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Theme } from '../theme/theme';
import { DIAGRAM_EDIT_DELAY_MS, isMermaidInfo, mountDiagram, type DiagramRenderer } from './diagram-view';
import type { DiagramResult } from './mermaid';

const FLOWCHART = 'flowchart LR\n  A[Start] --> B[Done]';

afterEach(() => {
  delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function element(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  return host;
}

/** The SVG an image shows, from its `data:` address. */
function svgOf(image: HTMLImageElement | null): string {
  const src = image?.getAttribute('src') ?? '';
  const prefix = 'data:image/svg+xml;charset=utf-8,';
  expect(src.startsWith(prefix)).toBe(true);
  return decodeURIComponent(src.slice(prefix.length));
}

/** A renderer that records what it is asked to draw, drawing each text as an SVG naming it. */
function recording() {
  const calls: string[] = [];
  const results = new Map<string, DiagramResult>();
  const renderMermaid = vi.fn<DiagramRenderer>((text: string, theme: Theme) => {
    calls.push(`${theme}:${text}`);
    const key = `${theme}:${text}`;
    const known = results.get(key);
    if (known !== undefined) {
      return known;
    }
    const result: DiagramResult = text.startsWith('bad')
      ? { error: `Parse error in ${text}` }
      : { svg: `<svg data-theme="${theme}">${text}</svg>`, width: 120, height: 40, name: `Diagram ${text}` };
    results.set(key, result);
    return result;
  });
  return { calls, load: () => Promise.resolve({ renderMermaid }) };
}

describe('mountDiagram (UC-25 step 2)', () => {
  it('given a valid diagram, when mounted, then it shows as an image of its SVG, named by the diagram and sized', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountDiagram(host, 'flowchart LR\n  accTitle: Release flow\n  A[Start] --> B[Done]', 'light');
    await shown.ready;

    // Assert
    const image = host.querySelector('img');
    expect(image?.getAttribute('alt')).toBe('Release flow');
    expect(image?.getAttribute('width')).not.toBeNull();
    expect(image?.getAttribute('height')).not.toBeNull();
    expect(svgOf(image)).toContain('>Start</text>');
    expect(host.classList.contains('note-diagram')).toBe(true);
  });

  it('given a diagram with no title, when mounted, then its image is named “Mermaid diagram”', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountDiagram(host, FLOWCHART, 'light');
    await shown.ready;

    // Assert
    expect(host.querySelector('img')?.getAttribute('alt')).toBe('Mermaid diagram');
  });

  it('given the renderer already loaded and the diagram drawn before, when mounted, then it shows at once', async () => {
    // Arrange
    const first = mountDiagram(element(), FLOWCHART, 'light');
    await first.ready;
    const host = element();

    // Act
    mountDiagram(host, FLOWCHART, 'light');

    // Assert
    expect(host.querySelector('img')).not.toBeNull();
  });

  it('given a diagram shown, when it is shown, then whoever placed it is told so it can be measured', async () => {
    // Arrange
    const onShown = vi.fn();

    // Act
    const shown = mountDiagram(element(), FLOWCHART, 'light', { onShown });
    await shown.ready;

    // Assert
    expect(onShown).toHaveBeenCalledTimes(1);
  });
});

describe('mountDiagram errors (UC-25 AF-01, FR-DG-02)', () => {
  it('given invalid diagram text, when mounted, then the error shows in its place, read out without taking focus', async () => {
    // Arrange
    const host = element();
    const before = document.activeElement;

    // Act
    const shown = mountDiagram(host, 'flowchart LR\n  A --> [[[', 'light');
    await shown.ready;

    // Assert
    expect(host.querySelector('img')).toBeNull();
    const error = host.querySelector('[role="status"]');
    expect(error?.textContent).toContain('This diagram cannot be drawn');
    expect(error?.textContent).toContain('Parse error on line 2');
    expect(document.activeElement).toBe(before);
  });

  it('given a renderer that throws, when mounted, then it says the diagram cannot be drawn and throws nothing', async () => {
    // Arrange
    const host = element();
    const load = () =>
      Promise.resolve({
        renderMermaid: () => {
          throw new Error('broken');
        },
      });

    // Act
    const shown = mountDiagram(host, FLOWCHART, 'light', { load });
    await shown.ready;

    // Assert
    expect(host.querySelector('[role="status"]')?.textContent).toContain('This diagram cannot be drawn');
  });

  it('given the renderer cannot be loaded, when mounted, then it says the diagram cannot be drawn', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountDiagram(host, FLOWCHART, 'light', { load: () => Promise.reject(new Error('offline')) });
    await shown.ready;

    // Assert
    expect(host.querySelector('[role="status"]')?.textContent).toContain('This diagram cannot be drawn');
  });
});

describe('mountDiagram updates (UC-25 step 3)', () => {
  it('given the text edited, when updated, then the diagram redraws once the typing pauses, the old one shown until then', async () => {
    // Arrange
    vi.useFakeTimers();
    const { calls, load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load, delayMs: DIAGRAM_EDIT_DELAY_MS });
    await shown.ready;

    // Act
    shown.update('one two', 'light');
    shown.update('one two three', 'light');
    await vi.advanceTimersByTimeAsync(DIAGRAM_EDIT_DELAY_MS - 1);
    const meanwhile = svgOf(host.querySelector('img'));
    await vi.advanceTimersByTimeAsync(1);

    // Assert
    expect(meanwhile).toContain('>one</svg>');
    expect(svgOf(host.querySelector('img'))).toContain('>one two three</svg>');
    expect(calls).toEqual(['light:one', 'light:one two three']);
  });

  it('given the theme switched, when updated, then the diagram redraws at once in the new theme', async () => {
    // Arrange
    vi.useFakeTimers();
    const { load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load, delayMs: DIAGRAM_EDIT_DELAY_MS });
    await shown.ready;

    // Act
    shown.update('one', 'dark');
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(svgOf(host.querySelector('img'))).toContain('data-theme="dark"');
  });

  it('given an edit that makes it invalid, when updated, then the error replaces the diagram, and fixing it brings it back', async () => {
    // Arrange
    const { load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load });
    await shown.ready;

    // Act
    shown.update('bad one', 'light');
    await vi.waitFor(() => {
      expect(host.querySelector('[role="status"]')).not.toBeNull();
    });
    const broken = host.textContent;
    shown.update('one', 'light');
    await vi.waitFor(() => {
      expect(host.querySelector('img')).not.toBeNull();
    });

    // Assert
    expect(broken).toContain('Parse error in bad one');
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('given the same drawing again, when updated, then the image shown stays as it is', async () => {
    // Arrange
    const { load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load });
    await shown.ready;
    const image = host.querySelector('img');

    // Act
    shown.update('one', 'light');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Assert
    expect(host.querySelector('img')).toBe(image);
  });

  it('given a browser that decodes images, when a new drawing is ready, then the old image stays until the new one is decoded', async () => {
    // Arrange
    const pending: (() => void)[] = [];
    const decode = vi.fn(() => new Promise<void>((resolve) => pending.push(resolve)));
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { value: decode, configurable: true });
    const { load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load });
    await vi.waitFor(() => {
      expect(pending).toHaveLength(1);
    });
    pending[0]?.();
    await shown.ready;

    // Act
    shown.update('two', 'light');
    await vi.waitFor(() => {
      expect(pending).toHaveLength(2);
    });
    const meanwhile = svgOf(host.querySelector('img'));
    pending[1]?.();
    await vi.waitFor(() => {
      expect(svgOf(host.querySelector('img'))).toContain('>two</svg>');
    });

    // Assert
    expect(meanwhile).toContain('>one</svg>');
    expect(host.querySelectorAll('img')).toHaveLength(1);
  });

  it('given it taken away, when a redraw was pending, then nothing is drawn', async () => {
    // Arrange
    vi.useFakeTimers();
    const { calls, load } = recording();
    const host = element();
    const shown = mountDiagram(host, 'one', 'light', { load, delayMs: DIAGRAM_EDIT_DELAY_MS });
    await shown.ready;

    // Act
    shown.update('two', 'light');
    shown.destroy();
    await vi.advanceTimersByTimeAsync(DIAGRAM_EDIT_DELAY_MS);

    // Assert
    expect(calls).toEqual(['light:one']);
    expect(svgOf(host.querySelector('img'))).toContain('>one</svg>');
  });
});

describe('isMermaidInfo', () => {
  it.each([
    ['mermaid', true],
    ['Mermaid', true],
    [' mermaid {theme: x}', true],
    ['mermaidx', false],
    ['js', false],
    ['', false],
  ])('given the info string “%s”, when checked, then answers %s', (info, expected) => {
    // Act
    const mermaid = isMermaidInfo(info);

    // Assert
    expect(mermaid).toBe(expected);
  });
});

describe('mountDiagram: exporting the diagram (UC-27 step 1)', () => {
  it('given a way to export, when a valid diagram shows, then an action exports the text of the diagram shown', async () => {
    // Arrange
    const host = element();
    const onExport = vi.fn();

    // Act
    const shown = mountDiagram(host, FLOWCHART, 'light', { load: recording().load, onExport });
    await shown.ready;
    const button = host.querySelector<HTMLButtonElement>('button.note-diagram-export');
    button?.click();

    // Assert
    expect(button?.getAttribute('aria-label')).toBe('Export the diagram');
    expect(button?.textContent).toBe('Export');
    expect(host.querySelector('img')).not.toBeNull();
    expect(onExport).toHaveBeenCalledWith(FLOWCHART);
  });

  it('given a way to export, when an invalid diagram shows its error, then no export is offered (AF-01)', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountDiagram(host, 'bad diagram', 'light', { load: recording().load, onExport: vi.fn() });
    await shown.ready;

    // Assert
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
  });

  it('given an exported diagram edited, when the edit shows, then the action exports the text now shown', async () => {
    // Arrange
    vi.useFakeTimers();
    const host = element();
    const onExport = vi.fn();
    const shown = mountDiagram(host, FLOWCHART, 'light', { load: recording().load, onExport });
    await shown.ready;

    // Act
    shown.update('flowchart LR\n  A --> C', 'light');
    await vi.runAllTimersAsync();
    host.querySelector<HTMLButtonElement>('button.note-diagram-export')?.click();

    // Assert
    expect(onExport).toHaveBeenLastCalledWith('flowchart LR\n  A --> C');
  });

  it('given no way to export, when a diagram shows, then no export is offered', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountDiagram(host, FLOWCHART, 'light', { load: recording().load });
    await shown.ready;

    // Assert
    expect(host.querySelector('button')).toBeNull();
  });
});
