// The part of jsdom's API the drawing renderer uses (browser.ts): jsdom ships no types of its own, and @types/jsdom
// follows an older major than the pinned jsdom.
declare module 'jsdom' {
  /** A console that goes nowhere unless listened to. */
  export class VirtualConsole {
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export interface ConstructorOptions {
    url: string;
    pretendToBeVisual: boolean;
    virtualConsole: VirtualConsole;
  }

  export class JSDOM {
    constructor(html: string, options: ConstructorOptions);
    readonly window: Window & typeof globalThis;
  }
}
