import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderPdf, type PdfJs } from './pdf-view';

interface Fake {
  pdfjs: PdfJs;
  rendered: number[];
  given: { data: Uint8Array }[];
  destroyed: { document: boolean; task: boolean };
}

/** A pdf.js stand-in: `pages` pages of 600×800 points, each rendered when asked. */
function fakePdfJs(pages: number, failing = false): Fake {
  const rendered: number[] = [];
  const given: { data: Uint8Array }[] = [];
  const destroyed = { document: false, task: false };
  const pdfjs: PdfJs = {
    getDocument(source) {
      given.push(source);
      return {
        promise: failing
          ? Promise.reject(new Error('Invalid PDF structure.'))
          : Promise.resolve({
              numPages: pages,
              getPage: (number: number) =>
                Promise.resolve({
                  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
                  render: () => {
                    rendered.push(number);
                    return { promise: Promise.resolve(), cancel: vi.fn() };
                  },
                }),
              destroy: () => {
                destroyed.document = true;
                return Promise.resolve();
              },
            }),
        destroy: () => {
          destroyed.task = true;
          return Promise.resolve();
        },
      };
    },
  };
  return { pdfjs, rendered, given, destroyed };
}

const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function container(): HTMLElement {
  const element = document.createElement('div');
  document.body.append(element);
  return element;
}

describe('renderPdf (UC-23 step 3)', () => {
  it('given a PDF of three pages, when shown, then each page is a canvas named by its number, drawn from a copy of the bytes', async () => {
    // Arrange
    const fake = fakePdfJs(3);
    const element = container();

    // Act
    const shown = renderPdf(element, BYTES, () => Promise.resolve(fake.pdfjs));
    await shown.ready;

    // Assert
    const pages = [...element.querySelectorAll('canvas')];
    expect(pages.map((page) => page.getAttribute('aria-label'))).toEqual(['Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3']);
    expect(fake.rendered).toEqual([1, 2, 3]);
    expect(fake.given[0]?.data).toEqual(BYTES);
    expect(fake.given[0]?.data).not.toBe(BYTES);
  });

  it('given pages out of sight, when shown where pages are watched, then only those coming into sight are drawn', async () => {
    // Arrange
    let seen: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => undefined;
    const observed: Element[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof seen) {
          seen = callback;
        }
        observe(target: Element) {
          observed.push(target);
        }
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    const fake = fakePdfJs(3);
    const element = container();
    const shown = renderPdf(element, BYTES, () => Promise.resolve(fake.pdfjs));
    await shown.ready;

    // Act
    const second = observed[1];
    if (second === undefined) {
      throw new Error('no second page');
    }
    seen([{ isIntersecting: true, target: second }]);
    await vi.waitFor(() => {
      expect(fake.rendered).toEqual([2]);
    });

    // Assert
    expect(observed).toHaveLength(3);
  });

  it('given bytes that are no PDF, when shown, then it says the PDF cannot be shown', async () => {
    // Arrange
    const fake = fakePdfJs(1, true);
    const element = container();

    // Act
    const shown = renderPdf(element, BYTES, () => Promise.resolve(fake.pdfjs));
    await shown.ready;

    // Assert
    expect(element.textContent).toBe('This PDF cannot be shown.');
    expect(element.querySelector('canvas')).toBeNull();
  });

  it('given a PDF shown, when taken away, then its document is let go', async () => {
    // Arrange
    const fake = fakePdfJs(1);
    const shown = renderPdf(container(), BYTES, () => Promise.resolve(fake.pdfjs));
    await shown.ready;

    // Act
    shown.destroy();

    // Assert
    expect(fake.destroyed.task).toBe(true);
  });

  it('given a PDF taken away before it loaded, when it loads, then nothing is drawn', async () => {
    // Arrange
    const fake = fakePdfJs(2);
    const element = container();

    // Act
    const shown = renderPdf(element, BYTES, () => Promise.resolve(fake.pdfjs));
    shown.destroy();
    await shown.ready;

    // Assert
    expect(fake.rendered).toEqual([]);
    expect(element.querySelector('canvas')).toBeNull();
  });
});
