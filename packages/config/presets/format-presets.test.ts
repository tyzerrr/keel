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
        includes: expect.arrayContaining([
          '**',
          '!**/node_modules',
          '!**/dist',
          '!**/routeTree.gen.ts',
          '!**/playwright-report',
          '!**/test-results',
          '!**/docs',
        ]),
      },
    });
    expect(config).not.toHaveProperty('files.ignore');
  });

  it('oxlint.json がカテゴリとプラグインを定義し、継承されない ignorePatterns を持たない', () => {
    const config = readJsonFile(join(presetsDir, 'oxlint.json'));

    expect(config).toMatchObject({
      plugins: ['typescript', 'unicorn', 'oxc', 'react', 'jsx-a11y'],
      categories: {
        correctness: 'error',
        suspicious: 'error',
      },
    });
    expect(config).not.toHaveProperty('ignorePatterns');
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
    expect(parsed.options.skipLibCheck).toBe(true);
    expect(parsed.options.esModuleInterop).toBe(true);
    expect(parsed.options.resolveJsonModule).toBe(true);
    expect(parsed.options.isolatedModules).toBe(true);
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
    spawnSync(oxlintBin, ['-c', 'oxlint.json', '--deny-warnings', ...paths], {
      cwd: dir,
      encoding: 'utf8',
    });

  afterEach(() => {
    for (const dir of createdWorkspaces.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['any', 'no-explicit-any', 'src/any.ts', 'export const value: any = 1;\n'],
    [
      '非 null アサーション',
      'no-non-null-assertion',
      'src/non-null.ts',
      'export const pick = (value: string | undefined): string => value!;\n',
    ],
    [
      '@ts-expect-error',
      'ban-ts-comment',
      'src/ts-expect.ts',
      ['// @ts-expect-error', 'export const value: number = 1;', ''].join('\n'),
    ],
    [
      '@ts-ignore',
      'ban-ts-comment',
      'src/ts-ignore.ts',
      ['// @ts-ignore', 'export const value: number = 1;', ''].join('\n'),
    ],
    [
      '条件付き Hooks',
      'rules-of-hooks',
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
      'no-array-index-key',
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
      'no-array-sort',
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
      'no-array-reverse',
      'src/reverse.ts',
      ['export const reverseInPlace = (xs: number[]): void => {', '  xs.reverse();', '};', ''].join(
        '\n',
      ),
    ],
    [
      'Context value のインライン生成',
      'jsx-no-constructed-context-values',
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
      'no-danger',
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
      'no-static-element-interactions',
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
      'click-events-have-key-events',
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
      'no-object-type-as-default-prop',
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
      'jsx-no-script-url',
      'src/script-url.tsx',
      "export const Link = () => <a href=\"javascript:void(0)\">x</a>;\n",
    ],
  ])('%s を %s で検出して exit 1 にする', (_label, rule, path, source) => {
    const dir = createWorkspace();
    const result = runOxlint(dir, [writeSource(dir, path, source)]);
    expect(result.stdout).toContain(rule);
    expect(result.status).toBe(1);
  });

  it('正しい React 19 の TSX は exit 0 で通る', () => {
    const dir = createWorkspace();
    const path = writeSource(
      dir,
      'src/ok.tsx',
      [
        "import { useState } from 'react';",
        'export const List = ({ items }: { readonly items: readonly string[] }) => {',
        '  const [count] = useState(0);',
        '  return <ul>{items.map((item) => <li key={item}>{item}{count}</li>)}</ul>;',
        '};',
        '',
      ].join('\n'),
    );
    const result = runOxlint(dir, [path]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('React 19 の useEffectEvent / useId / createFileRoute と role 付き要素は exit 0 で通る', () => {
    const dir = createWorkspace();
    const path = writeSource(
      dir,
      'src/react19.tsx',
      [
        "import { useEffect, useEffectEvent, useId } from 'react';",
        "import { createFileRoute } from '@tanstack/react-router';",
        "export const Route = createFileRoute('/settings')({ component: () => <main /> });",
        'export const Ticker = ({ onTick }: { readonly onTick: () => void }) => {',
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
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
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
    expect(result.status).toBe(0);
  });
});
