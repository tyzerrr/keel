import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectTsconfigPaths } from './qa-guard-tsconfig.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-tsconfig-'));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const createProject = (files: Readonly<Record<string, unknown>>): DirectoryPath => {
  const cwd = createTempDir();
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), typeof content === 'string' ? content : JSON.stringify(content));
  });
  return cwd;
};

const linkPackage = (cwd: string, name: string, target: string): void => {
  const link = join(cwd, 'node_modules', name);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
};

const ROOT_ENTRIES = ['tsconfig.json', 'jsconfig.json'];

const collectBeyondRoot = (cwd: DirectoryPath): readonly string[] =>
  collectTsconfigPaths(cwd, [])
    .filter((path) => !ROOT_ENTRIES.includes(path))
    .toSorted();

describe('collectTsconfigPaths', () => {
  it.each([
    { entry: 'tsconfig.json', suite: [] },
    { entry: 'jsconfig.json', suite: [] },
    { entry: 'e2e/qa/tsconfig.json', suite: ['e2e/qa/tsconfig.json'] },
  ])('$entry からたどった先を、案件からの相対パスで返す', ({ entry, suite }) => {
    const beside = (name: string): string => join(dirname(entry), name);
    const cwd = createProject({
      [entry]: { extends: ['./a', './b.json'], references: [{ path: './c.json' }] },
      [beside('a.json')]: { extends: './d.json' },
    });

    expect(collectTsconfigPaths(cwd, suite).toSorted()).toEqual(
      [
        ...new Set([...ROOT_ENTRIES, entry]),
        ...['a.json', 'b.json', 'c.json', 'd.json'].map(beside),
      ].toSorted(),
    );
  });

  it('入口は、ファイルが無くても返す', () => {
    expect(collectTsconfigPaths(createTempDir(), [])).toEqual(ROOT_ENTRIES);
  });

  it('渡されていない e2e/ の tsconfig と、どこからも指されない tsconfig.base.json は、入口にしない', () => {
    const cwd = createProject({
      'e2e/tsconfig.json': { extends: './a.json' },
      'tsconfig.base.json': { extends: './b.json' },
    });

    expect(collectBeyondRoot(cwd)).toEqual([]);
  });

  it('互いに指し合っていても、1 回ずつ返して終わる', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: './a.json' },
      'a.json': { extends: ['./tsconfig.json', './a.json', './b.json'] },
      'b.json': { references: [{ path: './a.json' }] },
    });

    expect(collectTsconfigPaths(cwd, [])).toEqual([...ROOT_ENTRIES, 'a.json', 'b.json']);
  });

  it.each([
    ['壊れた中身', '{'],
    ['オブジェクトではない中身', '[]'],
    ['文字列ではない指定', { extends: [1, null, ''], references: [null, { path: 2 }, 'x'] }],
  ])('%s の tsconfig からは、先へ進まない', (_label, content) => {
    const cwd = createProject({ 'tsconfig.json': { extends: './a.json' }, 'a.json': content });

    expect(collectBeyondRoot(cwd)).toEqual(['a.json']);
  });

  it('案件の外と node_modules の中は返さず、そこから先へも進まない', () => {
    const cwd = createProject({
      'app/tsconfig.json': {
        extends: ['../outside.json', './node_modules/lib/tsconfig.json', 'lib/tsconfig.json'],
      },
      'outside.json': { extends: './app/a.json' },
      'app/node_modules/lib/tsconfig.json': { extends: '../../b.json' },
    });

    expect(collectBeyondRoot(DirectoryPathSchema.parse(join(cwd, 'app')))).toEqual([
      'lib/tsconfig.json',
    ]);
  });
});

describe('collectTsconfigPaths (パッケージを指す extends)', () => {
  const SHARED = 'packages/tsconfig';
  const NAME = '@acme/tsconfig';

  it.each([
    { label: 'ファイルまで書いた指定', reference: `${NAME}/base.json`, files: {} },
    { label: '拡張子の無い指定', reference: `${NAME}/base`, files: {} },
    { label: '相対パスで書いた指定', reference: `./node_modules/${NAME}/base.json`, files: {} },
    {
      label: 'package.json の tsconfig を使う指定',
      reference: NAME,
      files: {
        [`${SHARED}/package.json`]: { tsconfig: './base.json' },
        [`${SHARED}/tsconfig.json`]: {},
      },
    },
  ])(
    '$label が、案件の中のパッケージへのリンクなら、実体のファイルを返す',
    ({ reference, files }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: reference },
        [`${SHARED}/base.json`]: {},
        ...files,
      });
      linkPackage(cwd, NAME, join(cwd, SHARED));

      expect(collectBeyondRoot(cwd)).toContain(`${SHARED}/base.json`);
      expect(collectBeyondRoot(cwd)).not.toContain(`${SHARED}/tsconfig.json`);
    },
  );

  it.each([
    ['package.json が無い', {}],
    ['package.json に tsconfig が無い', { [`${SHARED}/package.json`]: { name: NAME } }],
    ['tsconfig が空', { [`${SHARED}/package.json`]: { tsconfig: '' } }],
    ['tsconfig の先のファイルが無い', { [`${SHARED}/package.json`]: { tsconfig: './x.json' } }],
  ])('%sパッケージの名前だけの指定は、そのパッケージの tsconfig.json を返す', (_label, files) => {
    const cwd = createProject({
      'tsconfig.json': { extends: NAME },
      [`${SHARED}/tsconfig.json`]: {},
      ...files,
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectBeyondRoot(cwd)).toEqual([`${NAME}.json`, `${SHARED}/tsconfig.json`]);
  });

  it('実体のファイルから先は、実体の場所からたどる', () => {
    const cwd = createProject({
      'tsconfig.json': { references: [{ path: `${NAME}/base.json` }] },
      [`${SHARED}/base.json`]: { extends: ['./common.json', '@acme/other/base.json'] },
      'packages/other/base.json': {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));
    linkPackage(join(cwd, SHARED), '@acme/other', join(cwd, 'packages/other'));

    expect(collectBeyondRoot(cwd)).toEqual([
      `${NAME}/base.json`,
      'packages/other/base.json',
      'packages/tsconfig/@acme/other/base.json',
      'packages/tsconfig/base.json',
      'packages/tsconfig/common.json',
    ]);
  });

  it('案件の場所がリンク越しでも、実体のファイルを案件からの相対パスで返す', () => {
    const project = createProject({
      'tsconfig.json': { extends: `${NAME}/base.json` },
      [`${SHARED}/base.json`]: {},
    });
    linkPackage(project, NAME, join(project, SHARED));
    const cwd = DirectoryPathSchema.parse(join(createTempDir(), 'app'));
    symlinkSync(project, cwd);

    expect(collectBeyondRoot(cwd)).toEqual([`${NAME}/base.json`, `${SHARED}/base.json`]);
  });

  it('tsconfig と同じ場所に同じ名前のファイルがあれば、Playwright と同じく、パッケージは見ない', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: `${NAME}/base.json` },
      [`${NAME}/base.json`]: {},
      [`${SHARED}/base.json`]: {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectBeyondRoot(cwd)).toEqual([`${NAME}/base.json`]);
  });

  it.each([
    { reference: './acme/base.json', expected: ['acme/base.json'] },
    { reference: '/acme/base.json', expected: [] },
  ])(
    'パスで書いた指定（$reference）は、先のファイルが無くても、同じ名前のパッケージを見ない',
    ({ reference, expected }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: reference },
        [`${SHARED}/base.json`]: {},
      });
      linkPackage(cwd, 'acme', join(cwd, SHARED));

      expect(collectBeyondRoot(cwd)).toEqual(expected);
    },
  );

  it('tsconfig の場所の node_modules だけを見て、上の階層へは探しに行かない', () => {
    const cwd = createProject({
      'e2e/tsconfig.json': { extends: `${NAME}/base.json` },
      [`${SHARED}/base.json`]: {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectTsconfigPaths(cwd, ['e2e/tsconfig.json'])).toEqual([
      ...ROOT_ENTRIES,
      'e2e/tsconfig.json',
      `e2e/${NAME}/base.json`,
    ]);
  });

  it('実体が案件の外か node_modules の中にあるパッケージは返さず、そこから先へも進まない', () => {
    const outside = createProject({ 'base.json': { extends: './next.json' } });
    const cwd = createProject({
      'tsconfig.json': { extends: ['@acme/outside/base.json', '@acme/installed/base.json'] },
      'node_modules/.store/installed/base.json': { extends: '../../../a.json' },
    });
    linkPackage(cwd, '@acme/outside', outside);
    linkPackage(cwd, '@acme/installed', join(cwd, 'node_modules/.store/installed'));

    expect(collectBeyondRoot(cwd)).toEqual([
      '@acme/installed/base.json',
      '@acme/outside/base.json',
    ]);
  });
});
