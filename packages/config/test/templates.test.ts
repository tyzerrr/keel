import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const templatesDir = join(configPackageDir, 'templates');
const presetsDir = join(configPackageDir, 'presets');
const biomeBin = resolve(configPackageDir, '../cli/node_modules/.bin/biome');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');
const TEMPLATE_SUFFIX = '.template';

const ROOT_TEMPLATES = [
  '.dependency-cruiser.cjs.template',
  '.ls-lint.yml.template',
  'biome.json.template',
  'eslint.config.mjs.template',
  'oxlint.json.template',
  'tsconfig.base.json.template',
];
const NESTED_TEMPLATES = ['apps/web/index.html.template', 'e2e/playwright.config.ts.template'];

const PackageJsonSchema = z.object({ exports: z.record(z.string(), z.unknown()) });

const createdDirs: string[] = [];

const createProjectFromTemplates = (files: Readonly<Record<string, string>> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-templates-'));
  createdDirs.push(dir);
  mkdirSync(join(dir, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(dir, 'node_modules', '@keel', 'config'), 'dir');
  ROOT_TEMPLATES.forEach((name) => {
    copyFileSync(join(templatesDir, name), join(dir, name.slice(0, -TEMPLATE_SUFFIX.length)));
  });
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  });
  return dir;
};

afterEach(() => {
  createdDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('案件リポジトリの設定ファイルのテンプレート', () => {
  it('決まったファイルの分だけがあり、package.json の exports で公開している', () => {
    const names = readdirSync(templatesDir, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(templatesDir, join(entry.parentPath, entry.name)));
    const { exports } = PackageJsonSchema.parse(
      JSON.parse(readFileSync(join(configPackageDir, 'package.json'), 'utf8')),
    );

    expect(names.toSorted()).toEqual([...ROOT_TEMPLATES, ...NESTED_TEMPLATES].toSorted());
    expect(
      Object.fromEntries(Object.entries(exports).filter(([key]) => key.startsWith('./templates'))),
    ).toEqual(
      Object.fromEntries(
        names.map((name) => [
          `./templates/${name.slice(0, -TEMPLATE_SUFFIX.length)}`,
          `./templates/${name}`,
        ]),
      ),
    );
  });

  it('e2e/playwright.config.ts は、@keel/e2e の設定をそのまま使う 5 行である', () => {
    expect(readFileSync(join(templatesDir, 'e2e/playwright.config.ts.template'), 'utf8')).toBe(
      "import { newKeelQaPlaywrightConfig } from '@keel/e2e';\n\nexport default newKeelQaPlaywrightConfig({\n  testDir: '.',\n});\n",
    );
  });

  it('apps/web/index.html が読み込むスクリプトは、/src/main.tsx だけである', () => {
    const html = readFileSync(join(templatesDir, 'apps/web/index.html.template'), 'utf8');

    expect(html.match(/<script.*/gu)).toEqual([
      '<script type="module" src="/src/main.tsx"></script>',
    ]);
    expect(html.match(/(?:src|href)="[^",]*/gu)).toEqual([
      'href="data:image/svg+xml',
      'src="/src/main.tsx',
    ]);
  });

  it('eslint.config.mjs は、プリセットと同じ設定になる', async () => {
    const cwd = createProjectFromTemplates();
    const fromTemplate = new ESLint({ cwd, overrideConfigFile: 'eslint.config.mjs' });
    const fromPreset = new ESLint({
      cwd,
      overrideConfigFile: true,
      overrideConfig: newKeelEslintConfig(),
    });
    const newRules = async (eslint: ESLint): Promise<unknown> =>
      z
        .object({ rules: z.record(z.string(), z.unknown()) })
        .parse(await eslint.calculateConfigForFile(join(cwd, 'apps/api/src/x.ts'))).rules;

    expect(await newRules(fromTemplate)).toEqual(await newRules(fromPreset));
  });

  it('.dependency-cruiser.cjs は、プリセットと同じルールになる', async () => {
    const cwd = createProjectFromTemplates();

    const fromTemplate = await extractDepcruiseConfig(join(cwd, '.dependency-cruiser.cjs'));
    const fromPreset = await extractDepcruiseConfig(join(presetsDir, 'dependency-cruiser.cjs'));

    expect(fromTemplate).toEqual(fromPreset);
  });

  it('tsconfig.base.json は、プリセットの compilerOptions に noEmit だけを足す', () => {
    const cwd = createProjectFromTemplates();
    const readOptions = (path: string): ts.CompilerOptions => {
      const { config } = ts.readConfigFile(path, ts.sys.readFile);
      const { options, errors } = ts.parseJsonConfigFileContent(config, ts.sys, dirname(path));
      expect(errors.filter(({ code }) => code !== 18_003)).toEqual([]);
      const { configFilePath: _configFilePath, ...rest } = options;
      return rest;
    };

    expect(readOptions(join(cwd, 'tsconfig.base.json'))).toEqual({
      ...readOptions(join(presetsDir, 'tsconfig.base.json')),
      noEmit: true,
    });
  });

  it('.ls-lint.yml は、プリセットと同じ内容である', () => {
    expect(readFileSync(join(templatesDir, '.ls-lint.yml.template'), 'utf8')).toBe(
      readFileSync(join(presetsDir, 'ls-lint.yaml'), 'utf8'),
    );
  });

  describe('Biome と oxlint の検査対象', () => {
    const OUTPUT_DIR_NAMES = ['docs', 'dist', 'test-results', 'playwright-report', '.keel'];
    const sourcePaths = OUTPUT_DIR_NAMES.flatMap((name) => [
      `apps/web/src/features/${name}/x.ts`,
      `packages/shared/src/${name}/x.ts`,
    ]).toSorted();
    const outputPaths = [
      'docs/x.ts',
      '.keel/qa-runs/1/x.ts',
      '.direnv/x.ts',
      'playwright-report/x.ts',
      'test-results/x.ts',
      'e2e/playwright-report/x.ts',
      'e2e/test-results/x.ts',
      'apps/web/dist/x.ts',
      'packages/shared/dist/x.ts',
      'apps/web/src/routeTree.gen.ts',
      'node_modules/a/x.ts',
      'apps/web/node_modules/a/x.ts',
      'packages/shared/node_modules/a/x.ts',
      'e2e/node_modules/a/x.ts',
    ];
    const createProjectWithViolations = (): string =>
      createProjectFromTemplates({
        ...Object.fromEntries(
          [...sourcePaths, ...outputPaths].map((path) => [path, 'export const   x: any = 1\n']),
        ),
        '.gitignore': 'dist/\n.keel/\ntest-results/\nplaywright-report/\nnode_modules/\n',
      });

    it('Biome は .gitignore に従わず、出力先だけを外す', () => {
      const result = spawnSync(biomeBin, ['format', '--max-diagnostics=none', '.'], {
        cwd: createProjectWithViolations(),
        encoding: 'utf8',
      });

      const reported = result.stderr
        .split('\n')
        .flatMap((line) => /^(\S+) format ━/u.exec(line)?.[1] ?? []);
      expect(reported.toSorted()).toEqual(sourcePaths);
    });

    it('oxlint は出力先だけを外す', () => {
      const result = spawnSync(
        oxlintBin,
        ['-c', 'oxlint.json', '--no-ignore=vcs,cli', '-f', 'unix', '.'],
        { cwd: createProjectWithViolations(), encoding: 'utf8' },
      );

      const reported = result.stdout
        .split('\n')
        .flatMap((line) => /^([^:]+):\d+:.*no-explicit-any/u.exec(line)?.[1] ?? []);
      expect(reported.toSorted()).toEqual(sourcePaths);
    });
  });
});
