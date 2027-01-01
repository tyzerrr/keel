import { describe, expect, it } from 'vitest';
import {
  findPathCaseProblems,
  INSPECTED_EXTENSIONS,
  RULED_DIRECTORY_NAMES,
} from './lint-config-path-case.ts';
import { type PathListing, ProjectPathSchema } from './lint-config.type.ts';

const find = (paths: readonly string[], source: PathListing['source'] = 'git'): readonly string[] =>
  findPathCaseProblems({ source, files: paths.map((path) => ProjectPathSchema.parse(path)) });

const newExtensionMessage = (path: string, extension: string): string =>
  `${path}: 拡張子は .${extension}（半角の小文字だけ）にしてください。綴りが違うと、keel の規則がこのファイルに当たりません。名前を変えてください（Git に入っているものは git mv で変えます）`;

const newDirectoryMessage = (path: string, name: string): string =>
  `${path}: ディレクトリ名は ${name}（半角の小文字だけ）にしてください。綴りが違うと、場所で決まる keel の規則がこの下のファイルに当たりません。名前を変えてください（Git に入っているものは git mv で変えます。大文字と小文字を区別しないファイルシステムでは、別の名前を経由して 2 回に分けます）`;

const newCollisionMessage = (paths: readonly string[]): string =>
  `${paths.join(', ')}: 大文字と小文字（または文字の合成の仕方）だけが違うパスです。区別しないファイルシステムでは同じものになり、手元と CI で検査の結果が変わります。1 つだけを残すか、別の名前に変えてください`;

const UNRELATED_CHARACTERS = ['-', 'x'];

const listNamesOffByOneCharacter = (name: string): readonly string[] =>
  Array.from({ length: name.length + 1 }, (_, index) => index).flatMap((index) => {
    const head = name.slice(0, index);
    const tail = name.slice(index);
    return [
      ...UNRELATED_CHARACTERS.map((character) => `${head}${character}${tail}`),
      ...['', ...UNRELATED_CHARACTERS].map((character) => `${head}${character}${tail.slice(1)}`),
    ];
  });

describe('keel が検査する拡張子の、綴りが違うファイル', () => {
  it.each([
    ['bad.TS', 'ts'],
    ['bad.Ts', 'ts'],
    ['bad.t\u017F', 'ts'],
    ['bad.TSX', 'tsx'],
    ['bad.Mts', 'mts'],
    ['bad.cT\u017F', 'cts'],
    ['bad.JS', 'js'],
    ['bad.jSx', 'jsx'],
    ['bad.MJS', 'mjs'],
    ['bad.CJS', 'cjs'],
    ['bad.test.TS', 'ts'],
  ])('%s を、.%s への直し方を添えて断る', (name, extension) => {
    const path = `apps/api/src/domain/${name}`;

    expect(find([path])).toEqual([newExtensionMessage(path, extension)]);
  });

  it.each([
    'apps/api/src/domain/bad.ts',
    'apps/web/src/shared/Button.tsx',
    'README.md',
    'README.MD',
    'notes.TXT',
    'assets/Logo.PNG',
    'package.JSON',
    'LICENSE',
    'TS',
    '.TS',
  ])('%s は通す', (path) => {
    expect(find([path])).toEqual([]);
  });

  it.each(INSPECTED_EXTENSIONS)('.%s と 1 文字だけ違う拡張子は、大文字でも通す', (extension) => {
    const others = listNamesOffByOneCharacter(extension).filter(
      (name) => !INSPECTED_EXTENSIONS.includes(name),
    );

    expect(others).not.toEqual([]);
    expect(find(others.map((name) => `bad.${name.toUpperCase()}`))).toEqual([]);
  });
});

describe('keel の規則がパスで当てているディレクトリの、綴りが違う階層', () => {
  it.each([
    ['apps/api/SRC/x.ts', 'apps/api/SRC', 'src'],
    ['Apps/api/src/x.ts', 'Apps', 'apps'],
    ['apps/API/src/x.ts', 'apps/API', 'api'],
    ['apps/api/\u017Frc/x.ts', 'apps/api/\u017Frc', 'src'],
    ['apps/api/di\uFB06/x.ts', 'apps/api/di\uFB06', 'dist'],
    ['apps/api/src/__QA/seed.ts', 'apps/api/src/__QA', '__qa'],
    ['apps/web/src/features/SRC/x.ts', 'apps/web/src/features/SRC', 'src'],
    ['Docs/guide.md', 'Docs', 'docs'],
  ])('%s の %s を、%s への直し方を添えて断る', (path, directory, name) => {
    expect(find([path])).toEqual([newDirectoryMessage(directory, name)]);
  });

  it.each(RULED_DIRECTORY_NAMES)('一覧の %s は、大文字にすると断り、そのままなら通す', (name) => {
    const upper = name.toUpperCase();

    expect(find([`tools/${upper}/a.txt`])).toEqual([newDirectoryMessage(`tools/${upper}`, name)]);
    expect(find([`tools/${name}/a.txt`])).toEqual([]);
  });

  it.each([
    'apps/web/src/routes/$invoiceId/index.tsx',
    'apps/web/src/shared/SRC',
    'assets/Images/a.png',
  ])('%s は通す', (path) => {
    expect(find([path])).toEqual([]);
  });

  it.each(RULED_DIRECTORY_NAMES)('%s と 1 文字だけ違う名前は、大文字でも通す', (name) => {
    const others = listNamesOffByOneCharacter(name).filter(
      (other) => other !== '' && !RULED_DIRECTORY_NAMES.includes(other),
    );

    expect(others).not.toEqual([]);
    expect(find([...new Set(others)].map((other) => `${other.toUpperCase()}/a.txt`))).toEqual([]);
  });

  it('同じ階層にファイルがいくつあっても、階層ごとに 1 行にする', () => {
    expect(find(['apps/API/SRC/a.ts', 'apps/API/SRC/b.ts', 'apps/API/c.ts'])).toEqual([
      newDirectoryMessage('apps/API', 'api'),
      newDirectoryMessage('apps/API/SRC', 'src'),
    ]);
  });
});

describe('大文字と小文字だけが違うパス', () => {
  it.each([
    ['ファイル', ['apps/a.ts', 'apps/A.ts'], [['apps/A.ts', 'apps/a.ts']]],
    ['階層', ['apps/x/a.ts', 'apps/X/b.ts'], [['apps/X', 'apps/x']]],
    ['3 つ', ['x/ab.md', 'x/AB.md', 'x/Ab.md'], [['x/AB.md', 'x/Ab.md', 'x/ab.md']]],
    ['ファイルと階層', ['x/a', 'x/A/b.md'], [['x/A', 'x/a']]],
    ['ſ', ['x/s.md', 'x/\u017F.md'], [['x/s.md', 'x/\u017F.md']]],
    ['ケルビン記号', ['x/k.md', 'x/\u212A.md'], [['x/k.md', 'x/\u212A.md']]],
    ['合成済みと分解した é', ['x/\u00E9.md', 'x/e\u0301.md'], [['x/e\u0301.md', 'x/\u00E9.md']]],
    [
      '結合文字の順番が違う ά と ι',
      ['x/\u03B1\u0345\u0301.md', 'x/\u03B1\u0301\u0345.md'],
      [['x/\u03B1\u0301\u0345.md', 'x/\u03B1\u0345\u0301.md']],
    ],
    [
      '結合文字の一部だけを合成した ᾴ',
      ['x/\u1FB3\u0301.md', 'x/\u03AC\u0345.md'],
      [['x/\u03AC\u0345.md', 'x/\u1FB3\u0301.md']],
    ],
    ['ß と SS', ['x/\u00DF.md', 'x/SS.md'], [['x/SS.md', 'x/\u00DF.md']]],
    ['ß と ẞ', ['x/\u00DF.md', 'x/\u1E9E.md'], [['x/\u00DF.md', 'x/\u1E9E.md']]],
    [
      '階層と、その中のファイルの両方',
      ['x/A.md', 'X/a.md'],
      [
        ['X', 'x'],
        ['X/a.md', 'x/A.md'],
      ],
    ],
  ])('%s がぶつかると、ぶつかるパスを 1 行に並べて断る', (_, paths, collisions) => {
    expect(find(paths)).toEqual(collisions.map(newCollisionMessage));
  });

  it.each([
    [['x/ab.md', 'x/AB.md', 'y/c.md', 'x/Ab.md', 'x/aB.md']],
    [['x/aB.md', 'x/Ab.md', 'x/AB.md', 'y/c.md', 'x/ab.md']],
    [['y/c.md', 'x/Ab.md', 'x/ab.md', 'x/aB.md', 'x/AB.md']],
  ])('4 つがぶつかるとき、一覧の順番が %j でも、同じ 1 行にする', (paths) => {
    expect(find(paths)).toEqual([
      newCollisionMessage(['x/AB.md', 'x/Ab.md', 'x/aB.md', 'x/ab.md']),
    ]);
  });

  it('階層だけがぶつかるときは、中の同じ名前のファイルを繰り返さない', () => {
    expect(find(['x/a.md', 'X/a.md'])).toEqual([newCollisionMessage(['X', 'x'])]);
  });

  it.each([
    ['別の名前', ['x/a.ts', 'x/b.ts', 'y/a.ts', 'y/A-b.ts']],
    ['同じパスの重複', ['x/a.ts', 'x/a.ts']],
    ['点のない ı と i', ['x/\u0131.md', 'x/i.md']],
  ])('%s はぶつからない', (_, paths) => {
    expect(find(paths)).toEqual([]);
  });
});

describe('検査する範囲と並べ方', () => {
  it('3 種類を同じ実行でまとめて、パスの順に並べる', () => {
    expect(
      find(['packages/shared/src/z.TS', 'e2e/A.ts', 'apps/api/SRC/b.CTS', 'e2e/a.ts']),
    ).toEqual([
      newDirectoryMessage('apps/api/SRC', 'src'),
      newExtensionMessage('apps/api/SRC/b.CTS', 'cts'),
      newCollisionMessage(['e2e/A.ts', 'e2e/a.ts']),
      newExtensionMessage('packages/shared/src/z.TS', 'ts'),
    ]);
  });

  it('マージの衝突などで同じパスが一覧に何度あっても、1 行だけ出す', () => {
    expect(find(['x/bad.TS', 'x/bad.TS', 'x/bad.TS'])).toEqual([
      newExtensionMessage('x/bad.TS', 'ts'),
    ]);
  });

  it('ディスクの一覧では、綴りだけを見て、ぶつかるパスは判定しない', () => {
    expect(find(['x/a.TS', 'x/A.ts', 'X/SRC/b.ts'], 'disk')).toEqual([
      newDirectoryMessage('X/SRC', 'src'),
      newExtensionMessage('x/a.TS', 'ts'),
    ]);
  });

  it.each(['docs', 'apps/api/dist', 'node_modules/a', '.keel/runs'])(
    'keel が検査しない %s の中は、綴りを見ない',
    (directory) => {
      expect(find([`${directory}/SRC/a.TS`])).toEqual([]);
    },
  );

  it('keel が検査しないディレクトリの中でも、ぶつかるパスは断る', () => {
    expect(find(['docs/a.md', 'docs/A.md'])).toEqual([
      newCollisionMessage(['docs/A.md', 'docs/a.md']),
    ]);
  });
});
