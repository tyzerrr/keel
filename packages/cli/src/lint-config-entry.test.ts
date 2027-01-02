import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { runExec } from './runner.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../config');
const APP = 'apps/api/package.json';
const SHARED = 'packages/shared/package.json';
const ROOT = 'package.json';
const ENTRY_KEYS = [
  'main',
  'module',
  'browser',
  'jsnext:main',
  'jsnext',
  'types',
  'typings',
  'typesVersions',
  'exports',
  'imports',
];

const tempDirs: string[] = [];

const checkRawManifest = async (path: string, text: string): Promise<readonly string[]> => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-lint-entry-'));
  tempDirs.push(cwd);
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  writeFileSync(join(cwd, 'package.json'), '{ "devDependencies": { "@keel/config": "^0.1.0" } }');
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
  const [check] = (
    await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix: true, exec: runExec })
  )._unsafeUnwrap();
  return check?.stderr.split('\n').filter((line) => line !== '') ?? ['チェックがありません'];
};

const checkManifest = (path: string, manifest: unknown): Promise<readonly string[]> =>
  checkRawManifest(path, JSON.stringify(manifest));

const newProblem = (path: string, key: string, target: string): string =>
  `${path}: ${key} の ${target} は、src の中のファイルを指す書き方になっていません。"./src/index.ts" のように ./src/ から始め、名前には半角の英数字と . _ - @ $ + だけを使ってください（* は使えません。入口は 1 つずつ書いてください）`;

const newNameProblem = (key: string, name: string): string =>
  `${APP}: ${key} の ${name} は、名前に * を含むので使えません。* を使わずに、入口を 1 つずつ書いてください（行き先が null の行は、そのまま書けます）`;

const newEscapeProblem = (key: string): string =>
  `${APP}: ${key} のキーをエスケープして書いています。キーは "${key}" とそのまま書いてください`;

const newRepeatProblem = (key: string): string =>
  `${APP}: ${key} を 2 回以上書いています。1 回だけにしてください`;

const newRepeatedNameProblem = (key: string, name: string, path: string = APP): string =>
  `${path}: ${key} の中に、${name} を 2 回以上書いています。1 回だけにしてください`;

const MISSING_EXPORTS = `${SHARED}: exports が書かれていません。packages の下のパッケージには、"exports": { ".": "./src/index.ts" } のように exports を書いてください（null・false は、書いていないのと同じです）`;

const ROOT_EXPORTS = `${ROOT}: ルートの package.json には exports を書けません。exports の行を消してください`;

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('package.json の入口', () => {
  it.each([
    { name: '@example/shared', scripts: { build: 'node scripts/build.ts' } },
    { exports: './src/index.ts' },
    { exports: { '.': './src/index.ts', './money': './src/money.ts' } },
    { exports: { '.': { types: './src/index.ts', default: ['./src/index.ts'] } } },
    { exports: { '.': './src/index.ts', './internal/*': null } },
    { exports: { '.': './src/index.ts', './internal/*': false } },
    {
      exports: {
        '.': './src/index.ts',
        './a/*': [],
        './b/*': {},
        './c/*': { node: null, default: null },
      },
    },
    { typesVersions: { '*': { '*': ['./src/index.ts'] } } },
    { browser: { './src/*.ts': './src/b.ts' } },
    { main: './src/index.ts', types: './src/index.ts' },
    { imports: { '#money': './src/money.ts' } },
    { browser: { './src/node.ts': './src/browser.ts', './src/fs.ts': false } },
    { exports: './src/a..b/.hidden.ts' },
  ])('src の中だけを指す %j は通す', async (manifest) => {
    expect(await checkManifest(APP, manifest)).toEqual([]);
  });

  it('$ で始まる名前と、. + @ - _ を含む名前は通す', async () => {
    expect(await checkManifest(APP, { exports: './src/routes/$id.a+b@c-d_e.ts' })).toEqual([]);
  });

  it.each(ENTRY_KEYS)('%s が src の外を指していたら、直し方を添えて断る', async (key) => {
    expect(await checkManifest(APP, { [key]: './lib/index.ts' })).toEqual([
      newProblem(APP, key, '"./lib/index.ts"'),
    ]);
  });

  it('条件・配列・入れ子のどの枝も見て、1 つの行き先に 1 行出す', async () => {
    expect(
      await checkManifest(APP, {
        exports: {
          '.': { types: './src/index.ts', default: './lib/a.ts' },
          './b': ['./src/b.ts', './lib/b.ts'],
          './c': { node: { import: './lib/c.ts' } },
        },
      }),
    ).toEqual(
      ['"./lib/a.ts"', '"./lib/b.ts"', '"./lib/c.ts"'].map((target) =>
        newProblem(APP, 'exports', target),
      ),
    );
  });

  it.each([
    './src',
    './src/',
    './src/a/',
    './SRC/index.ts',
    'x./src/index.ts',
    './srcs/index.ts',
    './lib/src/index.ts',
    '../src/index.ts',
    '/src/index.ts',
    './src/../lib/index.ts',
    './src/a/../../lib/index.ts',
    './src/./index.ts',
    './src/..',
    './src/%2e%2e/lib/index.ts',
    './src\\..\\lib\\index.ts',
    './src/..\\lib\\index.ts',
    './src/a\n/../../lib/index.ts',
    './src/a\u2028/../../lib/index.ts',
    './src/a\u2029/../../lib/index.ts',
    './src/.\t./lib/x.js',
    './src/.\n./lib/x.js',
    './src/.\r./lib/x.js',
    './src/a b.ts',
    './src//index.ts',
    './src/a?b.ts',
    './src/a#b.ts',
    './src/日本語.ts',
    './src/a😀b.ts',
    './src/*.ts',
    './src/*',
    './src/.*',
    './src/..*',
    'src/index.ts',
    'zod',
    '',
    0,
    1,
    true,
  ])('%j は src の中のファイルとして扱わない', async (target) => {
    expect(await checkManifest(APP, { exports: { '.': target } })).toEqual([
      newProblem(APP, 'exports', JSON.stringify(target)),
    ]);
  });

  it('名前に使える文字は、半角の英数字と、決まった記号だけ', async () => {
    const characters = Array.from({ length: 65_536 }, (_, code) => String.fromCharCode(code));
    const newTarget = (character: string): string => `./src/a${character}b.ts`;

    const problems = await checkManifest(APP, {
      exports: Object.fromEntries(
        characters.map((character, index) => [`./k${String(index)}`, newTarget(character)]),
      ),
    });

    const rejected = new Set(problems);
    const accepted = characters.filter(
      (character) =>
        !rejected.has(newProblem(APP, 'exports', JSON.stringify(newTarget(character)))),
    );
    expect(accepted.join('')).toBe(
      '$+-./0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz',
    );
    expect(problems).toHaveLength(65_536 - 69);
  });

  it.each([
    [
      { exports: { './*': './src/*.ts' } },
      [newProblem(APP, 'exports', '"./src/*.ts"'), newNameProblem('exports', '"./*"')],
    ],
    [
      { imports: { '#lib/*': './src/*' } },
      [newProblem(APP, 'imports', '"./src/*"'), newNameProblem('imports', '"#lib/*"')],
    ],
    [
      { typesVersions: { '*': { '*': ['./src/*'] } } },
      [newProblem(APP, 'typesVersions', '"./src/*"')],
    ],
  ])('%j は、行き先に * が入っているので断る', async (manifest, problems) => {
    expect(await checkManifest(APP, manifest)).toEqual(problems);
  });

  it.each([
    [{ exports: { './*': './src/index.ts' } }, 'exports', ['"./*"']],
    [{ imports: { '#lib/*': './src/index.ts' } }, 'imports', ['"#lib/*"']],
    [{ imports: { '#lib/*': { node: ['./src/index.ts'] } } }, 'imports', ['"#lib/*"']],
    [{ imports: { '#lib/*': [null, './src/index.ts'] } }, 'imports', ['"#lib/*"']],
    [{ exports: { './a/*.js': './src/index.ts' } }, 'exports', ['"./a/*.js"']],
    [{ exports: { '.': { 'a*': './src/index.ts' } } }, 'exports', ['"a*"']],
    [{ exports: { '.': [{ 'a*': './src/index.ts' }] } }, 'exports', ['"a*"']],
    [
      { exports: { './b/*': './src/b.ts', './a/*': { 'c*': './src/a.ts' } } },
      'exports',
      ['"./b/*"', '"./a/*"', '"c*"'],
    ],
  ])('%j は、名前に * が入っているので断る', async (manifest, key, names) => {
    expect(await checkManifest(APP, manifest)).toEqual(
      names.map((name) => newNameProblem(key, name)),
    );
  });

  it('行き先の問題を全部出した後に、名前の問題を出す', async () => {
    expect(
      await checkManifest(APP, {
        imports: { '#a/*': './lib/a.ts' },
        exports: { './b/*': './lib/b.ts' },
      }),
    ).toEqual([
      newProblem(APP, 'exports', '"./lib/b.ts"'),
      newProblem(APP, 'imports', '"./lib/a.ts"'),
      newNameProblem('exports', '"./b/*"'),
      newNameProblem('imports', '"#a/*"'),
    ]);
  });

  it.each(ENTRY_KEYS)('%s を 2 回書いていたら断る', async (key) => {
    expect(await checkRawManifest(APP, `{"${key}":"./src/a.ts","${key}":"./src/b.ts"}`)).toEqual([
      newRepeatProblem(key),
    ]);
  });

  it.each([
    ['{"exports":"./lib/x.js","exports":null}', [newRepeatProblem('exports')]],
    ['{"exports":{".":"./lib/x.js"},"exports":false}', [newRepeatProblem('exports')]],
    ['{"main":"./lib/x.js","main":null}', [newRepeatProblem('main')]],
    ['{"exports"\n  : "./src/a.ts","exports"\n  : "./src/b.ts"}', [newRepeatProblem('exports')]],
    ['{"exports":{"a":["b"]},"exports":"./src/b.ts"}', [newRepeatProblem('exports')]],
    [
      String.raw`{"exports":"./lib/x.js","ex\u0070orts":"./src/index.js"}`,
      [newEscapeProblem('exports'), newRepeatProblem('exports')],
    ],
    [
      String.raw`{"main":"./lib/x.js","m\u0061in":"./src/index.js"}`,
      [newEscapeProblem('main'), newRepeatProblem('main')],
    ],
    [
      String.raw`{"imports":{"#a":"./lib/x.js"},"\u0069mports":{"#a":"./src/index.js"}}`,
      [newEscapeProblem('imports'), newRepeatProblem('imports')],
    ],
    [
      String.raw`{"description":"\"{","exports":"./src/a.ts","exports":"./src/b.ts"}`,
      [newRepeatProblem('exports')],
    ],
    [String.raw`{"ex\u0070orts":"./src/index.ts"}`, [newEscapeProblem('exports')]],
    [String.raw`{"ex\u0070orts":"./lib/x.js"}`, [newEscapeProblem('exports')]],
    [
      '{"imports":null,"imports":{"#a/*":"./lib/a.ts"},"main":"./src/a.ts","main":"./src/b.ts"}',
      [newRepeatProblem('main'), newRepeatProblem('imports')],
    ],
  ])('%s は、キーの書き方の問題だけを出す', async (text, problems) => {
    expect(await checkRawManifest(APP, text)).toEqual(problems);
  });

  it.each([
    '{"types":"./src/index.ts","exports":{".":{"types":"./src/index.ts","default":"./src/index.ts"}}}',
    '{"x":{"exports":1,"exports":2},"exports":"./src/index.ts"}',
    '{"x":[{"exports":1,"exports":2}],"exports":"./src/index.ts"}',
    String.raw`{"description":"\"exports\": \"./lib/x.js\", \"exports\":","exports":"./src/index.ts"}`,
    '{"description":"}{[","exports":"./src/index.ts"}',
    '{"description":"exports","keywords":["exports","main"],"exports":"./src/index.ts"}',
    String.raw`{"d\u0065scription":"a","description":"b","exports":"./src/index.ts"}`,
  ])('%s は、入口のキーを 1 回だけ書いているので通す', async (text) => {
    expect(await checkRawManifest(APP, text)).toEqual([]);
  });

  it('exports の中のキーの書き方は問わず、行き先を見る', async () => {
    expect(await checkRawManifest(APP, String.raw`{"exports":{"\u002e":"./lib/x.js"}}`)).toEqual([
      newProblem(APP, 'exports', '"./lib/x.js"'),
    ]);
  });

  it('imports でも、./ から始まらない行き先を断る', async () => {
    expect(await checkManifest(APP, { imports: { '#lib': 'src/index.ts' } })).toEqual([
      newProblem(APP, 'imports', '"src/index.ts"'),
    ]);
  });

  it.each([
    ['package.json', {}],
    ['apps/api/package.json', {}],
    ['packages/shared/package.json', { exports: './src/index.ts' }],
    ['packages/a*b/package.json', { exports: './src/index.ts' }],
    ['packages/shared/src/money/package.json', {}],
    ['packages/shared/src/package.json', {}],
    ['e2e/package.json', {}],
    ['e2e/support/package.json', {}],
    ['e2e/a\nb/package.json', {}],
    ['apps/api/src/a\nb/package.json', {}],
  ])('%s を見る', async (path, fields) => {
    expect(
      await checkManifest(path, {
        devDependencies: { '@keel/config': '^0.1.0' },
        imports: { '#lib': './lib/index.ts' },
        ...fields,
      }),
    ).toEqual(newProblem(path, 'imports', '"./lib/index.ts"').split('\n'));
  });

  it.each(['scripts/tool/package.json', 'packages/shared/scripts/package.json'])(
    'src と e2e の外にある %s は見ない',
    async (path) => {
      expect(await checkManifest(path, { main: './index.ts' })).toEqual([]);
    },
  );

  it('__proto__ という名前の行き先も見る', async () => {
    expect(await checkRawManifest(APP, '{"exports":{".":{"__proto__":"./lib/x.js"}}}')).toEqual([
      newProblem(APP, 'exports', '"./lib/x.js"'),
    ]);
  });
});

describe('packages の下のパッケージの exports', () => {
  it.each([{}, { main: './src/index.ts' }, { exports: null }, { exports: false }])(
    '%j は、exports が書かれていないので断る',
    async (manifest) => {
      expect(await checkManifest(SHARED, manifest)).toEqual([MISSING_EXPORTS]);
    },
  );

  it('行き先と名前の問題を全部出した後に、exports が無いことを出す', async () => {
    expect(
      await checkManifest(SHARED, { main: './lib/x.js', imports: { '#a/*': './src/a.ts' } }),
    ).toEqual([
      newProblem(SHARED, 'main', '"./lib/x.js"'),
      `${SHARED}: imports の "#a/*" は、名前に * を含むので使えません。* を使わずに、入口を 1 つずつ書いてください（行き先が null の行は、そのまま書けます）`,
      MISSING_EXPORTS,
    ]);
  });

  it.each([
    { exports: './src/index.ts' },
    { exports: { '.': './src/index.ts' } },
    { exports: {} },
    { exports: [] },
    { exports: { '.': null } },
  ])('%j は、exports が書かれているので通す', async (manifest) => {
    expect(await checkManifest(SHARED, manifest)).toEqual([]);
  });

  it.each([0, '', true])('exports が %j なら、行き先の問題だけを出す', async (target) => {
    expect(await checkManifest(SHARED, { exports: target })).toEqual([
      newProblem(SHARED, 'exports', JSON.stringify(target)),
    ]);
  });

  it.each(['packages/a b/package.json', 'packages/a\nb/package.json'])(
    '%j でも、exports が無ければ断る',
    async (path) => {
      expect(await checkManifest(path, {})).toEqual(
        MISSING_EXPORTS.replace(SHARED, path).split('\n'),
      );
    },
  );

  it.each([
    'apps/web/package.json',
    'e2e/package.json',
    'packages/shared/src/money/package.json',
    'apps/web/src/packages/shared/package.json',
    'e2e/packages/shared/package.json',
  ])('%s には、exports が無くてもよい', async (path) => {
    expect(await checkManifest(path, {})).toEqual([]);
  });

  it('ルートの package.json には、exports が無くてもよい', async () => {
    expect(await checkManifest(ROOT, { devDependencies: { '@keel/config': '^0.1.0' } })).toEqual(
      [],
    );
  });
});

describe('ルートの package.json の exports', () => {
  const checkRoot = (fields: Readonly<Record<string, unknown>>): Promise<readonly string[]> =>
    checkManifest(ROOT, { devDependencies: { '@keel/config': '^0.1.0' }, ...fields });

  it.each([
    { exports: './src/index.ts' },
    { exports: null },
    { exports: {} },
    { exports: './lib/x.js' },
    { exports: { './*': './lib/x.js' } },
    { exports: { './*': './src/index.ts' } },
  ])('%j は、消すように案内する 1 行だけを出す', async (fields) => {
    expect(await checkRoot(fields)).toEqual([ROOT_EXPORTS]);
  });

  it('ほかのキーの問題を全部出した後に出す', async () => {
    expect(
      await checkRoot({
        exports: './lib/x.js',
        main: './lib/y.js',
        imports: { '#a/*': './src/a.ts' },
      }),
    ).toEqual([
      newProblem(ROOT, 'main', '"./lib/y.js"'),
      `${ROOT}: imports の "#a/*" は、名前に * を含むので使えません。* を使わずに、入口を 1 つずつ書いてください（行き先が null の行は、そのまま書けます）`,
      ROOT_EXPORTS,
    ]);
  });

  it.each([{ imports: { '#a': './src/a.ts' } }, { main: './src/index.ts' }])(
    'ルートでも、%j は通す',
    async (fields) => {
      expect(await checkRoot(fields)).toEqual([]);
    },
  );

  it.each([
    'e2e/package.json',
    'apps/web/package.json',
    'packages/shared/package.json',
    'packages/shared/src/money/package.json',
  ])('%s には、exports を書ける', async (path) => {
    expect(await checkManifest(path, { exports: './src/index.ts' })).toEqual([]);
  });
});

describe('入口のキーの値の中の、同じ名前のキー', () => {
  it.each(ENTRY_KEYS)('%s の中に同じ名前が 2 回在れば断る', async (key) => {
    expect(await checkRawManifest(APP, `{"${key}":{"a":"./lib/x.js","a":"./src/a.ts"}}`)).toEqual([
      newRepeatedNameProblem(key, '"a"'),
    ]);
  });

  it.each([
    [
      '{"exports":{".":"./lib/x.js",".":"./src/index.ts"}}',
      [newRepeatedNameProblem('exports', '"."')],
    ],
    [
      '{"imports":{"#a":"./lib/x.js","#a":"./src/a.ts"}}',
      [newRepeatedNameProblem('imports', '"#a"')],
    ],
    [
      '{"exports":{".":{"import":"./lib/x.js","import":"./src/index.ts"}}}',
      [newRepeatedNameProblem('exports', '"import"')],
    ],
    [
      '{"exports":{".":[{"default":"./lib/x.js","default":"./src/index.ts"}]}}',
      [newRepeatedNameProblem('exports', '"default"')],
    ],
    [
      String.raw`{"exports":{".":"./lib/x.js","\u002e":"./src/index.ts"}}`,
      [newRepeatedNameProblem('exports', '"."')],
    ],
    [
      '{"browser":{"./src/a.ts":"./lib/x.js","./src/a.ts":"./src/b.ts"}}',
      [newRepeatedNameProblem('browser', '"./src/a.ts"')],
    ],
    [
      '{"typesVersions":{"*":{"*":["./lib/x.d.ts"]},"*":{"*":["./src/index.ts"]}}}',
      [newRepeatedNameProblem('typesVersions', '"*"')],
    ],
    [
      '{"exports":{"a:b" \n : "./lib/x.js","a:b"\t:"./src/index.ts"}}',
      [newRepeatedNameProblem('exports', '"a:b"')],
    ],
    [
      String.raw`{"exports":{"\"{":"./lib/x.js","\"{":"./src/index.ts"}}`,
      [newRepeatedNameProblem('exports', String.raw`"\"{"`)],
    ],
    [
      '{"exports":{"__proto__":"./lib/x.js","__proto__":"./src/index.ts"}}',
      [newRepeatedNameProblem('exports', '"__proto__"')],
    ],
    [
      '{"exports":{".":"./src/a.ts",".":"./src/b.ts",".":"./src/c.ts"}}',
      [newRepeatedNameProblem('exports', '"."')],
    ],
    [
      '{"exports":{"./b":{"node":"./src/a.ts","node":"./src/b.ts"},"./a":{"node":"./src/a.ts","node":"./src/b.ts"}}}',
      [newRepeatedNameProblem('exports', '"node"')],
    ],
    [
      '{"exports":{"./b":1,"./a":1,"./a":2,"./b":2}}',
      [newRepeatedNameProblem('exports', '"./b"'), newRepeatedNameProblem('exports', '"./a"')],
    ],
    [
      '{"exports":{"./c":{"node":1,"node":2},"./b":{"z":1},"./b":1}}',
      [newRepeatedNameProblem('exports', '"node"'), newRepeatedNameProblem('exports', '"./b"')],
    ],
    [
      '{"exports":{"2":1,"1":1,"1":2,"2":2}}',
      [newRepeatedNameProblem('exports', '"2"'), newRepeatedNameProblem('exports', '"1"')],
    ],
    [
      '{"imports":{"#a":1,"#a":2},"main":{"b":1,"b":2}}',
      [newRepeatedNameProblem('main', '"b"'), newRepeatedNameProblem('imports', '"#a"')],
    ],
    [
      '{"exports":{".":"./src/a.ts",".":"./src/b.ts"},"exports":"./src/index.ts"}',
      [newRepeatProblem('exports'), newRepeatedNameProblem('exports', '"."')],
    ],
    [
      String.raw`{"ex\u0070orts":{".":"./src/a.ts",".":"./src/b.ts"}}`,
      [newEscapeProblem('exports'), newRepeatedNameProblem('exports', '"."')],
    ],
  ])('%s は、キーの書き方の問題だけを出す', async (text, problems) => {
    expect(await checkRawManifest(APP, text)).toEqual(problems);
  });

  it('行き先の問題と、exports が無いことは、一緒に出さない', async () => {
    expect(
      await checkRawManifest(
        SHARED,
        '{"main":"./lib/x.js","browser":{"a":"./src/a.ts","a":"./src/b.ts"}}',
      ),
    ).toEqual([newRepeatedNameProblem('browser', '"a"', SHARED)]);
  });

  it.each([
    '{"exports":{".":{"default":"./src/a.ts"},"./b":{"default":"./src/b.ts"}}}',
    '{"exports":{".":{".":"./src/index.ts"}}}',
    '{"scripts":{"a":"1","a":"2"},"exports":"./src/index.ts"}',
    String.raw`{"exports":{".":"./src/index.ts"},"description":"{\".\":1,\".\":2}"}`,
    '{"exports":{".":["./src/a.ts","./src/a.ts"]}}',
    '{"main":"./src/index.ts","exports":{".":"./src/index.ts"},"imports":{".":"./src/index.ts"}}',
  ])('%s は、同じオブジェクトに同じ名前が無いので通す', async (text) => {
    expect(await checkRawManifest(APP, text)).toEqual([]);
  });
});
