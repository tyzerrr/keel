import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type CssDeclaration = {
  readonly property: string;
  readonly value: string;
};

type CssRule = {
  readonly selectors: readonly string[];
  readonly declarations: readonly CssDeclaration[];
};

type AnalyzedCss = {
  readonly rules: readonly CssRule[];
  readonly syntaxErrors: readonly string[];
};

type ComponentSourceFile = {
  readonly fileName: string;
  readonly content: string;
};

type CssParseState = {
  readonly mode: 'top' | 'block';
  readonly nestedDepth: number;
  readonly buffer: string;
  readonly currentSelectors: readonly string[];
  readonly rules: readonly CssRule[];
  readonly errors: readonly string[];
};

type SplitState = {
  readonly parenDepth: number;
  readonly current: string;
  readonly parts: readonly string[];
};

const uiSrcDir = import.meta.dirname;
const readStylesCss = (): string => readFileSync(resolve(uiSrcDir, './styles.css'), 'utf8');

const readUiSrcFiles = (): readonly ComponentSourceFile[] =>
  readdirSync(uiSrcDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .toSorted()
    .map((fileName) => ({
      fileName,
      content: readFileSync(join(uiSrcDir, fileName), 'utf8'),
    }));

const SPLIT_TOKEN_PATTERN =
  /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[(),;]|[^\\"'(),;]+|./g;

const splitOutsideParensAndQuotes = (input: string, separator: ',' | ';'): readonly string[] => {
  const initialState: SplitState = { parenDepth: 0, current: '', parts: [] };
  const finalState = Array.from(input.matchAll(SPLIT_TOKEN_PATTERN), (match) => match[0]).reduce(
    (state, token): SplitState => {
      if (token === '(') {
        return {
          ...state,
          parenDepth: state.parenDepth + 1,
          current: `${state.current}${token}`,
        };
      }
      if (token === ')') {
        return {
          ...state,
          parenDepth: Math.max(0, state.parenDepth - 1),
          current: `${state.current}${token}`,
        };
      }
      if (token === separator && state.parenDepth === 0) {
        return {
          ...state,
          current: '',
          parts: [...state.parts, state.current],
        };
      }
      return {
        ...state,
        current: `${state.current}${token}`,
      };
    },
    initialState,
  );
  return [...finalState.parts, finalState.current];
};

const extractDeclarations = (
  body: string,
): { readonly declarations: readonly CssDeclaration[]; readonly errors: readonly string[] } => {
  const entries = splitOutsideParensAndQuotes(body, ';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.reduce<{
    readonly declarations: readonly CssDeclaration[];
    readonly errors: readonly string[];
  }>(
    (acc, entry) => {
      const colonIndex = entry.indexOf(':');
      if (colonIndex <= 0) {
        return {
          ...acc,
          errors: [...acc.errors, `不正な CSS 宣言（コロン欠落またはプロパティ名空）: ${entry}`],
        };
      }
      return {
        ...acc,
        declarations: [
          ...acc.declarations,
          {
            property: entry.slice(0, colonIndex).trim().toLowerCase(),
            value: entry.slice(colonIndex + 1).trim(),
          },
        ],
      };
    },
    { declarations: [], errors: [] },
  );
};

const CSS_TOKEN_PATTERN =
  /(\/\*[\s\S]*?\*\/)|(\/\*[\s\S]*$)|(\*\/)|("(?:\\[\s\S]|[^"\\\n])*")|('(?:\\[\s\S]|[^'\\\n])*')|(["'])|([{}@;])|([^/*"'{}@;]+|\/(?!\*)|\*(?!\/))/g;

const analyzeFlatCss = (css: string): AnalyzedCss => {
  const initialState: CssParseState = {
    mode: 'top',
    nestedDepth: 0,
    buffer: '',
    currentSelectors: [],
    rules: [],
    errors: [],
  };

  const finalState = Array.from(css.matchAll(CSS_TOKEN_PATTERN)).reduce(
    (state, match): CssParseState => {
      const comment = match[1];
      const unclosedComment = match[2];
      const strayCommentEnd = match[3];
      const quotedString = match[4] ?? match[5];
      const unclosedQuote = match[6];
      const punctuator = match[7];
      const text = match[8];

      if (comment !== undefined) {
        return { ...state, buffer: `${state.buffer} ` };
      }
      if (unclosedComment !== undefined) {
        return {
          ...state,
          errors: [...state.errors, '閉じられていない CSS コメント (/*) があります'],
        };
      }
      if (strayCommentEnd !== undefined) {
        return {
          ...state,
          errors: [...state.errors, '対応する /* のない */ があります'],
        };
      }
      if (unclosedQuote !== undefined) {
        return {
          ...state,
          errors: [...state.errors, '閉じられていない CSS 文字列リテラルがあります'],
        };
      }
      if (quotedString !== undefined) {
        return { ...state, buffer: `${state.buffer}${quotedString}` };
      }
      if (text !== undefined) {
        return { ...state, buffer: `${state.buffer}${text}` };
      }
      if (punctuator === '@') {
        if (state.mode === 'top') {
          return {
            ...state,
            errors: [
              ...state.errors,
              '@ ルール（@media / @layer / @import 等）はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
            ],
          };
        }
        return { ...state, buffer: `${state.buffer}@` };
      }
      if (punctuator === ';') {
        if (state.mode === 'top') {
          return {
            ...state,
            errors: [
              ...state.errors,
              'トップレベルのセミコロン（@import 等のステートメント）はフラット CSS の前提外です',
            ],
          };
        }
        return { ...state, buffer: `${state.buffer};` };
      }
      if (punctuator === '{') {
        if (state.mode === 'block') {
          return {
            ...state,
            nestedDepth: state.nestedDepth + 1,
            errors: [
              ...state.errors,
              '入れ子になった CSS ブロック ({ ... }) はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
            ],
          };
        }
        const selectors = splitOutsideParensAndQuotes(state.buffer, ',')
          .map((selector) => selector.trim())
          .filter((selector) => selector.length > 0);
        const nextErrors =
          selectors.length === 0
            ? [...state.errors, 'セレクタが空の CSS ブロックがあります']
            : state.errors;
        return {
          ...state,
          mode: 'block',
          nestedDepth: 0,
          buffer: '',
          currentSelectors: selectors,
          errors: nextErrors,
        };
      }
      if (punctuator === '}') {
        if (state.mode === 'top') {
          return {
            ...state,
            errors: [...state.errors, '対応する { のない } があります'],
          };
        }
        if (state.nestedDepth > 0) {
          return {
            ...state,
            nestedDepth: state.nestedDepth - 1,
          };
        }
        const extracted = extractDeclarations(state.buffer);
        return {
          ...state,
          mode: 'top',
          nestedDepth: 0,
          buffer: '',
          currentSelectors: [],
          rules: [
            ...state.rules,
            {
              selectors: state.currentSelectors,
              declarations: extracted.declarations,
            },
          ],
          errors: [...state.errors, ...extracted.errors],
        };
      }
      return state;
    },
    initialState,
  );

  const trailingErrors = [
    ...(finalState.mode === 'block' ? ['閉じられていない CSS ブロック ({) があります'] : []),
    ...(finalState.mode === 'top' && finalState.buffer.trim().length > 0
      ? ['ブロック ({ ... }) に属さない CSS トークンが残っています']
      : []),
  ];

  return {
    rules: finalState.rules,
    syntaxErrors: [...finalState.errors, ...trailingErrors],
  };
};

const stripQuotedStrings = (input: string): string =>
  input.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, '""');

const stripParenthesizedArgs = (input: string): string => {
  const next = input.replace(/\([^()]*\)/g, '');
  return next === input ? next : stripParenthesizedArgs(next);
};

const stripNotPseudoClasses = (selector: string): string => {
  const lower = selector.toLowerCase();
  const startIndex = lower.indexOf(':not(');
  if (startIndex === -1) {
    return selector;
  }
  const rest = selector.slice(startIndex + ':not('.length);
  const scanResult = Array.from(rest).reduce<{
    readonly depth: number;
    readonly endOffset: number;
  }>(
    (acc, ch, index) => {
      if (acc.endOffset !== -1) {
        return acc;
      }
      if (ch === '(') {
        return { ...acc, depth: acc.depth + 1 };
      }
      if (ch === ')') {
        return acc.depth === 1
          ? { depth: 0, endOffset: index + 1 }
          : { ...acc, depth: acc.depth - 1 };
      }
      return acc;
    },
    { depth: 1, endOffset: -1 },
  );
  if (scanResult.endOffset === -1) {
    return selector;
  }
  const stripped = `${selector.slice(0, startIndex)}${rest.slice(scanResult.endOffset)}`;
  return stripNotPseudoClasses(stripped);
};

const OUTLINE_PROPERTY_PATTERN = /^outline(?:-(?:color|offset|style|width))?$/;
const FOCUS_VISIBLE_PATTERN = /(?<!:):focus-visible(?![A-Za-z0-9_-])/i;
const ZERO_CSS_LENGTH_PATTERN = /^(?:0+(?:\.0+)?|\.0+)(?:[a-z%]+)?$/i;

const hasFocusVisibleCondition = (selector: string): boolean =>
  FOCUS_VISIBLE_PATTERN.test(stripQuotedStrings(selector));

const isPositiveFocusVisibleSelector = (selector: string): boolean =>
  FOCUS_VISIBLE_PATTERN.test(stripNotPseudoClasses(stripQuotedStrings(selector)));

const isSuppressingOutlineDeclaration = (declaration: CssDeclaration): boolean => {
  const normalizedValue = stripParenthesizedArgs(
    declaration.value
      .trim()
      .toLowerCase()
      .replace(/\s*!important\s*$/i, ''),
  ).trim();
  if (declaration.property === 'outline') {
    const tokens = normalizedValue.split(/\s+/).filter((token) => token.length > 0);
    return tokens.some((token) => token === 'none' || ZERO_CSS_LENGTH_PATTERN.test(token));
  }
  if (declaration.property === 'outline-style') {
    return normalizedValue === 'none';
  }
  if (declaration.property === 'outline-width') {
    return ZERO_CSS_LENGTH_PATTERN.test(normalizedValue);
  }
  return false;
};

const checkOutlineRules = (css: string): readonly string[] => {
  const analyzed = analyzeFlatCss(css);
  if (analyzed.syntaxErrors.length > 0) {
    return analyzed.syntaxErrors;
  }

  return analyzed.rules.flatMap((rule) => {
    const outlineDeclarations = rule.declarations.filter((declaration) =>
      OUTLINE_PROPERTY_PATTERN.test(declaration.property),
    );
    if (outlineDeclarations.length === 0) {
      return [];
    }

    const unconditionalViolations = rule.selectors
      .filter((selector) => !hasFocusVisibleCondition(selector))
      .map(
        (selector) =>
          `${selector} の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください`,
      );

    const suppressingDeclarations = outlineDeclarations.filter(isSuppressingOutlineDeclaration);
    const suppressionViolations =
      suppressingDeclarations.length === 0
        ? []
        : rule.selectors
            .filter(isPositiveFocusVisibleSelector)
            .flatMap((selector) =>
              suppressingDeclarations.map(
                (declaration) =>
                  `${selector} で ${declaration.property}: ${declaration.value} を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください`,
              ),
            );

    return [...unconditionalViolations, ...suppressionViolations];
  });
};

const DEFINED_KEEL_CLASS_PATTERN = /(?<![A-Za-z0-9_-])\.(keel-[A-Za-z0-9_-]+)/g;

const extractDefinedKeelClasses = (rules: readonly CssRule[]): ReadonlySet<string> =>
  new Set(
    rules.flatMap((rule) =>
      rule.selectors.flatMap((selector) => {
        const sanitized = stripNotPseudoClasses(stripQuotedStrings(selector));
        return Array.from(
          sanitized.matchAll(DEFINED_KEEL_CLASS_PATTERN),
          (match) => match[1] ?? '',
        );
      }),
    ),
  );

const KEEL_CLASS_IN_SOURCE_PATTERN = /(?<![A-Za-z0-9_-])keel-[A-Za-z0-9_-]+/g;
const INTERPOLATION_FRAGMENT_END_PATTERN = /(?:--|__)$/;

const isComponentTsxFile = (fileName: string): boolean =>
  fileName.endsWith('.tsx') && !fileName.endsWith('.test.tsx') && !fileName.endsWith('.spec.tsx');

const extractTargetBemClasses = (source: string): readonly string[] => {
  const tokens = Array.from(source.matchAll(KEEL_CLASS_IN_SOURCE_PATTERN), (match) => match[0])
    .filter((token) => !INTERPOLATION_FRAGMENT_END_PATTERN.test(token))
    .filter((token) => token.includes('__') || token.includes('--'));

  return [...new Set(tokens)].toSorted();
};

const checkBemClassDefinitions = (
  css: string,
  files: readonly ComponentSourceFile[],
): readonly string[] => {
  const analyzed = analyzeFlatCss(css);
  if (analyzed.syntaxErrors.length > 0) {
    return analyzed.syntaxErrors;
  }

  const definedClasses = extractDefinedKeelClasses(analyzed.rules);
  const componentFiles = files
    .filter((file) => isComponentTsxFile(file.fileName))
    .toSorted((a, b) => a.fileName.localeCompare(b.fileName));

  return componentFiles.flatMap((file) =>
    extractTargetBemClasses(file.content)
      .filter((className) => !definedClasses.has(className))
      .map(
        (className) =>
          `${className} は ${file.fileName} で使われていますが styles.css に定義がありません。styles.css にスタイルを追加するか、未使用のクラスを部品から削除してください`,
      ),
  );
};

const findDeclarationValues = (
  rules: readonly CssRule[],
  selector: string,
  propertyPattern: RegExp,
): readonly string[] =>
  rules
    .filter((rule) => rule.selectors.includes(selector))
    .flatMap((rule) => rule.declarations)
    .filter((declaration) => propertyPattern.test(declaration.property))
    .map((declaration) => `${declaration.property}: ${declaration.value}`);

const VIEWPORT_MAX_HEIGHT_PATTERN = /^max-height: calc\(100d?vh - (\d+)px\)$/;
const UNIFORM_PX_PADDING_PATTERN = /^padding: (\d+)px$/;

describe('styles.css', () => {
  describe('フラット CSS の前提検査', () => {
    it.each<readonly [string, string, readonly string[]]>([
      [
        'CSS ネスト（入れ子ブロック）',
        '.keel-btn { color: red; &:hover { outline: none; } }',
        [
          '入れ子になった CSS ブロック ({ ... }) はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
        ],
      ],
      [
        '@media ルール',
        '@media (min-width: 640px) { .keel-btn { color: red; } }',
        [
          '@ ルール（@media / @layer / @import 等）はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
          '入れ子になった CSS ブロック ({ ... }) はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
        ],
      ],
      [
        '@layer ルール',
        '@layer base { .keel-btn { color: red; } }',
        [
          '@ ルール（@media / @layer / @import 等）はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
          '入れ子になった CSS ブロック ({ ... }) はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
        ],
      ],
      [
        '@import ステートメント',
        '@import "./other.css";\n.keel-btn { color: red; }',
        [
          '@ ルール（@media / @layer / @import 等）はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
          'トップレベルのセミコロン（@import 等のステートメント）はフラット CSS の前提外です',
        ],
      ],
      [
        '@font-face ルール',
        '@font-face { font-family: x; }',
        [
          '@ ルール（@media / @layer / @import 等）はフラット CSS の前提外です。styles.test.ts のパーサを拡張してください',
        ],
      ],
      [
        '閉じられていない { ブロック',
        '.keel-btn { color: red;',
        ['閉じられていない CSS ブロック ({) があります'],
      ],
      ['対応する { のない }', '.keel-btn { color: red; } }', ['対応する { のない } があります']],
      [
        '閉じられていない /* コメント',
        '.keel-btn { color: red; } /* unclosed',
        ['閉じられていない CSS コメント (/*) があります'],
      ],
      [
        '対応する /* のない */',
        '.keel-btn { color: red; } */',
        ['対応する /* のない */ があります'],
      ],
      [
        '閉じられていない文字列リテラル',
        '.keel-btn::after { content: "unclosed; }',
        ['閉じられていない CSS 文字列リテラルがあります'],
      ],
      [
        'ブロックに属さない末尾トークン',
        '.keel-btn { color: red; } .orphan',
        ['ブロック ({ ... }) に属さない CSS トークンが残っています'],
      ],
      ['空のセレクタ', '{ color: red; }', ['セレクタが空の CSS ブロックがあります']],
      [
        'コロンのない宣言',
        '.keel-btn { invalid-declaration; }',
        ['不正な CSS 宣言（コロン欠落またはプロパティ名空）: invalid-declaration'],
      ],
    ])('%s を黙って読み飛ばさずエラーとして検出する', (_label, css, expectedErrors) => {
      expect(analyzeFlatCss(css).syntaxErrors).toEqual(expectedErrors);
      expect(checkOutlineRules(css)).toEqual(expectedErrors);
      expect(checkBemClassDefinitions(css, [])).toEqual(expectedErrors);
    });

    it('コメントと文字列内の記号・括弧付きセレクタを含むフラット CSS を正しく解釈する', () => {
      const css = [
        '/* .keel-commented__only { outline: none; } */',
        '.keel-btn::after { content: "};"; }',
        '.keel-a:is(.keel-b, .keel-c) { color: red; }',
      ].join('\n');

      const analyzed = analyzeFlatCss(css);
      expect(analyzed.syntaxErrors).toEqual([]);
      expect(analyzed.rules).toHaveLength(2);
      expect(analyzed.rules[1]?.selectors).toEqual(['.keel-a:is(.keel-b, .keel-c)']);
    });
  });

  describe('R1: outline のフォーカスリング保護', () => {
    it.each([
      [
        '条件なしの outline 指定',
        '.keel-checkbox__input--error { outline: 1px solid var(--keel-danger); }',
        '.keel-checkbox__input--error の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        '条件なしの outline: none',
        '.keel-btn { outline: none; }',
        '.keel-btn の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        '条件なしの outline-width',
        '.keel-btn { outline-width: 2px; }',
        '.keel-btn の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        'カンマ区切りセレクタの片方に :focus-visible がない',
        '.keel-btn:focus-visible, .keel-link { outline: 2px solid var(--keel-primary); }',
        '.keel-link の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        '属性セレクタの文字列に :focus-visible を偽装',
        '.keel-btn[data-state=":focus-visible"] { outline: none; }',
        '.keel-btn[data-state=":focus-visible"] の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        '擬似要素 ::focus-visible の偽装',
        '.keel-btn::focus-visible { outline: none; }',
        '.keel-btn::focus-visible の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        '前方一致 :focus-visible-extra の偽装',
        '.keel-btn:focus-visible-extra { outline: none; }',
        '.keel-btn:focus-visible-extra の outline はフォーカスリングを上書きします。:focus-visible または :not(:focus-visible) で条件を付けるか、border-color を使ってください',
      ],
      [
        ':focus-visible で outline: none を指定',
        '.keel-btn:focus-visible { outline: none; }',
        '.keel-btn:focus-visible で outline: none を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline: 0 を指定',
        '.keel-btn:focus-visible { outline: 0; }',
        '.keel-btn:focus-visible で outline: 0 を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline: 0px を指定',
        '.keel-btn:focus-visible { outline: 0px; }',
        '.keel-btn:focus-visible で outline: 0px を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline: .0px を指定',
        '.keel-btn:focus-visible { outline: .0px solid var(--keel-primary); }',
        '.keel-btn:focus-visible で outline: .0px solid var(--keel-primary) を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline: none !important を指定',
        '.keel-btn:focus-visible { outline: none !important; }',
        '.keel-btn:focus-visible で outline: none !important を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で幅 0 の outline ショートハンドを指定',
        '.keel-btn:focus-visible { outline: 0 solid var(--keel-primary); }',
        '.keel-btn:focus-visible で outline: 0 solid var(--keel-primary) を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline-style: none を指定',
        '.keel-btn:focus-visible { outline-style: none; }',
        '.keel-btn:focus-visible で outline-style: none を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':focus-visible で outline-width: 0 を指定',
        '.keel-btn:focus-visible { outline-width: 0; }',
        '.keel-btn:focus-visible で outline-width: 0 を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
      [
        ':not(:disabled):focus-visible で outline: none を指定',
        '.keel-btn:not(:disabled):focus-visible { outline: none; }',
        '.keel-btn:not(:disabled):focus-visible で outline: none を指定すると :focus-visible のフォーカスリングが消えます。none / 0 は指定せず、可視の outline を維持してください',
      ],
    ])('invalid: %s を違反として検出する', (_label, css, expectedViolation) => {
      expect(checkOutlineRules(css)).toEqual([expectedViolation]);
    });

    it.each([
      [
        ':not(:focus-visible) でのエラー枠 outline',
        '.keel-checkbox__input--error:not(:focus-visible) { outline: 1px solid var(--keel-danger); }',
      ],
      [
        ':focus-visible での可視 outline',
        '.keel-btn:focus-visible { outline: 2px solid var(--keel-primary); }',
      ],
      [
        'border-color によるエラー表示',
        '.keel-field__input--error { border-color: var(--keel-danger); }',
      ],
      [
        ':focus-visible で rgb(0 0 0) と outline-offset: 0 を併用',
        '.keel-btn:focus-visible { outline: 2px solid rgb(0 0 0); outline-offset: 0; }',
      ],
      [
        ':not(:focus-visible) での outline: none',
        '.keel-checkbox__input--error:not(:focus-visible) { outline: none; }',
      ],
      [
        'コメントアウトされた outline: none',
        '/* .keel-btn { outline: none; } */\n.keel-btn { color: red; }',
      ],
    ])('valid: %s は違反 0 件で通る', (_label, css) => {
      expect(checkOutlineRules(css)).toEqual([]);
    });
  });

  describe('R2: 部品が使う BEM クラスの定義漏れ', () => {
    it.each([
      [
        'styles.css に未定義の要素クラスを JSX 属性で使用',
        '.keel-field { display: flex; }',
        [
          {
            fileName: 'sample.tsx',
            content: 'const Sample = () => <div className="keel-checkbox__control" />;',
          },
        ],
        'keel-checkbox__control',
        'sample.tsx',
      ],
      [
        'テンプレートリテラル内の三項演算子にある未定義の修飾子クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              "const Sample = ({ hasError }: { hasError: boolean }) => <input className={`keel-checkbox__input${hasError ? ' keel-checkbox__input--error' : ''}`} />;",
          },
        ],
        'keel-checkbox__input--error',
        'checkbox.tsx',
      ],
      [
        'テンプレートリテラルの補間直前にある未定義の要素クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              "const Sample = ({ className }: { className?: string }) => <div className={`keel-checkbox__nope${className ? ` ${className}` : ''}`} />;",
          },
        ],
        'keel-checkbox__nope',
        'checkbox.tsx',
      ],
      [
        'テンプレートリテラル内のオブジェクトリテラルにある未定義クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              "const Sample = ({ pick }: { pick: (x: Record<string, string>) => string }) => <div className={`keel-checkbox__input ${pick({ a: 'keel-checkbox__nope' })}`} />;",
          },
        ],
        'keel-checkbox__nope',
        'checkbox.tsx',
      ],
      [
        ':not(...) の中にしか登場しないクラスは定義済みとみなさない',
        '.keel-checkbox__input:not(.keel-checkbox__control) { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content: 'const Sample = () => <div className="keel-checkbox__control" />;',
          },
        ],
        'keel-checkbox__control',
        'checkbox.tsx',
      ],
      [
        'CSS コメントの中にしか登場しないクラスは定義済みとみなさない',
        '/* .keel-checkbox__control { display: flex; } */\n.keel-field { display: flex; }',
        [
          {
            fileName: 'checkbox.tsx',
            content: 'const Sample = () => <div className="keel-checkbox__control" />;',
          },
        ],
        'keel-checkbox__control',
        'checkbox.tsx',
      ],
      [
        '引用符を含む正規表現リテラルの後ろにある未定義クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              'const r = /"/;\nconst Sample = () => <div className="keel-checkbox__nope" />;',
          },
        ],
        'keel-checkbox__nope',
        'checkbox.tsx',
      ],
      [
        'JSX 式の直後にアポストロフィがある行の未定義クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              'const Sample = ({ n }: { n: string }) => <p>{n}\'s <b className="keel-checkbox__nope" /></p>;',
          },
        ],
        'keel-checkbox__nope',
        'checkbox.tsx',
      ],
      [
        'ブロックコメントの後ろにある未定義クラス',
        '.keel-checkbox__input { width: 16px; }',
        [
          {
            fileName: 'checkbox.tsx',
            content: '/* note */\nconst Sample = () => <div className="keel-checkbox__nope" />;',
          },
        ],
        'keel-checkbox__nope',
        'checkbox.tsx',
      ],
    ])(
      'invalid: %s を違反として検出する',
      (_label, css, files, expectedClassName, expectedFileName) => {
        const violations = checkBemClassDefinitions(css, files);
        expect(violations).toEqual([
          `${expectedClassName} は ${expectedFileName} で使われていますが styles.css に定義がありません。styles.css にスタイルを追加するか、未使用のクラスを部品から削除してください`,
        ]);
      },
    );

    it('同一ファイル内の重複は 1 件に集約し、複数ファイル・複数クラスを決定的な順序で返す', () => {
      const violations = checkBemClassDefinitions('.keel-field { display: flex; }', [
        {
          fileName: 'z-item.tsx',
          content: 'const Z = () => <div className="keel-z__b keel-z__a keel-z__b" />;',
        },
        {
          fileName: 'a-item.tsx',
          content: 'const A = () => <div className="keel-a__missing" />;',
        },
      ]);

      expect(violations).toEqual([
        'keel-a__missing は a-item.tsx で使われていますが styles.css に定義がありません。styles.css にスタイルを追加するか、未使用のクラスを部品から削除してください',
        'keel-z__a は z-item.tsx で使われていますが styles.css に定義がありません。styles.css にスタイルを追加するか、未使用のクラスを部品から削除してください',
        'keel-z__b は z-item.tsx で使われていますが styles.css に定義がありません。styles.css にスタイルを追加するか、未使用のクラスを部品から削除してください',
      ]);
    });

    it.each([
      [
        'ブロック単独クラスと定義済み BEM クラスの組み合わせ',
        '.keel-checkbox__control { display: inline-flex; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              'const Sample = () => <div className="keel-field keel-checkbox"><div className="keel-checkbox__control" /></div>;',
          },
        ],
      ],
      [
        '補間で作るクラスの断片（末尾 -- や __）は対象外',
        '.keel-btn { cursor: pointer; }',
        [
          {
            fileName: 'button.tsx',
            content:
              'const Sample = ({ variant, part, state }: { variant: string; part: string; state: string }) => <button className={`keel-btn keel-btn--${variant} keel-foo__${part} keel-field__input--${state}`} />;',
          },
        ],
      ],
      [
        'ブロック単独クラス（__ も -- も含まない）は未定義でも対象外',
        '.keel-btn { cursor: pointer; }',
        [
          {
            fileName: 'file-input.tsx',
            content: 'const Sample = () => <div className="keel-field keel-file-input" />;',
          },
        ],
      ],
      [
        '*.test.tsx ファイルは検査対象外',
        '.keel-btn { cursor: pointer; }',
        [
          {
            fileName: 'checkbox.test.tsx',
            content: 'const Sample = () => <div className="keel-checkbox__nope" />;',
          },
        ],
      ],
      [
        '*.spec.tsx と .ts ファイルは検査対象外',
        '.keel-btn { cursor: pointer; }',
        [
          {
            fileName: 'checkbox.spec.tsx',
            content: 'const Sample = () => <div className="keel-checkbox__nope" />;',
          },
          {
            fileName: 'helper.ts',
            content: 'export const cls = "keel-checkbox__nope";',
          },
        ],
      ],
      [
        '結合子セレクタ内のクラス定義と JSX テキストのアポストロフィ・非クラス文字列',
        '.keel-checkbox__input:disabled + .keel-checkbox__label { cursor: not-allowed; }',
        [
          {
            fileName: 'checkbox.tsx',
            content:
              'const Sample = () => <div data-testid="keel.toast-viewport"><p>don\'t break</p><input className="keel-checkbox__input" /><label className="keel-checkbox__label" /></div>;',
          },
        ],
      ],
    ])('valid: %s は違反 0 件で通る', (_label, css, files) => {
      expect(checkBemClassDefinitions(css, files)).toEqual([]);
    });
  });

  it('outline を指定するすべてのセレクタは :focus-visible を含みフォーカスリングを上書きしない', () => {
    const css = readStylesCss();
    const analyzed = analyzeFlatCss(css);
    expect(analyzed.syntaxErrors).toEqual([]);

    const outlineRules = analyzed.rules.filter((rule) =>
      rule.declarations.some((declaration) => OUTLINE_PROPERTY_PATTERN.test(declaration.property)),
    );
    expect(outlineRules.length).toBeGreaterThan(0);
    expect(checkOutlineRules(css)).toEqual([]);
  });

  it('disabled な Checkbox と RadioGroup のラベルに cursor: not-allowed を設定する', () => {
    const analyzed = analyzeFlatCss(readStylesCss());
    expect(analyzed.syntaxErrors).toEqual([]);

    const disabledLabelSelectors = analyzed.rules
      .filter((rule) =>
        rule.declarations.some(
          (declaration) =>
            declaration.property === 'cursor' && /^not-allowed\b/i.test(declaration.value),
        ),
      )
      .flatMap((rule) => rule.selectors);

    expect(disabledLabelSelectors).toContain(
      '.keel-checkbox__input:disabled + .keel-checkbox__label',
    );
    expect(disabledLabelSelectors).toContain(
      '.keel-radio-group__input:disabled + .keel-radio-group__label',
    );
  });

  it('Modal の max-height は上下の padding を足しても画面の高さに収まる', () => {
    const analyzed = analyzeFlatCss(readStylesCss());
    expect(analyzed.syntaxErrors).toEqual([]);

    const maxHeights = findDeclarationValues(analyzed.rules, '.keel-modal', /^max-height$/);
    const paddings = findDeclarationValues(analyzed.rules, '.keel-modal', /^padding/);
    expect(maxHeights).toEqual([expect.stringMatching(VIEWPORT_MAX_HEIGHT_PATTERN)]);
    expect(paddings).toEqual([expect.stringMatching(UNIFORM_PX_PADDING_PATTERN)]);

    const reservedPx = Number(maxHeights[0]?.match(VIEWPORT_MAX_HEIGHT_PATTERN)?.[1]);
    const paddingPx = Number(paddings[0]?.match(UNIFORM_PX_PADDING_PATTERN)?.[1]);
    expect(reservedPx).toBeGreaterThanOrEqual(paddingPx * 2);
  });

  it('Modal は中身が max-height を超えると縦にスクロールできる', () => {
    const analyzed = analyzeFlatCss(readStylesCss());
    expect(analyzed.syntaxErrors).toEqual([]);

    expect(findDeclarationValues(analyzed.rules, '.keel-modal', /^overflow/)).toEqual([
      'overflow-y: auto',
    ]);
  });

  it('FieldGroup の既定スタイルは fieldset の枠線・余白と最小幅を打ち消しエラー・legend クラスを定義する', () => {
    const analyzed = analyzeFlatCss(readStylesCss());
    expect(analyzed.syntaxErrors).toEqual([]);

    expect(findDeclarationValues(analyzed.rules, '.keel-field-group', /^border$/)).toEqual([
      'border: 0',
    ]);
    expect(findDeclarationValues(analyzed.rules, '.keel-field-group', /^padding$/)).toEqual([
      'padding: 0',
    ]);
    expect(findDeclarationValues(analyzed.rules, '.keel-field-group', /^min-inline-size$/)).toEqual(
      ['min-inline-size: 0'],
    );
    expect(
      findDeclarationValues(analyzed.rules, '.keel-field-group--error', /^border-left$/),
    ).toEqual(['border-left: 2px solid var(--keel-danger)']);
    expect(findDeclarationValues(analyzed.rules, '.keel-field-group__legend', /^padding$/)).toEqual(
      ['padding: 0'],
    );
  });

  it('packages/ui/src/*.tsx が使うすべての BEM クラスが styles.css に定義されている', () => {
    const files = readUiSrcFiles();
    const componentFiles = files.filter((file) => isComponentTsxFile(file.fileName));
    expect(componentFiles.length).toBeGreaterThan(0);
    expect(checkBemClassDefinitions(readStylesCss(), files)).toEqual([]);
  });
});
