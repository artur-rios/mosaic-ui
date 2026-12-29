// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { parseCss, type CssRule } from './testing/css';
import { appStylesheets, tokens } from './testing/tokens';

// The app's look is Bifrost's: a stylesheet names the design system's variables and never types their values by hand.
// Each rule below reads every stylesheet the app writes and names what breaks it. What a rule lets through by name is
// said at the rule.

/** The stylesheets not moved to Bifrost yet: no rule reads them but the one on Bifrost's names. */
const PENDING_FILES: string[] = ['theme.css', 'drawing-canvas.css', 'pages.css'];

/** The files that still use the old variables' names, by path under `apps/app` (the diagrams' test by their prefix). */
const PENDING_OLD_NAMES: string[] = [
  'src/theme/theme.css',
  'src/theme/theme.test.ts',
  'src/editor/NoteEditor.tsx',
  'src/diagrams/mermaid.test.ts',
  'e2e/write-a-mermaid-diagram.spec.ts',
];

/** The app's folder, `apps/app`. */
const APP = join(import.meta.dirname, '..', '..');

/** One declaration of a stylesheet, and where it is. */
interface Declaration {
  file: string;
  rule: CssRule;
  property: string;
  value: string;
}

/** What a rule finds wrong in one stylesheet, a line each. */
type Check = (file: string, css: string) => string[];

function declarations(file: string, css: string): Declaration[] {
  return parseCss(css).flatMap((rule) =>
    rule.declarations.map(([property, value]) => ({ file, rule, property: property.toLowerCase(), value })),
  );
}

/** A check that names each declaration `wrong` answers true for. */
function each(wrong: (declaration: Declaration) => boolean): Check {
  return (file, css) =>
    declarations(file, css)
      .filter(wrong)
      .map(({ rule, property, value }) => {
        const where = rule.media === null ? rule.selector : `@media ${rule.media} ${rule.selector}`;
        return `${file}: ${where.replaceAll(/\s+/gu, ' ')} { ${property}: ${value} }`;
      });
}

/** The value without its strings and `!important`. */
function bare(value: string): string {
  return value
    .replaceAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, '""')
    .replace(/\s*!important$/u, '')
    .trim();
}

/** The variables a value reads. */
function variablesIn(value: string): string[] {
  return [...value.matchAll(/var\(\s*(--[\w-]+)/gu)].map(([, name]) => name ?? '');
}

/** The parts of a value between the commas that are in no parenthesis. */
function parts(value: string): string[] {
  const found = [''];
  let depth = 0;
  for (const character of value) {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (character === ',' && depth === 0) {
      found.push('');
    } else {
      found.push((found.pop() ?? '') + character);
    }
  }
  return found.map((part) => part.trim());
}

// Colors.

/** CSS's named colors and its system colors, but for `transparent` and `currentColor`. */
const NAMED_COLORS = (
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
  'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
  'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
  'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
  'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
  'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
  'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
  'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
  'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
  'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
  'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
  'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
  'whitesmoke yellow yellowgreen accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas ' +
  'canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext ' +
  'visitedtext'
).split(' ');

const TYPED_COLOR =
  /#[0-9a-f]{3,8}(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark|device-cmyk)\(/iu;
const NAMED_COLOR = new RegExp(`(?<![\\w-])(?:${NAMED_COLORS.join('|')})(?![\\w-])`, 'iu');

/** The properties whose value is a color alone. */
const COLOR_PROPERTY = /^(?:color|fill|stroke|.+-color)$/u;
/** The properties a color is one part of. */
const COLORED_PROPERTY =
  /^(?:background|background-image|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|outline|box-shadow|text-shadow|text-decoration|column-rule)$/u;

/** The colors typed on purpose: the calendar's palette, whose names are data, and a PDF page's white paper. */
function namedException({ file, rule, property, value }: Declaration): boolean {
  if (basename(file) === 'theme.css' && rule.selector.startsWith(':root')) {
    return /^--calendar-(?:color-[a-z]+|work-item)$/u.test(property) && /^#[0-9a-f]{6}$/u.test(value);
  }
  return (
    rule.selector.endsWith('.note-pdf-page') &&
    /^background(?:-color)?$/u.test(property) &&
    /^#(?:fff|ffffff)$/u.test(value)
  );
}

const typesColor = each((declaration) => {
  if (namedException(declaration)) {
    return false;
  }
  const { property } = declaration;
  const value = bare(declaration.value);
  if (TYPED_COLOR.test(value)) {
    return true;
  }
  const colored = COLOR_PROPERTY.test(property) || COLORED_PROPERTY.test(property);
  if (!colored) {
    // A variable may hold a color; the words of any other property are not colors.
    return property.startsWith('--') && NAMED_COLOR.test(value);
  }
  if (NAMED_COLOR.test(value) || variablesIn(value).some((name) => !/^--(?:bf|app|calendar)-/u.test(name))) {
    return true;
  }
  return (
    COLOR_PROPERTY.test(property) &&
    !/^(?:var\(--[\w-]+\)|color-mix\(.+\)|transparent|currentcolor|inherit)$/iu.test(value)
  );
});

/** The files whose colors are typed on purpose, by path under `apps/app`: a scanner needs a QR code black on white. */
const TYPED_COLOR_SOURCES = ['src/screens/PairingQrCode.tsx'];

/** The attributes and the style properties of the app's code that hold a color. */
const SOURCE_COLOR = /^(?:color|fill|stroke|background|\w+Color)$/u;

/** The texts of a TypeScript source that type a color: comments are not read, nor what a screen says. */
function typedColors(file: string, source: string): string[] {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) {
      const holder = node.parent;
      const styled =
        file.endsWith('.tsx') &&
        (ts.isJsxAttribute(holder) || ts.isPropertyAssignment(holder)) &&
        SOURCE_COLOR.test(holder.name.getText());
      if (TYPED_COLOR.test(node.text) || (styled && NAMED_COLOR.test(node.text))) {
        const { line } = parsed.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${file}:${line + 1}: ${node.getText()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

// Names.

const OLD_NAME = /--mosaic-(?:background|surface|text|muted|accent|border)(?![\w-])/gu;

/** The old variables' names in a text, comments included. */
const oldNames: Check = (file, text) => [...new Set(text.match(OLD_NAME))].map((name) => `${file}: ${name}`);

/** The `--bf-*` names a stylesheet reads or sets that Bifrost does not have. */
const unknownTokens: Check = (file, css) => {
  const known = tokens('light');
  return declarations(file, css)
    .flatMap(({ property, value }) => `${property} ${value}`.match(/(?<![\w-])--bf-[\w-]*/gu) ?? [])
    .filter((name) => !Object.hasOwn(known, name))
    .map((name) => `${file}: ${name}`);
};

// Type.

const ROLE = 'display|headline|title|body-strong|body|button|small|label|nav-label|mono';
const FONT_ROLE = new RegExp(
  `^var\\(--bf-type-(${ROLE})-weight\\) var\\(--bf-type-\\1-size(-compact|-medium)?\\) / ` +
    'var\\(--bf-type-\\1-height\\2\\) var\\(--bf-font-(sans|mono)\\)$',
  'u',
);

/** The role a `font` declaration sets, or null when it is not a role's. */
function roleOf(value: string): string | null {
  const [, role, , family] = FONT_ROLE.exec(value) ?? [];
  return role !== undefined && (role === 'mono') === (family === 'mono') ? role : null;
}

function isRoleToken(value: string, part: string): boolean {
  return new RegExp(`^var\\(--bf-type-(?:${ROLE})-${part}(?:-compact|-medium)?\\)$`, 'u').test(value);
}

const typesFont = each(({ file, rule, property, value: written }) => {
  const value = bare(written);
  const inNotes = basename(file) === 'notes.css';
  switch (property) {
    case 'font-family':
      return !/^(?:var\(--bf-font-(?:sans|mono)\)|inherit)$/u.test(value);
    case 'font': {
      const role = roleOf(value);
      const tracking = `var(--bf-type-${role ?? ''}-tracking)`;
      return (
        value !== 'inherit' &&
        (role === null ||
          !rule.declarations.some(([other, set]) => other === 'letter-spacing' && bare(set) === tracking))
      );
    }
    case 'font-size':
      return !isRoleToken(value, 'size') && !(inNotes && /^[\d.]+em$/u.test(value));
    case 'font-weight':
      return !isRoleToken(value, 'weight') && value !== 'inherit';
    case 'line-height':
      return !isRoleToken(value, 'height') && value !== 'inherit' && !(inNotes && /^[\d.]+$/u.test(value));
    case 'letter-spacing':
      return !isRoleToken(value, 'tracking') && value !== 'inherit';
    case 'text-transform':
      return value === 'uppercase';
    default:
      return false;
  }
});

// Space, corners and shadows.

const typesSpace = each(({ file, property, value: written }) => {
  if (!/^(?:gap|row-gap|column-gap|(?:padding|margin)(?:-.+)?)$/u.test(property)) {
    return false;
  }
  const value = bare(written);
  const computed = /(?<![\w-])(?:calc|max|min)\(/u.test(value);
  const left = value
    .replaceAll(/var\(--(?:bf-space|bf-size|app)-[\w-]+\)/gu, ' ')
    .replaceAll(/env\([\w-]+(?:, 0(?:px)?)?\)/gu, ' ')
    .replaceAll(/(?<![\w-])(?:calc|max|min)\(/gu, ' ')
    .split(/[\s(),*/+]+/u)
    .filter((word) => word !== '' && word !== '-');
  return !left.every(
    (word) =>
      /^(?:0|auto|-?[\d.]+%)$/u.test(word) ||
      // A factor, and the zero that `max()` needs with a unit.
      (computed && /^(?:-?[\d.]+|0px)$/u.test(word)) ||
      (basename(file) === 'notes.css' && /^-?[\d.]+em$/u.test(word)),
  );
});

const typesRadius = each(
  ({ property, value }) =>
    /^border-(?:.+-)?radius$/u.test(property) &&
    !bare(value)
      .split(/[\s/]+/u)
      .every((word) => /^(?:var\(--bf-radius-[\w-]+\)|0|50%|inherit)$/u.test(word)),
);

const typesShadow = each(
  ({ property, value }) =>
    property === 'box-shadow' &&
    !/^(?:none|var\(--bf-shadow-[12]\)(?:, 0 0 0 100vmax var\(--app-scrim\))?|0 0 0 100vmax var\(--app-scrim\))$/u.test(
      bare(value),
    ),
);

// Motion, layers and force.

const typesMotion = each(({ rule, property, value: written }) => {
  if (!/^(?:transition|animation)(?:-|$)/u.test(property)) {
    return false;
  }
  const value = bare(written);
  const typed =
    /(?<![\w-])(?!0s(?![\w-]))[\d.]+m?s(?![\w-])/u.test(value) ||
    /(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end)(?![\w-])|(?:cubic-bezier|steps)\(/u.test(value);
  const foreign = variablesIn(value).some((name) => !/^--bf-(?:motion-\w+|ease)$/u.test(name));
  // A duration alone moves with the browser's own easing.
  const uneased =
    /^(?:transition|animation)$/u.test(property) &&
    !rule.declarations.some(([other]) => other === `${property}-timing-function`) &&
    parts(value).some((part) => part.includes('var(--bf-motion-') && !part.includes('var(--bf-ease)'));
  return typed || foreign || uneased;
});

const typesLayer = each(
  ({ property, value }) => property === 'z-index' && !/^var\(--app-z-[\w-]+\)$/u.test(bare(value)),
);

const forces = each(({ file, rule, property, value }) => {
  if (!/!\s*important$/iu.test(value)) {
    return false;
  }
  const stopsMotion = basename(file) === 'base.css' && rule.media === '(prefers-reduced-motion: reduce)';
  const hides = basename(file) === 'drawing-canvas.css' && property === 'display' && bare(value) === 'none';
  return !stopsMotion && !hides;
});

// Widths.

const MEDIA = [
  '(width < 600px)',
  '(width >= 600px)',
  '(600px <= width < 1024px)',
  '(width >= 1024px)',
  '(width >= 1440px)',
  '(pointer: coarse)',
  '(prefers-reduced-motion: reduce)',
  '(prefers-color-scheme: dark)',
];

const typesBreakpoint: Check = (file, css) =>
  [...new Set(parseCss(css).map(({ media }) => media))]
    .filter((media) => media !== null)
    .filter((media) => !media.split(/ and |, /u).every((feature) => MEDIA.includes(feature)))
    .map((media) => `${file}: @media ${media}`);

/** The borders wider than a line: a calendar entry's mark, a quote's, and the subscriptions' notice's. */
function isMark({ rule, property, value }: Declaration): boolean {
  return (
    /^border-left(?:-width)?$/u.test(property) &&
    ((rule.selector.includes('.calendar-entry') && /^(?:3px|4px)(?: |$)/u.test(value)) ||
      (/(?:\bblockquote|\.calendar-subscriptions-notice)$/u.test(rule.selector) && /^3px(?: |$)/u.test(value)))
  );
}

const typesBorder = each((declaration) => {
  const { property } = declaration;
  const value = bare(declaration.value);
  if (
    !/^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-width)?$/u.test(property) ||
    isMark(declaration)
  ) {
    return false;
  }
  const words = value.replaceAll(/[\w-]+\(.*\)/gu, ' ').split(/\s+/u);
  const lengths = words.filter((word) => /^[\d.]/u.test(word));
  const drawn = words.some((word) => /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/u.test(word));
  return (
    lengths.some((length) => length !== '1px' && length !== '0') ||
    words.some((word) => /^(?:thin|medium|thick)$/u.test(word)) ||
    /var\(--bf-(?:size|space)-/u.test(value) ||
    // A line with no width is the browser's 3px.
    (drawn && lengths.length === 0)
  );
});

/** Bifrost's sizes that say how wide or high a thing is, in pixels. */
const MEASURES = ['control', 'control-small', 'row', 'nav-item', 'sidebar', 'list-max', 'reading-max', 'form-max']
  .concat(['dialog-max', 'min-target'])
  .map((name) => tokens('light')[`--bf-size-${name}`]);

const typesMeasure = each(
  ({ property, value }) =>
    /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|flex|flex-basis|grid-template(?:-columns|-rows)?|grid-auto-(?:columns|rows))$/u.test(
      property,
    ) &&
    [...bare(value).matchAll(/(?<![\w.-])([\d.]+)(px|rem)(?![\w-])/gu)].some(([, length, unit]) =>
      MEASURES.includes(`${Number(length) * (unit === 'rem' ? 16 : 1)}px`),
    ),
);

// The rules, what each lets through, and a stylesheet that breaks it: [file, stylesheet].

const RULES: { rule: string; check: Check; bad: [file: string, css: string][]; good: [file: string, css: string][] }[] =
  [
    {
      rule: 'colors are variables, mixes of them, transparent, currentColor or inherit',
      check: typesColor,
      bad: [
        ['src/theme/base.css', '.a { color: #123456; }'],
        ['src/theme/base.css', '.a { background: rgb(0 0 0 / 25%); }'],
        ['src/theme/base.css', '.a { border: 1px solid white; }'],
        ['src/theme/base.css', '.a { color: color-mix(in srgb, var(--bf-text) 10%, black); }'],
        ['src/theme/base.css', '.a { color: var(--other); }'],
        ['src/theme/base.css', '.a { color: initial; }'],
        ['src/theme/base.css', '.a { --calendar-color-blue: #123456; }'],
        ['src/theme/theme.css', ':root { --app-card: #123456; }'],
        ['src/theme/notes.css', '.note-pdf-page { color: #ffffff; }'],
      ],
      good: [
        ['src/theme/base.css', '.a { color: var(--bf-text); background: none; border-color: transparent; }'],
        ['src/theme/base.css', '.a { background: color-mix(in srgb, var(--calendar-entry-color) 14%, transparent); }'],
        ['src/theme/base.css', '.red { fill: currentColor; content: "red #123456"; white-space: nowrap; }'],
        ['src/theme/theme.css', ":root[data-theme='dark'] { --calendar-color-blue: #7fb2f0; }"],
        ['src/theme/notes.css', '.note-pdf-page { background: #fff; }'],
      ],
    },
    {
      rule: 'type is set by role, in the fonts of Bifrost',
      check: typesFont,
      bad: [
        ['src/theme/base.css', '.a { font-family: monospace; }'],
        ['src/theme/base.css', '.a { font: 400 15px / 22px var(--bf-font-sans); }'],
        // A role without its tracking, one with another's height, and the mono role in the other family.
        [
          'src/theme/base.css',
          '.a { font: var(--bf-type-body-weight) var(--bf-type-body-size) / var(--bf-type-body-height) var(--bf-font-sans); }',
        ],
        [
          'src/theme/base.css',
          '.a { font: var(--bf-type-body-weight) var(--bf-type-body-size) / var(--bf-type-small-height) var(--bf-font-sans); letter-spacing: var(--bf-type-body-tracking); }',
        ],
        [
          'src/theme/base.css',
          '.a { font: var(--bf-type-mono-weight) var(--bf-type-mono-size) / var(--bf-type-mono-height) var(--bf-font-sans); letter-spacing: var(--bf-type-mono-tracking); }',
        ],
        ['src/theme/base.css', '.a { font-size: 1.4em; }'],
        ['src/theme/notes.css', '.a { font-size: 1.4rem; }'],
        ['src/theme/base.css', '.a { font-weight: 600; }'],
        ['src/theme/base.css', '.a { line-height: 1.5; }'],
        ['src/theme/base.css', '.a { letter-spacing: 0.07em; }'],
        ['src/theme/base.css', '.a { text-transform: uppercase; }'],
      ],
      good: [
        ['src/theme/base.css', '.a { font: inherit; letter-spacing: inherit; font-family: var(--bf-font-mono); }'],
        [
          'src/theme/base.css',
          '.a { font: var(--bf-type-nav-label-weight) var(--bf-type-nav-label-size) / var(--bf-type-nav-label-height) var(--bf-font-sans); letter-spacing: var(--bf-type-nav-label-tracking); }',
        ],
        [
          'src/theme/base.css',
          'h1 { font: var(--bf-type-display-weight) var(--bf-type-display-size-medium) / var(--bf-type-display-height-medium) var(--bf-font-sans); letter-spacing: var(--bf-type-display-tracking); }',
        ],
        ['src/theme/base.css', '.a { font-size: var(--bf-type-small-size); }'],
        ['src/theme/notes.css', '.a { font-size: 1.4em; line-height: 1.3; }'],
      ],
    },
    {
      rule: "gaps, paddings and margins are Bifrost's spaces and sizes",
      check: typesSpace,
      bad: [
        ['src/theme/base.css', '.a { gap: 1rem; }'],
        ['src/theme/base.css', '.a { padding-inline: 16px; }'],
        ['src/theme/base.css', '.a { margin: 0 0.5em; }'],
        ['src/theme/base.css', '.a { padding: calc(var(--bf-space-8) + 3px); }'],
        ['src/theme/base.css', '.a { padding: var(--bf-radius-card); }'],
        ['src/theme/base.css', '.a { margin: -4; }'],
      ],
      good: [
        ['src/theme/base.css', '.a { gap: var(--bf-space-8) var(--app-rail); margin: 0 auto; padding: 5%; }'],
        ['src/theme/base.css', '.a { margin-left: calc(-1 * var(--bf-space-8)); }'],
        ['src/theme/base.css', '.a { padding-top: max(var(--bf-space-12), env(safe-area-inset-top, 0px)); }'],
        ['src/theme/notes.css', '.a { margin: 0.5em 0; }'],
      ],
    },
    {
      rule: "corners are Bifrost's radii",
      check: typesRadius,
      bad: [
        ['src/theme/base.css', '.a { border-radius: 0.5rem; }'],
        ['src/theme/base.css', '.a { border-top-left-radius: 8px; }'],
      ],
      good: [
        ['src/theme/base.css', '.a { border-radius: var(--bf-radius-dialog) var(--bf-radius-dialog) 0 0; }'],
        ['src/theme/base.css', '.a { border-radius: 0 50% 50% 0; }'],
      ],
    },
    {
      rule: "shadows are Bifrost's two and the scrim",
      check: typesShadow,
      bad: [
        ['src/theme/base.css', '.a { box-shadow: 0 1px 2px var(--bf-border); }'],
        ['src/theme/base.css', '.a { box-shadow: 0 0 0 100vmax var(--app-scrim), var(--bf-shadow-1); }'],
      ],
      good: [
        ['src/theme/base.css', '.a { box-shadow: none; } .b { box-shadow: var(--bf-shadow-1); }'],
        ['src/theme/base.css', '.a { box-shadow: var(--bf-shadow-2), 0 0 0 100vmax var(--app-scrim); }'],
        ['src/theme/base.css', '.a { box-shadow: 0 0 0 100vmax var(--app-scrim); }'],
      ],
    },
    {
      rule: "motion takes Bifrost's durations and its easing",
      check: typesMotion,
      bad: [
        ['src/theme/base.css', '.a { transition: color 120ms var(--bf-ease); }'],
        ['src/theme/base.css', '.a { transition: color var(--bf-motion-fast) ease-in; }'],
        ['src/theme/base.css', '.a { transition: color var(--bf-motion-fast); }'],
        ['src/theme/base.css', '.a { transition-duration: 0.2s; }'],
        ['src/theme/base.css', '.a { transition-timing-function: cubic-bezier(0, 0, 1, 1); }'],
        ['src/theme/base.css', '.a { animation-duration: var(--slow); }'],
      ],
      good: [
        [
          'src/theme/base.css',
          '.a { transition: color var(--bf-motion-fast) var(--bf-ease), opacity var(--bf-motion-base) var(--bf-ease); }',
        ],
        ['src/theme/base.css', '.a { transition: none; animation-duration: 0s; }'],
        [
          'src/theme/base.css',
          '.a { transition: color var(--bf-motion-fast); transition-timing-function: var(--bf-ease); }',
        ],
      ],
    },
    {
      rule: "layers are the app's ladder",
      check: typesLayer,
      bad: [['src/theme/base.css', '.a { z-index: 20; }']],
      good: [['src/theme/base.css', '.a { z-index: var(--app-z-dialog); }']],
    },
    {
      rule: '!important only stops motion and hides what of Excalidraw leads outside',
      check: forces,
      bad: [
        ['src/theme/base.css', '.a { color: var(--bf-text) !important; }'],
        [
          'src/theme/shell.css',
          '@media (prefers-reduced-motion: reduce) { * { transition-duration: 0s !important; } }',
        ],
        ['src/drawings/drawing-canvas.css', '.a { color: inherit !important; }'],
      ],
      good: [
        ['src/theme/base.css', '@media (prefers-reduced-motion: reduce) { * { transition-duration: 0s !important; } }'],
        ['src/drawings/drawing-canvas.css', '.a { display: none !important; }'],
      ],
    },
    {
      rule: "a media query is one of Bifrost's widths, a coarse pointer, less motion or a dark system",
      check: typesBreakpoint,
      bad: [
        ['src/theme/base.css', '@media (width < 40rem) { .a { gap: 0; } }'],
        ['src/theme/base.css', '@media (max-width: 600px) { .a { gap: 0; } }'],
        ['src/theme/base.css', '@media (width >= 600px) and (hover: hover) { .a { gap: 0; } }'],
      ],
      good: [
        ['src/theme/base.css', '@media (600px <= width < 1024px) and (pointer: coarse) { .a { gap: 0; } }'],
        ['src/theme/base.css', '@media (width >= 1440px) { .a { gap: 0; } }'],
      ],
    },
    {
      rule: 'a border is a line of 1px, but for the marks',
      check: typesBorder,
      bad: [
        ['src/theme/base.css', '.a { border: 2px solid var(--bf-border); }'],
        ['src/theme/base.css', '.a { border-left: 3px solid var(--bf-border); }'],
        ['src/theme/base.css', '.a { border-bottom-width: thick; }'],
        ['src/theme/base.css', '.a { border: solid var(--bf-border); }'],
        ['src/theme/base.css', '.a { border-width: var(--bf-size-focus-ring); }'],
        ['src/theme/calendar.css', '.calendar-entry { border-top: 3px solid var(--bf-border); }'],
      ],
      good: [
        ['src/theme/base.css', '.a { border: 1px dashed var(--bf-border); border-top: 0; border-bottom: none; }'],
        ['src/theme/calendar.css', '.calendar-entry { border-left: 3px solid var(--calendar-entry-color); }'],
        ['src/theme/calendar.css', '.calendar-entry-subscribed-event { border-left-width: 4px; }'],
        ['src/theme/notes.css', '.note-read blockquote { border-left: 3px solid var(--bf-border); }'],
      ],
    },
    {
      rule: "a width or a height Bifrost has is Bifrost's",
      check: typesMeasure,
      bad: [
        ['src/theme/base.css', '.a { min-height: 44px; }'],
        ['src/theme/base.css', '.a { max-width: 60rem; }'],
        ['src/theme/base.css', '.a { grid-template-columns: 272px 1fr; }'],
      ],
      good: [
        ['src/theme/base.css', '.a { min-height: var(--bf-size-control); width: 44%; height: 100%; }'],
        ['src/theme/base.css', '.a { grid-template-columns: 3.5rem minmax(0, 1fr); }'],
      ],
    },
  ];

/** The app's TypeScript files under `folders`, by path under `apps/app`, but for the built copies of the journeys. */
function sources(...folders: string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(join(APP, folder), { recursive: true, encoding: 'utf8' })
      .map((name) => `${folder}/${name}`)
      .filter((file) => /\.tsx?$/u.test(file) && !file.startsWith('e2e/.build/'))
      .sort(),
  );
}

const read = (file: string) => readFileSync(join(APP, file), 'utf8');

describe("the app's stylesheets", () => {
  const moved = appStylesheets().filter(({ file }) => !PENDING_FILES.includes(basename(file)));

  it.each(RULES)('given the stylesheets, when read, then $rule', ({ check }) => {
    // Act
    const faults = moved.flatMap(({ file, css }) => check(file, css));

    // Assert
    expect(faults).toEqual([]);
  });

  it("given the stylesheets, when their Bifrost variables are read, then each exists in Bifrost's files", () => {
    // Act
    const unknown = appStylesheets().flatMap(({ file, css }) => unknownTokens(file, css));

    // Assert
    expect(unknown).toEqual([]);
  });

  it("given the entry stylesheet, when read, then it imports Bifrost's fonts, tokens and Mosaic's accent, in that order, before anything else", () => {
    // Act
    const css = read('src/theme/theme.css');

    // Assert
    expect(css.split('\n').slice(0, 3)).toEqual([
      "@import 'bifrost-tokens/fonts.css';",
      "@import 'bifrost-tokens/bifrost.css';",
      "@import 'bifrost-tokens/accent-mosaic.css';",
    ]);
  });
});

describe("the app's code", () => {
  it('given the code, when its texts are read, then none types a color', () => {
    // Arrange
    const files = sources('src').filter((file) => !/\.test\.tsx?$/u.test(file) && !TYPED_COLOR_SOURCES.includes(file));

    // Act
    const faults = files.flatMap((file) => typedColors(file, read(file)));

    // Assert
    expect(faults).toEqual([]);
  });

  it("given the stylesheets and the code, when read, then the old variables' names are gone", () => {
    // Arrange
    const files = [...appStylesheets().map(({ file }) => file), ...sources('src', 'scripts', 'e2e')].filter(
      (file) => file !== 'src/theme/tokens-only.test.ts' && !PENDING_OLD_NAMES.includes(file),
    );

    // Act
    const faults = files.flatMap((file) => oldNames(file, read(file)));

    // Assert
    expect(faults).toEqual([]);
  });
});

// The guard itself, on small stylesheets and sources: a rule that never refuses anything would pass above.
describe('the guard', () => {
  it.each(RULES.flatMap(({ rule, check, bad }) => bad.map(([file, css]) => ({ rule, check, file, css }))))(
    'given a rule that types a color, or another value it should not ($css in $file), when the guard reads it, then it is refused: $rule',
    ({ check, file, css }) => {
      // Act
      const faults = check(file, css);

      // Assert
      expect(faults).toHaveLength(1);
      expect(faults[0]).toContain(file);
    },
  );

  it.each(RULES.flatMap(({ rule, check, good }) => good.map(([file, css]) => ({ rule, check, file, css }))))(
    'given $css in $file, when the guard reads it, then it is let through: $rule',
    ({ check, file, css }) => {
      // Act
      const faults = check(file, css);

      // Assert
      expect(faults).toEqual([]);
    },
  );

  it('given a variable Bifrost does not have, when the guard reads it, then it is refused', () => {
    // Act
    const faults = unknownTokens('a.css', '.a { color: var(--bf-text); gap: calc(2 * var(--bf-space-9)); }');

    // Assert
    expect(faults).toEqual(['a.css: --bf-space-9']);
  });

  it('given an old variable in a comment or a rule, when the guard reads it, then it is refused', () => {
    // Act
    const faults = oldNames(
      'a.css',
      '/* --mosaic-text */ .a { color: var(--mosaic-accent); gap: var(--mosaic-text-x); }',
    );

    // Assert
    expect(faults).toEqual(['a.css: --mosaic-text', 'a.css: --mosaic-accent']);
  });

  it('given code that types colors, when the guard reads it, then each is refused with its line', () => {
    // Arrange
    const code = [
      '// #123456 in a comment',
      "const a = '#123456';",
      'const b = `1px solid rgb(0 0 0 / ${alpha})`;',
      'const c = <path fill="black" stroke="currentColor" />;',
      "const d = { backgroundColor: 'white', color: 'var(--bf-text)' };",
      'const e = <p title="black">#123456 {\'blue\'}</p>;',
    ].join('\n');

    // Act
    const faults = typedColors('a.tsx', code);

    // Assert
    expect(faults).toEqual([
      "a.tsx:2: '#123456'",
      'a.tsx:3: `1px solid rgb(0 0 0 / ${',
      'a.tsx:4: "black"',
      "a.tsx:5: 'white'",
    ]);
  });
});
