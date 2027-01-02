import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { runExec } from './runner.ts';
import { type CheckResult, DirectoryPathSchema } from './runner.type.ts';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../config');
const templatesDir = join(configPackageDir, 'templates');
const TEMPLATE_SUFFIX = '.template';
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
const WORKSPACE_CONTENT = 'packages:\n  - packages/*\n  - apps/*\n';
const NOT_REGULAR_PROBLEM = `${WORKSPACE_FILE}: 通常のファイルではありません。削除して、通常のファイルで作ってください`;

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-lint-dependency-sources-')));
  tempDirs.push(dir);
  return dir;
};

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const createProject = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createTempDir();
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  readdirSync(templatesDir)
    .filter((name) => name.endsWith(TEMPLATE_SUFFIX))
    .forEach((name) =>
      cpSync(join(templatesDir, name), join(cwd, name.slice(0, -TEMPLATE_SUFFIX.length))),
    );
  writeFiles(cwd, {
    'package.json': '{ "devDependencies": { "@keel/config": "link:../keel/packages/config" } }',
    '.gitignore': 'node_modules/\ndist/\n',
    ...files,
  });
  return cwd;
};

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' });

const check = async (cwd: string, fix = false): Promise<CheckResult | undefined> =>
  (
    await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix, exec: runExec })
  )._unsafeUnwrap()[0];

const newManifestProblem = (path: string): string =>
  `${path}: パッケージの設定は package.json だけに書いてください。必要な内容を package.json へ移して、このファイルを削除してください`;

const newHookProblem = (path: string): string =>
  `${path}: pnpm のフックは使えません。このファイルを削除してください`;

const newExtraWorkspaceProblem = (path: string): string =>
  `${path}: pnpm のワークスペースの設定は、ルートの ${WORKSPACE_FILE} の 1 つだけにしてください。このファイルを削除してください`;

beforeEach(() => {
  const home = createTempDir();
  writeFiles(home, { gitconfig: '' });
  vi.stubEnv('HOME', home);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_SYSTEM', join(home, 'gitconfig'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const FORBIDDEN_FILES = [
  ...[
    'package.json5',
    'package.yaml',
    'package.yml',
    'PACKAGE.JSON5',
    'Package.Yaml',
    'apps/api/package.yaml',
    'packages/shared/src/package.json5',
    'apps/a\nb/package.yml',
  ].map((path) => ({ path, problem: newManifestProblem(path) })),
  ...[
    '.pnpmfile.cjs',
    '.pnpmfile.mjs',
    'pnpmfile.mjs',
    'pnpmfile',
    'Pnpmfile.cjs',
    'apps/web/.pnpmfile.cjs',
    'apps/a\nb/.pnpmfile.cjs',
  ].map((path) => ({ path, problem: newHookProblem(path) })),
  ...[
    'pnpm-workspace.yml',
    'Pnpm-Workspace.yaml',
    'pnpm-workspace.YAML',
    'apps/api/pnpm-workspace.yaml',
    'packages/shared/PNPM-WORKSPACE.yml',
    'apps/a\nb/pnpm-workspace.yaml',
  ].map((path) => ({ path, problem: newExtraWorkspaceProblem(path) })),
];

describe('pnpm が読むファイルの置き場所', () => {
  it.each(FORBIDDEN_FILES.flatMap((file) => [false, true].map((fix) => ({ ...file, fix }))))(
    '$path は失敗し、消さずに直し方を出す（--fix: $fix）',
    async ({ path, problem, fix }) => {
      const cwd = createProject({ [path]: '' });

      const result = await check(cwd, fix);

      expect(result).toMatchObject({ ok: false, exitCode: 1, stdout: '' });
      expect(result?.stderr).toBe(problem);
      expect(readFileSync(join(cwd, path), 'utf8')).toBe('');
    },
  );

  it('ディスクに無くても、Git に入っていれば 1 回だけ報告する', async () => {
    const paths = [
      'docs/package.yaml',
      'docs/.pnpmfile.cjs',
      'docs/pnpm-workspace.yaml',
      'package.json5',
    ];
    const cwd = createProject(Object.fromEntries(paths.map((path) => [path, ''])));
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');
    rmSync(join(cwd, 'docs'), { recursive: true });

    expect((await check(cwd))?.stderr.split('\n')).toEqual([
      newManifestProblem('docs/package.yaml'),
      newManifestProblem('package.json5'),
      newHookProblem('docs/.pnpmfile.cjs'),
      newExtraWorkspaceProblem('docs/pnpm-workspace.yaml'),
    ]);
  });

  it('.gitignore に当たって Git の一覧に出なくても、ディスクに在れば報告する', async () => {
    const cwd = createProject({
      '.gitignore': 'node_modules/\npackage.yaml\n',
      'package.yaml': '',
    });
    git(cwd, 'init', '-q');

    expect((await check(cwd))?.stderr).toBe(newManifestProblem('package.yaml'));
  });

  it('名前が似ているだけのファイルと、ルートの設定は通す', async () => {
    const cwd = createProject({
      [WORKSPACE_FILE]: WORKSPACE_CONTENT,
      'apps/api/src/my-package.yaml': '',
      'apps/api/src/package.yaml.ts': 'export {};\n',
      'apps/api/src/package.json5x': '',
      'apps/api/src/my-pnpmfile.cjs': '',
      'apps/api/src/pnpmfiles.ts': 'export {};\n',
      'apps/api/src/my-pnpm-workspace.yaml': '',
      'apps/api/src/pnpm-workspace.yaml.txt': '',
    });

    expect(await check(cwd)).toMatchObject({ ok: true, stderr: '' });
  });
});

describe('ルートの pnpm-workspace.yaml の種類', () => {
  it.each([false, true])('シンボリックリンクは失敗し、書き換えない（--fix: %s）', async (fix) => {
    const cwd = createProject({ 'settings.txt': WORKSPACE_CONTENT });
    symlinkSync('settings.txt', join(cwd, WORKSPACE_FILE));

    expect(await check(cwd, fix)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: NOT_REGULAR_PROBLEM,
    });
    expect(readFileSync(join(cwd, 'settings.txt'), 'utf8')).toBe(WORKSPACE_CONTENT);
  });

  it('リンク先の無いシンボリックリンクとディレクトリも失敗する', async () => {
    const dangling = createProject();
    symlinkSync('missing.yaml', join(dangling, WORKSPACE_FILE));
    const directory = createProject({ [`${WORKSPACE_FILE}/note.txt`]: '' });

    expect((await check(dangling))?.stderr).toBe(NOT_REGULAR_PROBLEM);
    expect((await check(directory))?.stderr).toBe(NOT_REGULAR_PROBLEM);
  });

  it('無ければ何もしない', async () => {
    expect(await check(createProject())).toMatchObject({ ok: true, stderr: '' });
  });
});
