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
