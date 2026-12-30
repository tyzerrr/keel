import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetsDir = join(packageDir, 'presets');
const oxlintBin = join(packageDir, 'node_modules', '.bin', 'oxlint');

const OxlintReportSchema = z.object({
  diagnostics: z.array(z.object({ code: z.string(), severity: z.string() })),
});

const createdWorkspaces: string[] = [];

const createWorkspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-oxlint-cfg-rules-'));
  createdWorkspaces.push(dir);
  const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
  mkdirSync(installedPresetsDir, { recursive: true });
  copyFileSync(join(presetsDir, 'oxlint.json'), join(installedPresetsDir, 'oxlint.json'));
  writeFileSync(
    join(dir, 'oxlint.json'),
    JSON.stringify({
      extends: ['./node_modules/@keel/config/presets/oxlint.json'],
      ignorePatterns: ['**/dist/**', '**/node_modules/**'],
    }),
  );
  return dir;
};

const writeSource = (dir: string, relPath: string, source: string): string => {
  const absPath = join(dir, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, source);
  return relPath;
};

const runOxlint = (dir: string, paths: readonly string[]) => {
  const result = spawnSync(
    oxlintBin,
    ['-c', 'oxlint.json', '-f', 'json', '--deny-warnings', ...paths],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  );
  const report = OxlintReportSchema.parse(JSON.parse(result.stdout));
  return { status: result.status, stderr: result.stderr, diagnostics: report.diagnostics };
};

afterEach(() => {
  for (const dir of createdWorkspaces.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('項目 3: oxlint による require 禁止', () => {
  it.each([
    ['TS の require 呼び出し', 'src/a.ts', "export const fs = require('node:fs');\n"],
    ['JS の require 呼び出し', 'src/a.js', "export const fs = require('node:fs');\n"],
    [
      'テストファイルの require 呼び出し',
      'src/a.test.ts',
      "export const fs = require('node:fs');\n",
    ],
    [
      'TS の import = require',
      'src/b.ts',
      "import fs = require('node:fs');\nexport const x = fs;\n",
    ],
  ])('%s を typescript(no-require-imports) で禁止する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'typescript(no-require-imports)', severity: 'error' }),
      ]),
    );
  });

  it.each([
    [
      'ESM の import',
      'src/ok.ts',
      "import { readFileSync } from 'node:fs';\nexport const f = readFileSync;\n",
    ],
    [
      'ルートの .cjs 設定ファイル',
      '.dependency-cruiser.cjs',
      "module.exports = require('@keel/config/depcruise');\n",
    ],
    ['配下の .cjs 設定ファイル', 'config/tool.cjs', "module.exports = require('./other.cjs');\n"],
  ])('%s は許可する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});

describe('項目 5: oxlint による new Function と eval の禁止', () => {
  it.each([
    ['new Function', 'src/a.ts', "export const f = new Function('return 1');\n"],
    ['Function 直接呼び出し', 'src/b.ts', "export const f = Function('return 1');\n"],
    [
      'テストファイルの new Function',
      'src/a.test.ts',
      "export const f = new Function('return 1');\n",
    ],
  ])('%s を eslint(no-new-func) で禁止する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'eslint(no-new-func)', severity: 'error' }),
      ]),
    );
  });

  it.each([
    ['直接 eval', 'src/eval.ts', "export const x = eval('1 + 1');\n"],
    ['間接 eval (0, eval)', 'src/indirect-eval.ts', "export const x = (0, eval)('1 + 1');\n"],
    ['globalThis.eval', 'src/global-eval.ts', "export const x = globalThis.eval('1 + 1');\n"],
  ])(
    'correctness カテゴリにより %s が eslint(no-eval) で禁止されている',
    (_label, filePath, source) => {
      const dir = createWorkspace();
      const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
      expect(status).toBe(1);
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'eslint(no-eval)', severity: 'error' }),
        ]),
      );
    },
  );

  it.each([
    [
      'new globalThis.Function',
      'src/global-new-func.ts',
      "export const f = new globalThis.Function('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
    [
      'globalThis.Function 直接呼び出し',
      'src/global-call-func.ts',
      "export const f = globalThis.Function('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
    [
      '別名への代入経由 (const F = Function)',
      'src/alias-func.ts',
      "const F = Function;\nexport const f = new F('return 1');\n",
      'eslint(no-restricted-globals)',
    ],
    [
      'globalThis からの分割代入 (const { Function: F } = globalThis)',
      'src/destruct-func.ts',
      "const { Function: F } = globalThis;\nexport const f = new F('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
    [
      'global.Function 直接呼び出し',
      'src/node-global-call-func.ts',
      "export const f = global.Function('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
    [
      'new global.Function',
      'src/node-global-new-func.ts',
      "export const f = new global.Function('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
    [
      'global からの分割代入 (const { Function: F } = global)',
      'src/node-global-destruct-func.ts',
      "const { Function: F } = global;\nexport const f = new F('return 1');\n",
      'eslint(no-restricted-properties)',
    ],
  ])('%s を禁止する', (_label, filePath, source, expectedCode) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: expectedCode, severity: 'error' })]),
    );
  });

  it.each([
    ['通常のアロー関数', 'src/ok.ts', 'export const f = (): number => 1;\n'],
    [
      'ローカル定義の同名 Function',
      'src/local-func.ts',
      "const Function = (s: string): string => s;\nexport const f = Function('a');\n",
    ],
    [
      'global.structuredClone の呼び出し',
      'src/node-global-structured-clone.ts',
      'export const copy = global.structuredClone({ a: 1 });\n',
    ],
  ])('%s は許可する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});

describe('項目 11: oxlint による export 関数の戻り値型明示', () => {
  it.each([
    [
      'export アロー関数の戻り値型省略',
      'src/a.ts',
      'export const add = (a: number, b: number) => a + b;\n',
    ],
    [
      'export function 宣言の戻り値型省略',
      'src/b.ts',
      'export function greet(name: string) { return name; }\n',
    ],
    [
      'export React コンポーネントの戻り値型省略',
      'src/c.tsx',
      'export const View = () => <div />;\n',
    ],
    ['export 関数の引数型省略', 'src/d.ts', 'export const id = (x): unknown => x;\n'],
    [
      'テストファイルの export 関数戻り値型省略',
      'src/a.test.ts',
      'export const helper = (x: number) => x + 1;\n',
    ],
  ])('%s を typescript(explicit-module-boundary-types) で禁止する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'typescript(explicit-module-boundary-types)',
          severity: 'error',
        }),
      ]),
    );
  });

  it.each([
    [
      '戻り値型付きの export 関数',
      'src/ok.ts',
      'export const add = (a: number, b: number): number => a + b;\n',
    ],
    [
      'ReactElement 戻り値型付きのコンポーネント',
      'src/ok.tsx',
      "import type { ReactElement } from 'react';\nexport const View = (): ReactElement => <div />;\n",
    ],
    [
      '非 export の内部ヘルパー関数',
      'src/internal.ts',
      'const helper = (x: number) => x + 1;\nexport const run = (x: number): number => helper(x);\n',
    ],
  ])('%s は許可する', (_label, filePath, source) => {
    const dir = createWorkspace();
    const { status, diagnostics } = runOxlint(dir, [writeSource(dir, filePath, source)]);
    expect(status).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});
