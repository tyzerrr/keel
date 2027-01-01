import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.ts';
import type { CheckResult } from './runner.type.ts';

const TOOL_TIMEOUT_MS = 60_000;

const tempDirs: string[] = [];

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const createProject = (files: Readonly<Record<string, string>>): string => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-lint-tools-'));
  tempDirs.push(cwd);
  writeFiles(cwd, {
    'biome.json': '{ "root": true, "formatter": { "indentStyle": "space" } }\n',
    'oxlint.json': '{ "rules": { "typescript/no-explicit-any": "error" } }\n',
    'eslint.config.mjs': "export default [{ files: ['**/*.js'], rules: { 'no-var': 'error' } }];\n",
    '.dependency-cruiser.cjs':
      "module.exports = { forbidden: [{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } }] };\n",
    '.ls-lint.yml': 'ls:\n  apps/web/src:\n    .js: kebab-case\n',
    'apps/web/src/unformatted.js': 'export const   x = 1;\n',
    'apps/web/src/any.ts': 'export const value: any = 1;\n',
    'apps/web/src/var.js': 'var x = 1;\nexport { x };\n',
    'apps/web/src/cycle-a.js': "import './cycle-b.js';\n",
    'apps/web/src/cycle-b.js': "import './cycle-a.js';\n",
    'apps/web/src/Bad_Name.js': 'export {};\n',
    ...files,
  });
  return cwd;
};

const runTool = async (cwd: string, name: string): Promise<CheckResult | undefined> => {
  const report = (await runLint({ cwd }))._unsafeUnwrap();
  return report.checks.find((check) => check.name === name);
};

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('下位ディレクトリの設定ファイルと無視ファイル（実バイナリ）', () => {
  const eslintOff = 'export default [{ rules: { "no-var": "off" } }, { ignores: ["**"] }];\n';
  const oxlintOff =
    '{ "rules": { "typescript/no-explicit-any": "off" }, "ignorePatterns": ["**"] }\n';
  const oxlintModuleOff = `export default ${oxlintOff.trim()};\n`;
  const depcruiseOff = 'module.exports = { forbidden: [] };\n';
  const depcruiseKnownViolations = `${JSON.stringify([
    {
      type: 'cycle',
      from: 'apps/web/src/cycle-a.js',
      to: 'apps/web/src/cycle-b.js',
      unresolvedTo: './cycle-b.js',
      dependencyTypes: ['local', 'import'],
      rule: { severity: 'error', name: 'no-circular' },
      cycle: [
        { name: 'apps/web/src/cycle-b.js', dependencyTypes: ['local', 'import'] },
        { name: 'apps/web/src/cycle-a.js', dependencyTypes: ['local', 'import'] },
      ],
    },
  ])}\n`;

  it.each([
    ['eslint', 'no-var', 'apps/web/eslint.config.mjs', eslintOff],
    ['eslint', 'no-var', 'apps/web/src/eslint.config.js', eslintOff],
    ['eslint', 'no-var', '.eslintignore', '**\n'],
    ['oxlint', 'no-explicit-any', 'apps/web/.oxlintrc.json', oxlintOff],
    ['oxlint', 'no-explicit-any', 'apps/web/.oxlintrc.jsonc', oxlintOff],
    ['oxlint', 'no-explicit-any', 'apps/web/oxlint.json', oxlintOff],
    ['oxlint', 'no-explicit-any', 'apps/web/oxlint.config.ts', oxlintModuleOff],
    ['oxlint', 'no-explicit-any', '.gitignore', 'any.ts\n'],
    ['oxlint', 'no-explicit-any', 'apps/web/.gitignore', 'any.ts\n'],
    ['oxlint', 'no-explicit-any', '.eslintignore', 'any.ts\n'],
    ['oxlint', 'no-explicit-any', 'apps/web/.eslintignore', 'any.ts\n'],
    ['dependency-cruiser', 'no-circular', 'apps/web/.dependency-cruiser.cjs', depcruiseOff],
    [
      'dependency-cruiser',
      'no-circular',
      '.dependency-cruiser-known-violations.json',
      depcruiseKnownViolations,
    ],
    ['ls-lint', 'Bad_Name', 'apps/web/.ls-lint.yml', 'ls: {}\nignore:\n  - src\n'],
    ['ls-lint', 'Bad_Name', 'apps/web/src/.ls-lint.yml', 'ls: {}\nignore:\n  - src\n'],
  ])(
    '%s は %s の違反を、%s を置いても報告し続ける',
    async (name, violation, path, content) => {
      const cwd = createProject({ [path]: content });

      const check = await runTool(cwd, name);

      expect(check?.ok).toBe(false);
      expect(`${check?.stdout}\n${check?.stderr}`).toContain(violation);
    },
    TOOL_TIMEOUT_MS,
  );

  it.each([
    [
      'biome',
      'unformatted.js',
      'apps/web/biome.json',
      '{ "root": false, "formatter": { "enabled": false } }\n',
    ],
    [
      'eslint',
      'no-var',
      'eslint-suppressions.json',
      '{ "apps/web/src/var.js": { "no-var": { "count": 1 } } }\n',
    ],
  ])(
    '%s の %s の違反は %s で消せてしまい、起動引数では止められない（config チェックが検出する）',
    async (name, violation, path, content) => {
      const before = await runTool(createProject({}), name);
      const after = await runTool(createProject({ [path]: content }), name);

      expect(`${before?.stdout}\n${before?.stderr}`).toContain(violation);
      expect(`${after?.stdout}\n${after?.stderr}`).not.toContain(violation);
    },
    TOOL_TIMEOUT_MS,
  );
});

describe('dependency-cruiser の違反の文（実バイナリと、案件用のプリセット）', () => {
  const presetPath = fileURLToPath(
    new URL('../../config/presets/dependency-cruiser.cjs', import.meta.url),
  );
  const config = `module.exports = require(${JSON.stringify(presetPath)});\n`;
  const newProject = (source: string): string =>
    createProject({
      '.dependency-cruiser.cjs': config,
      'apps/web/src/cycle-a.js': 'export {};\n',
      'settings.ts': 'export const settings = 1;\n',
      'apps/web/src/settings.ts': source,
    });

  it(
    '規則の名前・import 元と import 先・直し方を出す',
    async () => {
      const check = await runTool(
        newProject("export { settings } from '../../../settings.ts';\n"),
        'dependency-cruiser',
      );

      expect(check).toMatchObject({ status: 'failed', ok: false });
      expect(check?.stdout).toContain(
        'error src-imports-only-allowed-places: apps/web/src/settings.ts → settings.ts',
      );
      expect(check?.stdout.replaceAll(/\s+/gu, '')).toContain(
        'srcの外のファイルはimportできません。srcの中へ移してください。',
      );
    },
    TOOL_TIMEOUT_MS,
  );

  it(
    '違反が無ければ、案内文を出さない',
    async () => {
      const check = await runTool(newProject('export const settings = 1;\n'), 'dependency-cruiser');

      expect(check).toMatchObject({ status: 'passed', ok: true });
      expect(check?.stdout).toMatch(/^✔ no dependency violations found \([^\n]+\)$/u);
    },
    TOOL_TIMEOUT_MS,
  );
});
