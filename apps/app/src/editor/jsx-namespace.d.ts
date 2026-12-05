// rehype-react declares its result in unified's CompileResultMap as the global `JSX.Element`, which React 19's types no
// longer declare (only `React.JSX`). Without it that type is an error type, which turns every unified pipeline's type
// into `any`; naming React's here gives read mode's renderer its real types.
import type { JSX as ReactJSX } from 'react';

declare global {
  namespace JSX {
    type Element = ReactJSX.Element;
  }
}
