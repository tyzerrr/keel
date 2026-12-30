import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(presetsDir, '..');

const readJsonFile = (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8'));

describe('フォーマット・型設定プリセット', () => {
  it('package.json が 8a グループの 3 つのプリセットを exports で公開している', () => {
    const expectedExports: readonly [string, string][] = [
      ['./biome.json', './presets/biome.json'],
      ['./oxlint.json', './presets/oxlint.json'],
      ['./tsconfig.base.json', './presets/tsconfig.base.json'],
    ];

    expect(readJsonFile(join(packageDir, 'package.json'))).toMatchObject({
      name: '@keel/config',
      type: 'module',
      exports: Object.fromEntries(expectedExports),
      peerDependencies: {
        typescript: '>=5.7.0',
      },
    });
    for (const [, target] of expectedExports) {
      expect(existsSync(resolve(packageDir, target))).toBe(true);
    }
  });

  it('package.json の typecheck スクリプトが tsconfig.json でプリセットのテストを型検査する', () => {
    expect(readJsonFile(join(packageDir, 'package.json'))).toMatchObject({
      scripts: { typecheck: 'tsc --noEmit' },
    });
    expect(readJsonFile(join(packageDir, 'tsconfig.json'))).toMatchObject({
      extends: '../../tsconfig.base.json',
      compilerOptions: { noEmit: true },
      include: ['presets/**/*.ts', 'test/**/*.ts'],
    });
  });

  it('biome.json が Biome v2 形式でフォーマット設定と除外パターンを定義している', () => {
    const config = readJsonFile(join(presetsDir, 'biome.json'));

    expect(config).toMatchObject({
      $schema: 'https://biomejs.dev/schemas/2.6.11/schema.json',
      formatter: {
        enabled: true,
        indentStyle: 'space',
        indentWidth: 2,
        lineWidth: 100,
      },
      linter: { enabled: false },
      javascript: {
        formatter: {
          quoteStyle: 'single',
          semicolons: 'always',
          trailingCommas: 'all',
        },
      },
      files: {
        includes: [
          '**',
          '!docs',
          '!.keel',
          '!.direnv',
          '!playwright-report',
          '!test-results',
          '!e2e/playwright-report',
          '!e2e/test-results',
          '!apps/*/dist',
          '!packages/*/dist',
          '!apps/web/src/routeTree.gen.ts',
          '!featuremap.json',
          '!pnpm-lock.yaml',
          '!pnpm-workspace.yaml',
          '!**/*.md',
        ],
      },
    });
    expect(config).not.toHaveProperty('files.ignore');
  });

  it('oxlint.json がカテゴリとプラグインを定義し、継承されない ignorePatterns を持たない', () => {
    const config = readJsonFile(join(presetsDir, 'oxlint.json'));

    expect(config).toEqual({
      plugins: ['typescript', 'unicorn', 'oxc', 'react', 'jsx-a11y'],
      categories: {
        correctness: 'error',
        suspicious: 'error',
      },
      rules: {
        'typescript/no-explicit-any': 'error',
        'typescript/no-non-null-assertion': 'error',
        'typescript/no-require-imports': 'error',
        'typescript/explicit-module-boundary-types': 'error',
        'typescript/ban-ts-comment': [
          'error',
          { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true },
        ],
        'react/rules-of-hooks': 'error',
        'react/no-array-index-key': 'error',
        'react/react-in-jsx-scope': 'off',
        'react/jsx-no-constructed-context-values': 'error',
        'react/no-object-type-as-default-prop': 'error',
        'react/no-danger': 'error',
        'react/exhaustive-deps': 'error',
        'react/static-components': 'error',
        'react/no-unstable-nested-components': 'error',
        'react/set-state-in-effect': 'error',
        'react/set-state-in-render': 'error',
        'react/immutability': 'error',
        'react/jsx-key': 'error',
        'react/jsx-no-script-url': 'error',
        'react/purity': 'error',
        'react/refs': 'error',
        'react/no-danger-with-children': 'error',
        'jsx-a11y/prefer-tag-over-role': 'off',
        'jsx-a11y/no-static-element-interactions': 'error',
        'jsx-a11y/click-events-have-key-events': 'error',
        'jsx-a11y/no-noninteractive-element-interactions': 'error',
        'jsx-a11y/interactive-supports-focus': 'error',
        'jsx-a11y/label-has-associated-control': 'error',
        'jsx-a11y/control-has-associated-label': 'error',
        'jsx-a11y/role-has-required-aria-props': 'error',
        'unicorn/no-array-sort': ['error', { allowExpressionStatement: false }],
        'unicorn/no-array-reverse': ['error', { allowExpressionStatement: false }],
        'eslint/no-new-func': 'error',
        'eslint/no-restricted-globals': [
          'error',
          {
            name: 'Function',
            message:
              'Function コンストラクタは文字列をコードとして実行するため禁止です。通常の関数かアロー関数を書いてください。',
          },
        ],
        'eslint/no-restricted-properties': [
          'error',
          {
            object: 'globalThis',
            property: 'Function',
            message:
              'Function コンストラクタは文字列をコードとして実行するため禁止です。通常の関数かアロー関数を書いてください。',
          },
          {
            object: 'window',
            property: 'Function',
            message:
              'Function コンストラクタは文字列をコードとして実行するため禁止です。通常の関数かアロー関数を書いてください。',
          },
          {
            object: 'self',
            property: 'Function',
            message:
              'Function コンストラクタは文字列をコードとして実行するため禁止です。通常の関数かアロー関数を書いてください。',
          },
          {
            object: 'global',
            property: 'Function',
            message:
              'Function コンストラクタは文字列をコードとして実行するため禁止です。通常の関数かアロー関数を書いてください。',
          },
        ],
        'eslint/no-param-reassign': 'error',
        'no-console': 'off',
        'typescript/await-thenable': 'off',
        'typescript/consistent-return': 'off',
        'typescript/consistent-type-exports': 'off',
        'typescript/dot-notation': 'off',
        'typescript/no-array-delete': 'off',
        'typescript/no-base-to-string': 'off',
        'typescript/no-confusing-void-expression': 'off',
        'typescript/no-deprecated': 'off',
        'typescript/no-duplicate-type-constituents': 'off',
        'typescript/no-floating-promises': ['error', { checkThenables: true, ignoreVoid: true }],
        'typescript/no-for-in-array': 'off',
        'typescript/no-generated-empty-object-type': 'off',
        'typescript/no-implied-eval': 'off',
        'typescript/no-meaningless-void-operator': 'off',
        'typescript/no-misused-promises': 'error',
        'typescript/no-misused-spread': 'off',
        'typescript/no-mixed-enums': 'off',
        'typescript/no-redundant-type-constituents': 'off',
        'typescript/no-unnecessary-boolean-literal-compare': 'off',
        'typescript/no-unnecessary-condition': 'off',
        'typescript/no-unnecessary-qualifier': 'off',
        'typescript/no-unnecessary-template-expression': 'off',
        'typescript/no-unnecessary-type-arguments': 'off',
        'typescript/no-unnecessary-type-assertion': 'off',
        'typescript/no-unnecessary-type-conversion': 'off',
        'typescript/no-unnecessary-type-parameters': 'off',
        'typescript/no-unsafe-argument': 'off',
        'typescript/no-unsafe-assignment': 'off',
        'typescript/no-unsafe-call': 'off',
        'typescript/no-unsafe-class-instance-assignment': 'off',
        'typescript/no-unsafe-enum-assignment': 'off',
        'typescript/no-unsafe-enum-comparison': 'off',
        'typescript/no-unsafe-member-access': 'off',
        'typescript/no-unsafe-return': 'off',
        'typescript/no-unsafe-type-assertion': 'off',
        'typescript/no-unsafe-unary-minus': 'off',
        'typescript/no-useless-default-assignment': 'off',
        'typescript/non-nullable-type-assertion-style': 'off',
        'typescript/only-throw-error': 'off',
        'typescript/prefer-find': 'off',
        'typescript/prefer-includes': 'off',
        'typescript/prefer-nullish-coalescing': 'off',
        'typescript/prefer-optional-chain': 'off',
        'typescript/prefer-promise-reject-errors': 'off',
        'typescript/prefer-readonly': 'off',
        'typescript/prefer-readonly-parameter-types': 'off',
        'typescript/prefer-reduce-type-parameter': 'off',
        'typescript/prefer-regexp-exec': 'off',
        'typescript/prefer-return-this-type': 'off',
        'typescript/prefer-string-starts-ends-with': 'off',
        'typescript/promise-function-async': 'off',
        'typescript/related-getter-setter-pairs': 'off',
        'typescript/require-array-sort-compare': 'off',
        'typescript/require-await': 'off',
        'typescript/restrict-plus-operands': 'off',
        'typescript/restrict-template-expressions': 'off',
        'typescript/return-await': 'off',
        'typescript/strict-boolean-expressions': 'off',
        'typescript/strict-void-return': 'off',
        'typescript/switch-exhaustiveness-check': 'off',
        'typescript/unbound-method': 'off',
        'typescript/use-unknown-in-catch-callback-variable': 'off',
      },
      overrides: [
        {
          files: ['**/*.cjs'],
          rules: {
            'typescript/no-require-imports': 'off',
          },
        },
        {
          files: ['**/*.{test,spec}.{ts,tsx,mts,cts}'],
          rules: {
            'no-underscore-dangle': 'off',
          },
        },
      ],
    });
  });

  it('tsconfig.base.json を TypeScript API がエラーなく読み込める', () => {
    const tsconfigPath = join(presetsDir, 'tsconfig.base.json');
    const readResult = ts.readConfigFile(tsconfigPath, (filePath) => ts.sys.readFile(filePath));

    expect(readResult.error).toBeUndefined();

    const parseHost: ts.ParseConfigHost = {
      useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
      readDirectory: () => [join(presetsDir, 'sample.ts')],
      fileExists: (filePath) => ts.sys.fileExists(filePath),
      readFile: (filePath) => ts.sys.readFile(filePath),
    };

    const parsed = ts.parseJsonConfigFileContent(
      readResult.config,
      parseHost,
      presetsDir,
      undefined,
      tsconfigPath,
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.options.target).toBe(ts.ScriptTarget.ES2024);
    expect(parsed.options.module).toBe(ts.ModuleKind.ESNext);
    expect(parsed.options.moduleResolution).toBe(ts.ModuleResolutionKind.Bundler);
    expect(parsed.options.strict).toBe(true);
    expect(parsed.options.noUncheckedIndexedAccess).toBe(true);
    expect(parsed.options.noImplicitOverride).toBe(true);
    expect(parsed.options.exactOptionalPropertyTypes).toBe(true);
    expect(parsed.options.noPropertyAccessFromIndexSignature).toBe(true);
    expect(parsed.options.noFallthroughCasesInSwitch).toBe(true);
    expect(parsed.options.noUncheckedSideEffectImports).toBe(true);
    expect(parsed.options.skipLibCheck).toBe(true);
    expect(parsed.options.esModuleInterop).toBe(true);
    expect(parsed.options.resolveJsonModule).toBe(true);
    expect(parsed.options.isolatedModules).toBe(true);
    expect(parsed.options.rewriteRelativeImportExtensions).toBe(true);
  });
});

describe('oxlint.json プリセットを実バイナリで適用する', () => {
  const oxlintBin = join(packageDir, 'node_modules', '.bin', 'oxlint');
  const consumerIgnorePatterns = [
    '**/dist/**',
    '**/node_modules/**',
    '**/routeTree.gen.ts',
    '**/playwright-report/**',
    '**/test-results/**',
  ];
  const createdWorkspaces: string[] = [];

  const createWorkspace = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'keel-oxlint-'));
    createdWorkspaces.push(dir);
    const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
    mkdirSync(installedPresetsDir, { recursive: true });
    copyFileSync(join(presetsDir, 'oxlint.json'), join(installedPresetsDir, 'oxlint.json'));
    writeFileSync(
      join(dir, 'oxlint.json'),
      JSON.stringify({
        extends: ['./node_modules/@keel/config/presets/oxlint.json'],
        ignorePatterns: consumerIgnorePatterns,
      }),
    );
    return dir;
  };

  const writeSource = (dir: string, path: string, source: string): string => {
    const filePath = join(dir, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, source);
    return path;
  };

  const runOxlint = (dir: string, paths: readonly string[]) =>
    spawnSync(oxlintBin, ['-c', 'oxlint.json', '-f', 'json', '--deny-warnings', ...paths], {
      cwd: dir,
      encoding: 'utf8',
    });

  const parseReport = (stdout: string): unknown => JSON.parse(stdout);

  afterEach(() => {
    for (const dir of createdWorkspaces.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['any', 'typescript(no-explicit-any)', 'src/any.ts', 'export const value: any = 1;\n'],
    [
      '非 null アサーション',
      'typescript(no-non-null-assertion)',
      'src/non-null.ts',
      'export const pick = (value: string | undefined): string => value!;\n',
    ],
    [
      '@ts-expect-error',
      'typescript(ban-ts-comment)',
      'src/ts-expect.ts',
      ['// @ts-expect-error', 'export const value: number = 1;', ''].join('\n'),
    ],
    [
      '@ts-ignore',
      'typescript(ban-ts-comment)',
      'src/ts-ignore.ts',
      ['// @ts-ignore', 'export const value: number = 1;', ''].join('\n'),
    ],
    [
      '条件付き Hooks',
      'react-hooks(rules-of-hooks)',
      'src/hooks.tsx',
      [
        "import { useState } from 'react';",
        'export const View = ({ on }: { readonly on: boolean }) => {',
        '  if (on) {',
        '    useState(0);',
        '  }',
        '  return <div />;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      '配列 index の key',
      'react(no-array-index-key)',
      'src/index-key.tsx',
      [
        'export const List = ({ items }: { readonly items: readonly string[] }) => (',
        '  <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      '文としての破壊的 sort',
      'unicorn(no-array-sort)',
      'src/sort.ts',
      [
        'export const sortInPlace = (xs: number[], cmp: (a: number, b: number) => number): void => {',
        '  xs.sort(cmp);',
        '};',
        '',
      ].join('\n'),
    ],
    [
      '文としての破壊的 reverse',
      'unicorn(no-array-reverse)',
      'src/reverse.ts',
      ['export const reverseInPlace = (xs: number[]): void => {', '  xs.reverse();', '};', ''].join(
        '\n',
      ),
    ],
    [
      'Context value のインライン生成',
      'react(jsx-no-constructed-context-values)',
      'src/context.tsx',
      [
        "import { createContext } from 'react';",
        'const Ctx = createContext({ a: 0 });',
        'export const Provider = ({ a }: { readonly a: number }) => <Ctx value={{ a }}><div /></Ctx>;',
        '',
      ].join('\n'),
    ],
    [
      'dangerouslySetInnerHTML',
      'react(no-danger)',
      'src/danger.tsx',
      [
        'export const Html = ({ html }: { readonly html: string }) => (',
        '  <div dangerouslySetInnerHTML={{ __html: html }} />',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'role のない div の onClick',
      'jsx-a11y(no-static-element-interactions)',
      'src/click.tsx',
      [
        'export const Clickable = ({ onSelect }: { readonly onSelect: () => void }) => (',
        '  <div onClick={onSelect} />',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'キーボード操作のない onClick',
      'jsx-a11y(click-events-have-key-events)',
      'src/click-key.tsx',
      [
        'export const Clickable = ({ onSelect }: { readonly onSelect: () => void }) => (',
        '  <div onClick={onSelect} />',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'オブジェクトリテラルの default prop',
      'react(no-object-type-as-default-prop)',
      'src/default-prop.tsx',
      [
        'export const Options = ({ opts = {} }: { readonly opts?: object }) => (',
        '  <div>{String(opts)}</div>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'javascript: URL',
      'react(jsx-no-script-url)',
      'src/script-url.tsx',
      'export const Link = () => <a href="javascript:void(0)">x</a>;\n',
    ],
    [
      '依存配列の不足',
      'react-hooks(exhaustive-deps)',
      'src/exhaustive-deps.tsx',
      [
        "import { useEffect } from 'react';",
        'export const Ticker = ({',
        '  value,',
        '  onTick,',
        '}: {',
        '  readonly value: number;',
        '  readonly onTick: (v: number) => void;',
        '}) => {',
        '  useEffect(() => {',
        '    onTick(value);',
        '  }, []);',
        '  return <div />;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'render 中のコンポーネント定義',
      'react(static-components)',
      'src/static-components.tsx',
      [
        'export const Outer = ({ label }: { readonly label: string }) => {',
        '  const Inner = () => <span>{label}</span>;',
        '  return <Inner />;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'ネストしたコンポーネント定義',
      'react(no-unstable-nested-components)',
      'src/nested-components.tsx',
      [
        'export const Outer = ({ label }: { readonly label: string }) => {',
        '  const Inner = () => <span>{label}</span>;',
        '  return <Inner />;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'Effect 内の同期 setState',
      'react(set-state-in-effect)',
      'src/set-state-in-effect.tsx',
      [
        "import { useEffect, useState } from 'react';",
        'export const Counter = () => {',
        '  const [count, setCount] = useState(0);',
        '  useEffect(() => {',
        '    setCount(1);',
        '  }, []);',
        '  return <div>{count}</div>;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'render 中の setState',
      'react(set-state-in-render)',
      'src/set-state-in-render.tsx',
      [
        "import { useState } from 'react';",
        'export const Counter = () => {',
        '  const [count, setCount] = useState(0);',
        '  setCount(1);',
        '  return <div>{count}</div>;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'props の破壊的変更',
      'react(immutability)',
      'src/immutability.tsx',
      [
        'export const List = ({ items }: { readonly items: { name: string }[] }) => {',
        '  const first = items[0];',
        '  if (first) {',
        "    first.name = 'x';",
        '  }',
        '  return <ul>{items.length}</ul>;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'key のないリスト要素',
      'react(jsx-key)',
      'src/jsx-key.tsx',
      [
        'export const List = ({ items }: { readonly items: readonly string[] }) => (',
        '  <ul>{items.map((item) => <li>{item}</li>)}</ul>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      '非インタラクティブ要素のイベント',
      'jsx-a11y(no-noninteractive-element-interactions)',
      'src/noninteractive.tsx',
      [
        'export const Item = ({ onSelect }: { readonly onSelect: () => void }) => (',
        '  <li onClick={onSelect} onKeyDown={onSelect}>',
        '    x',
        '  </li>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'フォーカスできない role="button"',
      'jsx-a11y(interactive-supports-focus)',
      'src/focus.tsx',
      [
        'export const Button = ({ onSelect }: { readonly onSelect: () => void }) => (',
        '  <div role="button" onClick={onSelect} onKeyDown={onSelect}>',
        '    x',
        '  </div>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'コントロールのない label',
      'jsx-a11y(label-has-associated-control)',
      'src/label.tsx',
      ['export const Field = () => <label>Name</label>;', ''].join('\n'),
    ],
    [
      'ラベルのない button',
      'jsx-a11y(control-has-associated-label)',
      'src/control-label.tsx',
      ['export const Button = () => <button type="button" />;', ''].join('\n'),
    ],
    [
      '必須 aria 属性のない role',
      'jsx-a11y(role-has-required-aria-props)',
      'src/aria-props.tsx',
      [
        'export const Box = () => (',
        '  <span role="checkbox" tabIndex={0}>',
        '    x',
        '  </span>',
        ');',
        '',
      ].join('\n'),
    ],
    [
      'render 中の非純粋な呼び出し',
      'react(purity)',
      'src/purity.tsx',
      [
        'export const Clock = () => {',
        '  const now = Date.now();',
        '  return <div>{now}</div>;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'render 中の ref.current 読み取り',
      'react(refs)',
      'src/refs.tsx',
      [
        "import { useRef } from 'react';",
        'export const Field = () => {',
        '  const ref = useRef(0);',
        '  return <div>{ref.current}</div>;',
        '};',
        '',
      ].join('\n'),
    ],
    [
      'children と dangerouslySetInnerHTML の併用',
      'react(no-danger-with-children)',
      'src/danger-children.tsx',
      [
        'export const Html = ({ html }: { readonly html: string }) => (',
        '  <div dangerouslySetInnerHTML={{ __html: html }}>x</div>',
        ');',
        '',
      ].join('\n'),
    ],
  ])('%s を %s で error として検出して exit 1 にする', (_label, code, path, source) => {
    const dir = createWorkspace();
    const result = runOxlint(dir, [writeSource(dir, path, source)]);
    expect(parseReport(result.stdout)).toMatchObject({
      diagnostics: expect.arrayContaining([expect.objectContaining({ code, severity: 'error' })]),
    });
    expect(result.status).toBe(1);
  });

  it('正しい React 19 の TSX は exit 0 で通る', () => {
    const dir = createWorkspace();
    const path = writeSource(
      dir,
      'src/ok.tsx',
      [
        "import { type ReactElement, useState } from 'react';",
        'export const List = ({ items }: { readonly items: readonly string[] }): ReactElement => {',
        '  const [count] = useState(0);',
        '  return <ul>{items.map((item) => <li key={item}>{item}{count}</li>)}</ul>;',
        '};',
        '',
      ].join('\n'),
    );
    const result = runOxlint(dir, [path]);
    expect(result.stderr).toBe('');
    expect(parseReport(result.stdout)).toHaveProperty('diagnostics', []);
    expect(result.status).toBe(0);
  });

  it('React 19 の useEffectEvent / useId / createFileRoute と role 付き要素は exit 0 で通る', () => {
    const dir = createWorkspace();
    const path = writeSource(
      dir,
      'src/react19.tsx',
      [
        "import { type ReactElement, useEffect, useEffectEvent, useId } from 'react';",
        "import { createFileRoute } from '@tanstack/react-router';",
        "export const Route = createFileRoute('/settings')({ component: () => <main /> });",
        'export const Ticker = ({ onTick }: { readonly onTick: () => void }): ReactElement => {',
        '  const titleId = useId();',
        '  const tick = useEffectEvent(() => onTick());',
        '  useEffect(() => {',
        '    const timer = setInterval(() => tick(), 1000);',
        '    return () => clearInterval(timer);',
        '  }, []);',
        '  return (',
        '    <section>',
        '      <div role="dialog" aria-labelledby={titleId}><h2 id={titleId}>t</h2></div>',
        '      <div role="status">ok</div>',
        '    </section>',
        '  );',
        '};',
        '',
      ].join('\n'),
    );
    const result = runOxlint(dir, [path]);
    expect(result.stderr).toBe('');
    expect(parseReport(result.stdout)).toHaveProperty('diagnostics', []);
    expect(result.status).toBe(0);
  });

  it('_unsafeUnwrap のような先頭の下線は、テストだけで許す', () => {
    const dir = createWorkspace();
    const source = 'export const unwrap = (r: { _unsafeUnwrap: () => number }): number => r._unsafeUnwrap();\n';
    writeSource(dir, 'src/a.ts', source);
    writeSource(dir, 'src/a.test.ts', source);
    writeSource(dir, 'src/a.spec.tsx', source);
    const result = runOxlint(dir, ['.']);
    expect(parseReport(result.stdout)).toMatchObject({
      diagnostics: [{ code: 'eslint(no-underscore-dangle)', filename: 'src/a.ts' }],
    });
  });

  it('利用側の ignorePatterns で生成物ディレクトリと routeTree.gen.ts を除外する', () => {
    const dir = createWorkspace();
    writeSource(dir, 'src/app.ts', 'export const value: unknown = 1;\n');
    writeSource(dir, 'dist/bundle.ts', 'export const value: any = 1;\n');
    writeSource(dir, 'src/routeTree.gen.ts', 'export const value: any = 1;\n');
    writeSource(dir, 'playwright-report/trace.ts', 'export const value: any = 1;\n');
    writeSource(dir, 'test-results/result.ts', 'export const value: any = 1;\n');
    const result = runOxlint(dir, ['.']);
    expect(result.stderr).toBe('');
    expect(parseReport(result.stdout)).toHaveProperty('diagnostics', []);
    expect(result.status).toBe(0);
  });
});
