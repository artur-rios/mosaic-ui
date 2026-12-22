import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Excalidraw is a stand-in: it records the props the canvas gives it, and its onChange is called by the tests.
type ChangeHandler = (
  elements: readonly unknown[],
  appState: Record<string, unknown>,
  files: Record<string, unknown>,
) => void;

const excalidraw = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock('@excalidraw/excalidraw', () => {
  const MainMenu = ({ children }: { children?: ReactNode }) => <div data-testid="main-menu">{children}</div>;
  MainMenu.DefaultItems = {
    ClearCanvas: () => <span>Clear canvas</span>,
    ChangeCanvasBackground: () => <span>Background</span>,
    ToggleTheme: () => <span>Theme</span>,
    SaveAsImage: () => <span>Save as image</span>,
  };
  return {
    Excalidraw: (props: Record<string, unknown> & { children?: ReactNode }) => {
      excalidraw.props.push(props);
      return <div data-testid="excalidraw">{props.children}</div>;
    },
    MainMenu,
    hashElementsVersion: (elements: readonly { version: number }[]) =>
      elements.reduce((sum, element) => sum + element.version, 0),
    serializeAsJSON: (elements: unknown, appState: unknown, files: unknown, type: string) =>
      JSON.stringify(
        { type: 'excalidraw', version: 2, source: 'https://app.example', elements, appState, files, serialized: type },
        null,
        2,
      ),
  };
});

const { default: DrawingCanvas } = await import('./DrawingCanvas');

afterEach(() => {
  excalidraw.props = [];
});

const SCENE = {
  elements: [{ id: 'a', type: 'rectangle', version: 1 }],
  appState: { viewBackgroundColor: '#ffffff', gridSize: 20 },
  files: {},
};

function shown(theme: 'light' | 'dark' = 'light') {
  const onChange = vi.fn<(serialize: () => string) => void>();
  const view = render(<DrawingCanvas scene={SCENE} theme={theme} name="Plan" onChange={onChange} />);
  const props = excalidraw.props.at(-1) ?? {};
  return { onChange, props, view, change: props.onChange as ChangeHandler };
}

describe('DrawingCanvas (UC-26 step 2)', () => {
  it("given a drawing, when shown, then Excalidraw opens its scene in the app's theme, named, in English", () => {
    // Act
    const { props } = shown('dark');

    // Assert
    expect(props.initialData).toEqual({ ...SCENE, scrollToContent: true });
    expect(props.theme).toBe('dark');
    expect(props.name).toBe('Plan');
    expect(props.langCode).toBe('en');
  });

  it('given the canvas, when shown, then nothing in it reaches outside: no AI, no embedded web pages, no files loaded or exported, no theme of its own', () => {
    // Act
    const { props, view } = shown();

    // Assert
    expect(props.aiEnabled).toBe(false);
    expect(props.validateEmbeddable).toBe(false);
    expect(props.isCollaborating).toBeUndefined();
    expect(props.UIOptions).toEqual({
      canvasActions: {
        loadScene: false,
        export: false,
        saveAsImage: false,
        saveToActiveFile: false,
        toggleTheme: false,
        changeViewBackgroundColor: true,
        clearCanvas: true,
      },
    });
    // Its menu holds only what works offline here: no socials, help links, files or collaboration.
    expect(view.getByTestId('main-menu').textContent).toBe('Clear canvasBackground');
    expect(view.container.querySelector('.drawing-canvas')).not.toBeNull();
  });

  it('given the scene as it opened, when Excalidraw first reports it, then nothing is to save', () => {
    // Arrange
    const { change, onChange } = shown();

    // Act
    change(SCENE.elements, SCENE.appState, {});

    // Assert
    expect(onChange).not.toHaveBeenCalled();
  });

  it('given only the view or the selection changing, when reported, then nothing is to save', () => {
    // Arrange
    const { change, onChange } = shown();
    change(SCENE.elements, SCENE.appState, {});

    // Act
    change(SCENE.elements, { ...SCENE.appState, scrollX: 40, selectedElementIds: { a: true } }, {});

    // Assert
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ['an element drawn', [...SCENE.elements, { id: 'b', type: 'ellipse', version: 1 }], SCENE.appState, {}],
    ['an element changed', [{ ...SCENE.elements[0], version: 2 }], SCENE.appState, {}],
    ['the background changed', SCENE.elements, { ...SCENE.appState, viewBackgroundColor: '#000000' }, {}],
    ['an image added', SCENE.elements, SCENE.appState, { f1: { id: 'f1' } }],
  ])(
    'given %s, when reported, then the drawing is to save, as Excalidraw writes it with Mosaic as its source',
    (_case, elements, appState, files) => {
      // Arrange
      const { change, onChange } = shown();
      change(SCENE.elements, SCENE.appState, {});

      // Act
      change(elements, appState, files);

      // Assert
      expect(onChange).toHaveBeenCalledOnce();
      const serialize = onChange.mock.calls[0]?.[0];
      const saved = JSON.parse(serialize?.() ?? '{}') as Record<string, unknown>;
      expect(saved).toMatchObject({ type: 'excalidraw', source: 'mosaic', elements, files, serialized: 'local' });
      expect(serialize?.()).toContain('\n  "source": "mosaic",\n');
    },
  );
});
