import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import { QaLocalPathSchema, type QaLocalPaths, QaLocalPathsSchema } from './qa-redact.type.ts';

const newPaths = (params: {
  readonly projects: readonly string[];
  readonly homes: readonly string[];
}): QaLocalPaths => QaLocalPathsSchema.parse(params);

const PATHS = newPaths({ projects: ['/abs/project'], homes: ['/home/tester'] });

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-redact-')));
  tempDirs.push(dir);
  return dir;
};

describe('QaLocalPathSchema', () => {
  it.each(['', '/', '//', '.', 'abs', './abs/project'])(
    '絶対パスでない値やルートそのもの "%s" は受け付けない',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(false);
    },
  );

  it.each(['/.', '/..', '/./', '/a/..', '/a/./b', '/a/../b', '//abs/project'])(
    'ルートや別の場所に縮まり得る、正規化されていない "%s" は受け付けない',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(false);
    },
  );

  it.each(['/.hidden', '/..hidden', '/abs/.config/app', '/abs/a..b', '/abs/project/'])(
    '点を名前に含むだけの絶対パス "%s" は受け付ける',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(true);
    },
  );
});

describe('redactLocalPaths', () => {
  it.each([
    { text: '/abs/project/a.ts', expected: './a.ts' },
    { text: '/abs/project', expected: '.' },
    { text: 'dir=/abs/project/', expected: 'dir=./' },
    { text: '/home/tester/a.ts', expected: '~/a.ts' },
    { text: '/home/tester', expected: '~' },
    { text: 'file:///home/tester/a.ts', expected: 'file://~/a.ts' },
    { text: 'file:///abs/project/a.ts:1', expected: 'file://./a.ts:1' },
    { text: 'logfile:/home/tester/app.log', expected: 'logfile:~/app.log' },
    { text: 'profile:/abs/project/a.ts', expected: 'profile:./a.ts' },
    { text: '(/foo)/../home/tester/a.ts', expected: '(/foo)/..~/a.ts' },
    { text: 'a=/other,b=/../home/tester/a.ts', expected: 'a=/other,b=/..~/a.ts' },
    { text: '../../home/tester/a.ts', expected: '../..~/a.ts' },
    { text: 'at fn (/abs/project/a.ts:1:2)', expected: 'at fn (./a.ts:1:2)' },
    { text: '/abs/project/a.ts:/home/tester/b.ts\n/abs/project', expected: './a.ts:~/b.ts\n.' },
    { text: '/abs/project/abs/project/a.ts', expected: '../a.ts' },
  ])('$text は $expected になる', ({ text, expected }) => {
    expect(redactLocalPaths(text, PATHS)).toBe(expected);
  });

  it.each([
    {
      text: 'https://example.com:8080/home/tester/a',
      expected: 'https://example.com:8080~/a',
    },
    {
      text: 'http://localhost:5173/@fs/abs/project/a.js',
      expected: 'http://localhost:5173/@fs./a.js',
    },
    { text: 'foo/home/tester/a.ts', expected: 'foo~/a.ts' },
    { text: '/dir with space/home/tester/a.ts', expected: '/dir with space~/a.ts' },
    { text: '/home/tester2/a', expected: '~2/a' },
    { text: '/abs/project-old/a.ts', expected: '.-old/a.ts' },
  ])(
    'URL・別のパス・似た名前の途中でも、$text は表記の部分だけを置き換える',
    ({ text, expected }) => {
      expect(redactLocalPaths(text, PATHS)).toBe(expected);
    },
  );

  it('ルート直下の短いプロジェクトは、同じ並びを含む URL のパスも置き換える', () => {
    const paths = newPaths({ projects: ['/app'], homes: ['/root'] });

    expect(redactLocalPaths('http://localhost:3000/app/users /root/a.ts', paths)).toBe(
      'http://localhost:3000./users ~/a.ts',
    );
  });

  it.each([
    '',
    '/',
    '{"a":"/home/other","b":"/../tester/a.ts"}',
    'logfile:/var/log/app.log',
    'profile:/abs/other/a.ts',
    'config_file:config.json',
    '(/foo)/../tester/a.ts',
    'a=/other,b=/../tester/a.ts',
    '/abs/projec/a.ts /home/teste',
    'home/tester/a.ts abs/project/a.ts',
    '/home/x/../tester/a.ts',
    '/home//tester/a.ts',
    '%2Fhome%2Ftester',
    'https://example.com/a?b=c#d',
    '\u001b[31m失敗\u001b[0m\r\n~/a.ts ./b.ts',
  ])('伏せる対象の表記を含まない %j は変えない', (text) => {
    expect(redactLocalPaths(text, PATHS)).toBe(text);
  });

  it('伏せる対象が無ければ何も変えない', () => {
    const text = 'at /abs/project/a.ts /home/tester/b.ts /home/tester';

    expect(redactLocalPaths(text, newPaths({ projects: [], homes: [] }))).toBe(text);
  });

  describe('どの文脈にある、どの表記も残さない', () => {
    const PROJECT_FORMS = [
      '/abs/\u30ac\u30a4\u30c9 (app)+[1]$&',
      '/abs/\u30ab\u3099\u30a4\u30c8\u3099 (app)+[1]$&',
      '/abs/%E3%82%AC%E3%82%A4%E3%83%89%20(app)+%5B1%5D$&',
      '/abs/%E3%82%AB%E3%82%99%E3%82%A4%E3%83%88%E3%82%99%20(app)+%5B1%5D$&',
    ];
    const HOME_FORMS = [
      '/home/caf\u00e9',
      '/home/cafe\u0301',
      '/home/caf%C3%A9',
      '/home/cafe%CC%81',
    ];
    const FORMS = [...PROJECT_FORMS, ...HOME_FORMS];
    const REPLACEMENTS = [
      ...PROJECT_FORMS.map((form) => ({ form, replacement: '.' })),
      ...HOME_FORMS.map((form) => ({ form, replacement: '~' })),
    ];
    const SPELLINGS = [
      {
        spelling: '合成済み（NFC）',
        paths: newPaths({
          projects: ['/abs/\u30ac\u30a4\u30c9 (app)+[1]$&'],
          homes: ['/home/caf\u00e9'],
        }),
      },
      {
        spelling: '分解済み（NFD）',
        paths: newPaths({
          projects: ['/abs/\u30ab\u3099\u30a4\u30c8\u3099 (app)+[1]$&/'],
          homes: ['/home/cafe\u0301/'],
        }),
      },
    ];
    const CONTEXTS: readonly {
      readonly context: string;
      readonly wrap: (path: string) => string;
    }[] = [
      { context: '単独', wrap: (path) => path },
      { context: '引用符', wrap: (path) => `"${path}" '${path}/a.ts' \`${path}\`` },
      { context: '括弧', wrap: (path) => `(${path}) [${path}/a.ts] <${path}> {${path}}` },
      { context: '= の後ろ', wrap: (path) => `HOME=${path} --dir=${path}/` },
      { context: 'コマンドの引数', wrap: (path) => `cc -I${path}/include @${path}/body.json` },
      { context: 'URL', wrap: (path) => `https://example.com:8080${path}/a?b=${path}#${path}` },
      { context: 'file URL', wrap: (path) => `file://${path}/a.ts file://localhost${path}` },
      { context: 'JSON', wrap: (path) => `{"a":"${path}","b":"x\\n${path}/a.ts\\n"}` },
      { context: '日本語', wrap: (path) => `場所は${path}です。${path}、${path}/資料` },
      { context: '色付けの制御文字', wrap: (path) => `\u001b[36m${path}\u001b[0m${path}/a.ts` },
      { context: '行頭と行末', wrap: (path) => `${path}\n${path}/a.ts\r\nat ${path}\n${path}` },
      { context: '英数字や記号の間', wrap: (path) => `x${path}x_${path}_~${path}~.${path}.` },
      { context: 'スラッシュの間', wrap: (path) => `//${path}//../${path}/../${path}/./` },
      { context: '連続', wrap: (path) => `${path}${path}${path}` },
    ];

    it.each(
      SPELLINGS.flatMap(({ spelling, paths }) =>
        CONTEXTS.map(({ context, wrap }) => ({ spelling, paths, context, wrap })),
      ),
    )('$spelling のパス・文脈: $context', ({ paths, wrap }) => {
      REPLACEMENTS.forEach(({ form, replacement }) => {
        const redacted = redactLocalPaths(wrap(form), paths);

        expect(redacted).toBe(wrap(replacement));
        expect(FORMS.filter((candidate) => redacted.includes(candidate))).toEqual([]);
        expect(redactLocalPaths(redacted, paths)).toBe(redacted);
      });
    });
  });

  it('プロジェクトがホーム配下にあるときは、長いプロジェクトの表記を先に当てる', () => {
    const paths = newPaths({ projects: ['/home/tester/client-a/app'], homes: ['/home/tester'] });

    expect(
      redactLocalPaths(
        '/home/tester/client-a/app/a.ts /home/tester/client-a/app /home/tester/client-a',
        paths,
      ),
    ).toBe('./a.ts . ~/client-a');
  });

  it('ホームがプロジェクト配下にあるときは、長いホームの表記を先に当てる', () => {
    const paths = newPaths({ projects: ['/abs/project'], homes: ['/abs/project/home'] });

    expect(redactLocalPaths('/abs/project/home/a.ts /abs/project/b.ts', paths)).toBe(
      '~/a.ts ./b.ts',
    );
  });

  it('実パスが正規のパスを含むときは、並び順によらず長い実パスを先に当てる', () => {
    const text = '/tmp/app/a.ts /private/tmp/app/b.ts';

    expect(
      [
        ['/tmp/app', '/private/tmp/app'],
        ['/private/tmp/app', '/tmp/app'],
      ].map((projects) => redactLocalPaths(text, newPaths({ projects, homes: [] }))),
    ).toEqual(['./a.ts ./b.ts', './a.ts ./b.ts']);
  });

  it('プロジェクトとホームが同じ場所なら、プロジェクトとして扱う', () => {
    const paths = newPaths({ projects: ['/home/tester/'], homes: ['/home/tester'] });

    expect(redactLocalPaths('/home/tester/a.ts', paths)).toBe('./a.ts');
  });

  it('末尾の / の有無によらず同じ結果になる', () => {
    const paths = newPaths({ projects: ['/abs/project//'], homes: ['/home/tester/'] });

    expect(redactLocalPaths('/abs/project/a.ts /home/tester', paths)).toBe('./a.ts ~');
  });

  describe('置き換えで前後がつながって新しくできた表記も残さない', () => {
    const NESTED = newPaths({ projects: ['/abs/my.app'], homes: ['/home/~me/x'] });

    it.each([
      { text: '/abs/my/abs/my.appapp', expected: '.' },
      { text: 'at /abs/my/abs/my.appapp/a.ts:1', expected: 'at ./a.ts:1' },
      { text: '/abs/my/abs/my/abs/my.appappapp', expected: '.' },
      { text: '/abs/my/abs/my.appapp /abs/my/abs/my.appap', expected: '. /abs/my.ap' },
      { text: '/home//home/~me/xme/x', expected: '~' },
      { text: '/home//home/~me/xme/x/abs/my/abs/my.appapp', expected: '~.' },
    ])('$text は $expected になる', ({ text, expected }) => {
      const once = redactLocalPaths(text, NESTED);

      expect(once).toBe(expected);
      expect(redactLocalPaths(once, NESTED)).toBe(once);
    });

    it('当てはまる表記が複数あれば、いちばん長いものを置き換える', () => {
      const paths = newPaths({ projects: ['/a.b', '/a.b/c'], homes: [] });

      expect(redactLocalPaths('/a/a.bb/c/d', paths)).toBe('./d');
    });

    it('10 万段の入れ子でも、例外なく最後まで伏せる', () => {
      const depth = 100_000;
      const nested = `${'/abs/my'.repeat(depth)}/abs/my.app${'app'.repeat(depth)}`;

      expect(redactLocalPaths(`at ${nested}/a.ts`, NESTED)).toBe('at ./a.ts');
      expect(redactLocalPaths(`/abs/my${nested}ap/a.ts`, NESTED)).toBe('/abs/my.ap/a.ts');
      expect(redactLocalPaths(`${nested}${'/a'.repeat(depth)}`, NESTED)).toBe(
        `.${'/a'.repeat(depth)}`,
      );
    });
  });

  describe('短い文字列の総当たり', () => {
    const CHARACTERS = ['/', 'a', '.', '~'];
    const MAX_LENGTH = 8;

    const listTexts = (): readonly string[] =>
      Array.from({ length: MAX_LENGTH }).reduce<
        readonly [all: readonly string[], frontier: readonly string[]]
      >(
        ([all, frontier]) => {
          const next = frontier.flatMap((prefix) =>
            CHARACTERS.map((character) => prefix + character),
          );
          return [[...all, ...next], next];
        },
        [[''], ['']],
      )[0];

    const TEXTS = listTexts();

    const replaceInOrder = (
      text: string,
      replacements: readonly (readonly [string, string])[],
    ): string =>
      replacements.reduce((current, [form, mark]) => current.split(form).join(mark), text);

    const redactNaively = (
      text: string,
      replacements: readonly (readonly [string, string])[],
    ): string =>
      text.split('').reduceRight((processed, character) => {
        const candidate = character + processed;
        const found = replacements.find(([form]) => candidate.startsWith(form));
        return found === undefined ? candidate : found[1] + candidate.slice(found[0].length);
      }, '');

    it.each<{
      readonly projects: readonly string[];
      readonly homes: readonly string[];
      readonly replacements: readonly (readonly [string, string])[];
    }>([
      {
        projects: ['/a'],
        homes: ['/~'],
        replacements: [
          ['/a', '.'],
          ['/~', '~'],
        ],
      },
      {
        projects: ['/.a'],
        homes: ['/a~'],
        replacements: [
          ['/.a', '.'],
          ['/a~', '~'],
        ],
      },
      {
        projects: ['/a.a'],
        homes: ['/~/a'],
        replacements: [
          ['/a.a', '.'],
          ['/~/a', '~'],
        ],
      },
      {
        projects: ['/a/~'],
        homes: ['/a.'],
        replacements: [
          ['/a/~', '.'],
          ['/a.', '~'],
        ],
      },
      {
        projects: ['/a.', '/a./a'],
        homes: ['/~a'],
        replacements: [
          ['/a./a', '.'],
          ['/a.', '.'],
          ['/~a', '~'],
        ],
      },
    ])(
      'プロジェクト $projects・ホーム $homes の表記を 1 つも残さず、素朴な走査と一致する',
      ({ projects, homes, replacements }) => {
        const paths = newPaths({ projects, homes });
        const results = TEXTS.map((text) => {
          const replaced = replaceInOrder(text, replacements);
          return {
            text,
            replaced,
            redacted: redactLocalPaths(text, paths),
            expected: redactNaively(replaced, replacements),
          };
        });

        expect(TEXTS).toHaveLength(87_381);
        expect(results.filter(({ replaced, expected }) => replaced !== expected)).not.toEqual([]);
        expect(
          results.filter(({ redacted }) => replacements.some(([form]) => redacted.includes(form))),
        ).toEqual([]);
        expect(results.filter(({ redacted, expected }) => redacted !== expected)).toEqual([]);
      },
    );
  });
});

describe('readQaLocalPaths', () => {
  it('渡された homeDir を使い、プロセスの実際のホームディレクトリを読まない', () => {
    const project = createTempDir();
    const passedHome = createTempDir();
    const ambientHome = createTempDir();
    vi.stubEnv('HOME', ambientHome);

    const result = readQaLocalPaths(project, { homeDir: passedHome })._unsafeUnwrap();

    expect(result).toEqual({
      projects: [project],
      homes: [passedHome],
    });
    expect(result.homes).not.toContain(ambientHome);
    expect(result.homes).not.toContain(homedir());
  });

  it('プロジェクトとホームのどちらも、リンク経由のパスと実パスの両方を返す', () => {
    const project = createTempDir();
    const linked = join(createTempDir(), 'linked');
    symlinkSync(project, linked);

    expect(readQaLocalPaths(linked, { homeDir: linked })._unsafeUnwrap()).toEqual({
      projects: [linked, project],
      homes: [linked, project],
    });
  });

  it.each([
    { home: '/.', homes: [] },
    { home: '/a/..', homes: [] },
    { home: '//', homes: [] },
    { home: '//home/no-such-user', homes: ['/home/no-such-user'] },
    { home: '/home/./x/../no-such-user/', homes: ['/home/no-such-user'] },
  ])('ホームが $home のときは、正規化した $homes を伏せる対象にする', ({ home, homes }) => {
    const project = createTempDir();

    expect(readQaLocalPaths(project, { homeDir: home })._unsafeUnwrap()).toEqual({
      projects: [project],
      homes,
    });
  });

  it('ホームが空文字のときは、カレントディレクトリをホームとして扱わず、伏せる対象を空にする', () => {
    const project = createTempDir();

    expect(readQaLocalPaths(project, { homeDir: '' })._unsafeUnwrap()).toEqual({
      projects: [project],
      homes: [],
    });
  });

  it('存在しないパスはプロジェクトではないので、伏せる対象に含めない', () => {
    const missing = join(createTempDir(), 'missing');

    expect(readQaLocalPaths(missing, { homeDir: '/home/tester' })._unsafeUnwrap().projects).toEqual(
      [],
    );
  });

  it('ディレクトリではないパスも、伏せる対象に含めない', () => {
    const file = join(createTempDir(), 'file.txt');
    writeFileSync(file, '');

    expect(readQaLocalPaths(file, { homeDir: '/home/tester' })._unsafeUnwrap().projects).toEqual(
      [],
    );
  });

  it('存在しない --cwd を知らせる文では、ホームだけを伏せて、どのパスかを残す', () => {
    const home = createTempDir();
    const missing = join(home, 'work', 'missing');

    expect(
      redactLocalPaths(
        `--cwd が存在しません: ${missing}`,
        readQaLocalPaths(missing, { homeDir: home })._unsafeUnwrap(),
      ),
    ).toBe('--cwd が存在しません: ~/work/missing');
  });

  it('相対パスは絶対パスに直し、ルートそのものは伏せる対象に含めない', () => {
    const project = createTempDir();

    expect(
      readQaLocalPaths(relative(process.cwd(), project), {
        homeDir: '/home/tester',
      })._unsafeUnwrap().projects,
    ).toEqual([project]);
    expect(readQaLocalPaths('/', { homeDir: '/home/tester' })._unsafeUnwrap().projects).toEqual([]);
  });
});
