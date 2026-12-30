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
import { dirname, join, resolve } from 'node:path';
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
const TEMPLATE_SUFFIX = '.template';

const PackageJsonSchema = z.object({ exports: z.record(z.string(), z.unknown()) });

const createdDirs: string[] = [];

const createProjectFromTemplates = (files: Readonly<Record<string, string>> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-templates-'));
  createdDirs.push(dir);
  mkdirSync(join(dir, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(dir, 'node_modules', '@keel', 'config'), 'dir');
  readdirSync(templatesDir).forEach((name) => {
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
    const names = readdirSync(templatesDir).toSorted();
    const { exports } = PackageJsonSchema.parse(
      JSON.parse(readFileSync(join(configPackageDir, 'package.json'), 'utf8')),
    );

    expect(names).toEqual([
      '.dependency-cruiser.cjs.template',
      'eslint.config.mjs.template',
      'tsconfig.base.json.template',
    ]);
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
});
