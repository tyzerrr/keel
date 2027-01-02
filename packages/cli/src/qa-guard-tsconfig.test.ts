import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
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

const collectFrom = (cwd: DirectoryPath, suite: readonly string[]): readonly string[] =>
  collectTsconfigPaths(cwd, suite)._unsafeUnwrap();

const collectBeyondRoot = (cwd: DirectoryPath): readonly string[] =>
  collectFrom(cwd, [])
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

    expect(collectFrom(cwd, suite).toSorted()).toEqual(
      [
        ...new Set([...ROOT_ENTRIES, entry]),
        ...['a.json', 'b.json', 'c.json', 'd.json'].map(beside),
      ].toSorted(),
    );
  });

  it('入口は、ファイルが無くても返す', () => {
    expect(collectFrom(createTempDir(), [])).toEqual(ROOT_ENTRIES);
  });

  it('渡されていない e2e/ の tsconfig と、どこからも指されない tsconfig.base.json は、入口にしない', () => {
    const cwd = createProject({
      'e2e/tsconfig.json': { extends: './a.json' },
      'tsconfig.base.json': { extends: './b.json' },
    });

    expect(collectBeyondRoot(cwd)).toEqual([]);
  });

  it('渡された入口は、node_modules の中にあっても返し、そこから先へ進む', () => {
    const entry = 'e2e/node_modules/lib/tsconfig.json';
    const cwd = createProject({ [entry]: { extends: '../../../a.json' } });

    expect(collectFrom(cwd, [entry])).toEqual([...ROOT_ENTRIES, entry, 'a.json']);
  });

  it('.. で始まる名前のディレクトリは、案件の外とみなさない', () => {
    const cwd = createProject({ 'tsconfig.json': { extends: './..configs/a.json' } });

    expect(collectBeyondRoot(cwd)).toEqual(['..configs/a.json']);
  });

  it('互いに指し合っていても、1 回ずつ返して終わる', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: './a.json' },
      'a.json': { extends: ['./tsconfig.json', './a.json', './b.json'] },
      'b.json': { references: [{ path: './a.json' }] },
    });

    expect(collectFrom(cwd, [])).toEqual([...ROOT_ENTRIES, 'a.json', 'b.json']);
  });

  it.each([
    ['壊れた中身', '{'],
    ['オブジェクトではない中身', '[]'],
    ['文字列ではない指定', { extends: [1, null], references: [null, { path: 2 }, 'x'] }],
    ['extends が空の文字', { extends: '' }],
  ])('%s の tsconfig からは、先へ進まない', (_label, content) => {
    const cwd = createProject({ 'tsconfig.json': { extends: './a.json' }, 'a.json': content });

    expect(collectBeyondRoot(cwd)).toEqual(['a.json']);
  });

  it.each([
    ['extends の配列の中', { extends: [''] }],
    ['references の path', { references: [{ path: '' }] }],
  ])(
    '%s が空の文字なら、Playwright と同じく、同じ場所の .json から先へたどる',
    (_label, content) => {
      const cwd = createProject({
        'tsconfig.json': { extends: './configs/a.json' },
        'configs/a.json': content,
        'configs/.json': { extends: './b.json' },
      });

      expect(collectBeyondRoot(cwd)).toEqual(['configs/.json', 'configs/a.json', 'configs/b.json']);
    },
  );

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
    { label: 'package.json が無い', files: {}, missing: [] },
    {
      label: 'package.json に tsconfig が無い',
      files: { [`${SHARED}/package.json`]: { name: NAME } },
      missing: [],
    },
    {
      label: 'tsconfig が空',
      files: { [`${SHARED}/package.json`]: { tsconfig: '' } },
      missing: [],
    },
    {
      label: 'tsconfig の先のファイルが無い',
      files: { [`${SHARED}/package.json`]: { tsconfig: './x.json' } },
      missing: [`${SHARED}/x.json`],
    },
    {
      label: 'tsconfig に拡張子が無く、補った名前のファイルだけがある',
      files: { [`${SHARED}/package.json`]: { tsconfig: './base' }, [`${SHARED}/base.json`]: {} },
      missing: [`${SHARED}/base`],
    },
  ])(
    '$labelパッケージの名前だけの指定は、先に探した今は無いファイルと、そのパッケージの tsconfig.json を返す',
    ({ files, missing }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: NAME },
        [`${SHARED}/tsconfig.json`]: {},
        ...files,
      });
      linkPackage(cwd, NAME, join(cwd, SHARED));

      expect(collectBeyondRoot(cwd)).toEqual(
        [`${NAME}.json`, ...missing, `${SHARED}/tsconfig.json`].toSorted(),
      );
    },
  );

  it.each([
    { label: 'ディレクトリは残っている', remaining: { [`${SHARED}/package.json`]: {} }, hops: [] },
    { label: 'ディレクトリごと無く、リンクが切れている', remaining: {}, hops: [] },
    { label: '切れたリンクが 2 段ある', remaining: {}, hops: ['links/tsconfig'] },
  ])(
    '名前で指した先のファイルが無くても、$label案件で、実体があった場所を返す',
    ({ remaining, hops }) => {
      const cwd = createProject({ 'tsconfig.json': { extends: `${NAME}/base` }, ...remaining });
      mkdirSync(join(cwd, 'packages'), { recursive: true });
      const targets = [...hops, SHARED];
      targets.forEach((target, index) => {
        const link = join(cwd, targets[index - 1] ?? join('node_modules', NAME));
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(relative(dirname(link), join(cwd, target)), link);
      });

      expect(collectBeyondRoot(cwd)).toEqual([
        `${NAME}/base.json`,
        `${SHARED}/base.json`,
        `${SHARED}/base/tsconfig.json`,
      ]);
    },
  );

  it('スコープのディレクトリもリンクなら、切れた相対リンクを、リンクの実体がある場所から読む', () => {
    const cwd = createProject({ 'tsconfig.json': { extends: `${NAME}/base.json` } });
    mkdirSync(join(cwd, 'a/b/scope'), { recursive: true });
    mkdirSync(join(cwd, 'node_modules'));
    symlinkSync(join(cwd, 'a/b/scope'), join(cwd, 'node_modules/@acme'));
    symlinkSync('../../../packages/tsconfig', join(cwd, 'a/b/scope/tsconfig'));

    expect(collectBeyondRoot(cwd)).toContain(`${SHARED}/base.json`);
  });

  it.each([
    { label: '先頭に BOM がある', content: '\ufeff{"tsconfig":"./base.json"}' },
    { label: 'コメントがある', content: '{"tsconfig":"./base.json"/* base */}' },
    { label: '末尾にカンマがある', content: '{"tsconfig":"./base.json",}' },
  ])(
    '$label package.json は、Playwright と同じく読めないものとして扱い、パッケージの tsconfig.json を返す',
    ({ content }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: NAME },
        [`${SHARED}/package.json`]: content,
        [`${SHARED}/base.json`]: {},
        [`${SHARED}/tsconfig.json`]: {},
      });
      linkPackage(cwd, NAME, join(cwd, SHARED));

      expect(collectBeyondRoot(cwd)).toEqual([`${NAME}.json`, `${SHARED}/tsconfig.json`]);
    },
  );

  it('見つけた候補より後の候補は返さない', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: `${NAME}/base` },
      [`${SHARED}/base.json`]: {},
      [`${SHARED}/base/tsconfig.json`]: {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectBeyondRoot(cwd)).toEqual([`${NAME}/base.json`, `${SHARED}/base.json`]);
  });

  it('自分を指すリンクでも、落ちずに終わる', () => {
    const cwd = createProject({ 'tsconfig.json': { extends: [`${NAME}/base.json`, './loop/x'] } });
    linkPackage(cwd, NAME, join(cwd, 'node_modules', NAME));
    symlinkSync('loop/next', join(cwd, 'loop'));

    expect(collectBeyondRoot(cwd)).toContain(`${NAME}/base.json`);
  });

  it.each([
    {
      label: 'リンクの側の場所から上がった先',
      reference: '../../../configs/shared.json',
      expected: ['configs/shared.json'],
    },
    { label: '実体の場所から上がった先', reference: '../other/base.json', expected: [] },
  ])(
    '実体のファイルから .. で上がる指定は、Playwright と同じくリンクの側の場所からたどる（$label）',
    ({ reference, expected }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: `${NAME}/base.json` },
        [`${SHARED}/base.json`]: { extends: reference },
        'packages/other/base.json': {},
        'configs/shared.json': {},
      });
      linkPackage(cwd, NAME, join(cwd, SHARED));

      expect(collectBeyondRoot(cwd)).toEqual([
        `${NAME}/base.json`,
        ...expected,
        `${SHARED}/base.json`,
      ]);
    },
  );

  it.each([
    {
      label: 'リンクの側の場所から上がった先',
      reference: '../../../../../../../../../configs/shared.json',
      found: ['configs/shared.json'],
    },
    { label: '実体の場所から上がった先', reference: '../other/base.json', found: [] },
  ])(
    '別々のパッケージを 3 つくぐった先の .. も、リンクの側の場所からたどる（$label）',
    ({ reference, found }) => {
      const cwd = createProject({
        'tsconfig.json': { extends: '@acme/a/base.json' },
        'packages/a/base.json': { extends: '@acme/b/base.json' },
        'packages/b/base.json': { extends: '@acme/c/base.json' },
        'packages/c/base.json': { extends: reference },
        'packages/other/base.json': {},
        'configs/shared.json': {},
      });
      linkPackage(cwd, '@acme/a', join(cwd, 'packages/a'));
      linkPackage(join(cwd, 'packages/a'), '@acme/b', join(cwd, 'packages/b'));
      linkPackage(join(cwd, 'packages/b'), '@acme/c', join(cwd, 'packages/c'));

      const unlinked = ['configs/shared.json', 'packages/other/base.json'];
      expect(collectBeyondRoot(cwd)).toContain('packages/c/base.json');
      expect(collectBeyondRoot(cwd).filter((path) => unlinked.includes(path))).toEqual(found);
    },
  );

  it.each([
    {
      label: 'リンクの側の場所から上がった先',
      reference: '../../../configs/shared.json',
      found: ['configs/shared.json'],
    },
    { label: '実体の場所から上がった先', reference: '../other/base.json', found: [] },
  ])(
    'リンクをくぐらないファイルを 1,001 個読んだ後でも、.. はリンクの側の場所からたどる（$label）',
    ({ reference, found }) => {
      const plain = Array.from({ length: 1001 }, (_, index) => `plain/${index}.json`);
      const cwd = createProject({
        'tsconfig.json': { extends: [...plain.map((path) => `./${path}`), './first.json'] },
        ...Object.fromEntries(plain.map((path) => [path, {}])),
        'first.json': { extends: './second.json' },
        'second.json': { extends: `${NAME}/base.json` },
        [`${SHARED}/base.json`]: { extends: reference },
        'packages/other/base.json': {},
        'configs/shared.json': {},
      });
      linkPackage(cwd, NAME, join(cwd, SHARED));

      const unlinked = ['configs/shared.json', 'packages/other/base.json'];
      expect(collectBeyondRoot(cwd)).toContain(`${SHARED}/base.json`);
      expect(collectBeyondRoot(cwd).filter((path) => unlinked.includes(path))).toEqual(found);
    },
  );

  it.each([
    { depth: 4, missing: 0 },
    { depth: 12, missing: 0 },
    { depth: 4, missing: 300 },
  ])(
    'リンクを $depth 回くぐった先でも、.. はリンクの側の場所からたどる（今は無いファイルの指定が $missing 個）',
    ({ depth, missing }) => {
      const climb = '../'.repeat(depth * 2);
      const absent = Array.from({ length: missing }, (_, index) => `./absent-${index}.json`);
      const cwd = createProject({
        'tsconfig.json': { extends: [...absent, 'p/1.json'] },
        ...Object.fromEntries(
          Array.from({ length: depth }, (_, index) => [
            `packages/p/${index + 1}.json`,
            {
              extends: [
                ...absent,
                index + 1 === depth ? `${climb}configs/shared.json` : `p/${index + 2}.json`,
              ],
            },
          ]),
        ),
        'configs/shared.json': {},
      });
      linkPackage(cwd, 'p', join(cwd, 'packages/p'));
      linkPackage(join(cwd, 'packages/p'), 'p', join(cwd, 'packages/p'));

      expect(collectBeyondRoot(cwd)).toContain('configs/shared.json');
    },
  );

  it('自分を名前で指し続けるパッケージでは、リンクが多すぎて開けないパスの実体を返さない', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: 'p/base' },
      'packages/p/base.json': { extends: 'p/base' },
      'packages/p/base/tsconfig.json': {},
    });
    linkPackage(cwd, 'p', join(cwd, 'packages/p'));
    linkPackage(join(cwd, 'packages/p'), 'p', join(cwd, 'packages/p'));

    expect(collectBeyondRoot(cwd)).toEqual([
      'p/base.json',
      'packages/p/base.json',
      'packages/p/p/base.json',
    ]);
  });

  const createSharedChain = (count: number): DirectoryPath => {
    const cwd = createProject({
      'tsconfig.json': { extends: `${NAME}/0.json` },
      ...Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `${SHARED}/${index}.json`,
          { extends: index + 1 < count ? `./${index + 1}.json` : '../../../configs/last.json' },
        ]),
      ),
      'configs/last.json': { extends: './next.json' },
      'configs/next.json': {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));
    return cwd;
  };

  it.each([100, 101, 102, 999, 1000])(
    'リンク越しに %d 個のファイルを順に読んでも、最後の .. までリンクの側の場所からたどる',
    (count) => {
      const paths = collectBeyondRoot(createSharedChain(count));

      expect(paths.filter((path) => path.startsWith(`${SHARED}/`))).toHaveLength(count);
      expect(paths.filter((path) => path.startsWith('configs/'))).toEqual([
        'configs/last.json',
        'configs/next.json',
      ]);
    },
  );

  it('リンク越しに読むファイルが 1,001 個になると、確かめ切れないものとして、実体のファイルを返す', () => {
    const paths = collectTsconfigPaths(createSharedChain(1001), [])._unsafeUnwrapErr();

    expect(paths.toSorted()).toEqual(
      Array.from({ length: 1001 }, (_, index) => `${SHARED}/${index}.json`).toSorted(),
    );
  });

  const createPackagesSharingConfig = (count: number): DirectoryPath => {
    const names = Array.from({ length: count }, (_, index) => `packages/p${index}`);
    const cwd = createProject({
      'tsconfig.json': { references: names.map((name) => ({ path: `./${name}/tsconfig.json` })) },
      ...Object.fromEntries(
        names.flatMap((name) => [
          [`${name}/tsconfig.json`, { extends: `${NAME}/a.json` }],
          [`${name}/configs/own.json`, {}],
        ]),
      ),
      [`${SHARED}/a.json`]: { extends: './b.json' },
      [`${SHARED}/b.json`]: { extends: './c.json' },
      [`${SHARED}/c.json`]: { extends: './d.json' },
      [`${SHARED}/d.json`]: { extends: '../../../configs/own.json' },
    });
    names.forEach((name) => {
      linkPackage(join(cwd, name), NAME, join(cwd, SHARED));
    });
    return cwd;
  };

  it('250 個のパッケージが 4 段の共有設定を読んでも（リンク越しに 1,000 個）、それぞれの側の設定をすべて返す', () => {
    expect(
      collectBeyondRoot(createPackagesSharingConfig(250)).filter((path) =>
        path.endsWith('/configs/own.json'),
      ),
    ).toHaveLength(250);
  });

  it('251 個のパッケージが 4 段の共有設定を読むと、同じ実体のファイルでもリンク越しの数で数えて止める', () => {
    expect(
      collectTsconfigPaths(createPackagesSharingConfig(251), [])._unsafeUnwrapErr().toSorted(),
    ).toEqual(['a', 'b', 'c', 'd'].map((name) => `${SHARED}/${name}.json`));
  });

  it('1,001 個のファイルが同じファイルをリンク越しに指しても、1 個と数える', () => {
    const plain = Array.from({ length: 1001 }, (_, index) => `plain/${index}.json`);
    const cwd = createProject({
      'tsconfig.json': { extends: plain.map((path) => `./${path}`) },
      ...Object.fromEntries(
        plain.map((path) => [path, { extends: `../node_modules/${NAME}/base.json` }]),
      ),
      [`${SHARED}/base.json`]: { extends: '../../../configs/shared.json' },
      'configs/shared.json': {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectBeyondRoot(cwd)).toContain('configs/shared.json');
  });

  it('リンクの先のファイルどうしが指し合っていても、同じファイルを数え直さずに終わる', () => {
    const cwd = createProject({
      'tsconfig.json': { extends: `${NAME}/a.json` },
      [`${SHARED}/a.json`]: { extends: './b.json' },
      [`${SHARED}/b.json`]: { extends: ['./a.json', '../../../configs/shared.json'] },
      'configs/shared.json': {},
    });
    linkPackage(cwd, NAME, join(cwd, SHARED));

    expect(collectBeyondRoot(cwd)).toEqual([
      `${NAME}/a.json`,
      'configs/shared.json',
      `${SHARED}/a.json`,
      `${SHARED}/b.json`,
    ]);
  });

  it('リンク越しに読む実体が案件の外にあれば、確かめ切れないものとして、リンクの側のパスを返す', () => {
    const outside = createProject(
      Object.fromEntries(
        Array.from({ length: 1001 }, (_, index) => [
          `${index}.json`,
          { extends: `./${index + 1}.json` },
        ]),
      ),
    );
    const cwd = createProject({ 'tsconfig.json': { extends: './shared/0.json' } });
    symlinkSync(outside, join(cwd, 'shared'));

    expect(collectTsconfigPaths(cwd, [])._unsafeUnwrapErr()).toContain('shared/0.json');
  });

  it('リンク越しに指し合う組み合わせが増え続けるなら、確かめ切れないものとして終わる', {
    timeout: 20_000,
  }, () => {
    const names = ['a', 'b'];
    const cwd = createProject({
      'tsconfig.json': { extends: ['a/base.json', './l/r/l/base.json'] },
      ...Object.fromEntries(
        names.map((name) => [
          `packages/${name}/base.json`,
          { extends: ['a/base.json', 'b/base.json', './l/base.json', './r/base.json'] },
        ]),
      ),
      'base.json': { extends: ['./l/base.json', './r/base.json'] },
    });
    linkPackage(cwd, 'a', join(cwd, 'packages/a'));
    names.forEach((owner) => {
      names.forEach((name) => {
        linkPackage(join(cwd, 'packages', owner), name, join(cwd, 'packages', name));
      });
    });
    symlinkSync('.', join(cwd, 'l'));
    symlinkSync('.', join(cwd, 'r'));

    expect(collectTsconfigPaths(cwd, [])._unsafeUnwrapErr().toSorted()).toEqual([
      'base.json',
      'packages/a/base.json',
      'packages/b/base.json',
    ]);
  });

  it('リンクの先の実体のファイルからも、先へたどる', () => {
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

    expect(collectFrom(cwd, ['e2e/tsconfig.json'])).toEqual([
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
