import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { ProjectPathSchema } from './lint-config.type.ts';
import { isProjectTsconfig, TSCONFIG_ALLOWLIST } from './lint-config-tsconfig.ts';
import { runExec } from './runner.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../config');

const DRIZZLE_PATHS = {
  'drizzle-orm': ['./node_modules/drizzle-orm'],
  'drizzle-orm/*': ['./node_modules/drizzle-orm/*'],
};

const tempDirs: string[] = [];

const checkTsconfigText = async (path: string, content: string): Promise<readonly string[]> => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-lint-tsconfig-'));
  tempDirs.push(cwd);
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  writeFileSync(join(cwd, 'package.json'), '{ "devDependencies": { "@keel/config": "^0.1.0" } }');
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
  const [check] = (
    await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix: true, exec: runExec })
  )._unsafeUnwrap();
  return check?.stderr.split('\n').filter((line) => line !== '') ?? ['チェックがありません'];
};

const checkTsconfig = (path: string, config: unknown): Promise<readonly string[]> =>
  checkTsconfigText(path, JSON.stringify(config));

const WORKSPACE_BASE = { extends: '../../tsconfig.base.json', include: ['src'] };

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('許可した書き方', () => {
  it('許可リストの中身を固定する', () => {
    expect(TSCONFIG_ALLOWLIST).toEqual({
      topLevelKeys: ['extends', 'compilerOptions', 'include'],
      compilerOptions: [
        { key: 'jsx', value: 'react-jsx' },
        { key: 'paths', value: DRIZZLE_PATHS, onlyIn: 'apps/api/tsconfig.json' },
      ],
    });
  });

  it.each([
    ['packages/shared/tsconfig.json', WORKSPACE_BASE],
    ['apps/web/tsconfig.json', { ...WORKSPACE_BASE, compilerOptions: { jsx: 'react-jsx' } }],
    [
      'apps/web/tsconfig.json',
      { ...WORKSPACE_BASE, include: ['src', 'vite.config.ts', 'dependency-resolution.test.ts'] },
    ],
    [
      'apps/api/tsconfig.json',
      {
        extends: '../../tsconfig.base.json',
        compilerOptions: { paths: DRIZZLE_PATHS },
        include: ['src', 'drizzle.config.ts'],
      },
    ],
    ['apps/web/tsconfig.json', { extends: '../../tsconfig.base.json' }],
    ['e2e/tsconfig.json', { extends: '../tsconfig.base.json', include: ['**/*.ts'] }],
    ['e2e/tsconfig.json', { extends: '../tsconfig.base.json' }],
  ])('%s の %j は通す', async (path, config) => {
    expect(await checkTsconfig(path, config)).toEqual([]);
  });

  it('依存パッケージと出力先の tsconfig は見ない', async () => {
    expect(await checkTsconfig('apps/web/node_modules/a/tsconfig.json', {})).toEqual([]);
    expect(await checkTsconfig('apps/web/dist/tsconfig.json', {})).toEqual([]);
  });
});

describe('extends', () => {
  it.each([
    ['ない', undefined],
    ['プリセットを直接指す', '@keel/config/tsconfig.base.json'],
    ['別のファイルを指す', './tsconfig.loose.json'],
    ['拡張子を省く', '../../tsconfig.base'],
    ['階層が違う', '../tsconfig.base.json'],
    ['配列で後から上書きする', ['../../tsconfig.base.json', './loose.json']],
  ])('%s ものは報告する', async (_label, value) => {
    expect(
      await checkTsconfig('apps/web/tsconfig.json', { ...WORKSPACE_BASE, extends: value }),
    ).toEqual(['apps/web/tsconfig.json: extends は "../../tsconfig.base.json" だけにしてください']);
  });
});

describe('compilerOptions', () => {
  it.each([
    'strict',
    'strictNullChecks',
    'noImplicitAny',
    'noUncheckedIndexedAccess',
    'exactOptionalPropertyTypes',
    'skipLibCheck',
    'noUncheckedSideEffectImports',
    'noEmit',
    'noCheck',
    'allowJs',
    'types',
    'baseUrl',
    'Strict',
  ])('%s は、値が true でも false でも報告する', async (key) => {
    const messages = await Promise.all(
      [true, false].map((value) =>
        checkTsconfig('apps/web/tsconfig.json', {
          ...WORKSPACE_BASE,
          compilerOptions: { [key]: value },
        }),
      ),
    );

    const expected = `apps/web/tsconfig.json: compilerOptions.${key} は書けません。削除してください。型チェックの設定はプリセットが決めます`;
    expect(messages).toEqual([[expected], [expected]]);
  });

  it.each(['preserve', 'react', ['react-jsx']])('jsx の値 %j は報告する', async (jsx) => {
    expect(
      await checkTsconfig('apps/web/tsconfig.json', {
        ...WORKSPACE_BASE,
        compilerOptions: { jsx },
      }),
    ).toEqual(['apps/web/tsconfig.json: compilerOptions.jsx は "react-jsx" だけを書けます']);
  });

  it.each([
    ['@keel/runtime の差し替え', { '@keel/runtime': ['./src/fake.ts'] }],
    ['許した 2 行への追加', { ...DRIZZLE_PATHS, '@keel/runtime': ['./src/fake.ts'] }],
    ['向き先の変更', { ...DRIZZLE_PATHS, 'drizzle-orm': ['./src/fake.ts'] }],
    ['1 行だけ', { 'drizzle-orm': ['./node_modules/drizzle-orm'] }],
    ['空', {}],
  ])('paths の%sは、理由を付けて報告する', async (_label, paths) => {
    const messages = await checkTsconfig('apps/api/tsconfig.json', {
      ...WORKSPACE_BASE,
      compilerOptions: { paths },
    });

    expect(messages).toEqual([
      expect.stringMatching(
        /^apps\/api\/tsconfig\.json: compilerOptions\.paths は.*drizzle-orm.*配布方式/u,
      ),
    ]);
  });

  it('許した paths でも、apps/api 以外では報告する', async () => {
    expect(
      await checkTsconfig('apps/web/tsconfig.json', {
        ...WORKSPACE_BASE,
        compilerOptions: { paths: DRIZZLE_PATHS },
      }),
    ).toHaveLength(1);
  });

  it('オブジェクトではない compilerOptions は報告する', async () => {
    expect(
      await checkTsconfig('apps/web/tsconfig.json', { ...WORKSPACE_BASE, compilerOptions: [] }),
    ).toHaveLength(1);
  });
});

describe('型チェックの対象', () => {
  it.each(['exclude', 'files', 'references', 'ts-node', '$schema'])(
    'トップレベルの %s は報告する',
    async (key) => {
      expect(
        await checkTsconfig('apps/web/tsconfig.json', { ...WORKSPACE_BASE, [key]: ['src/a.ts'] }),
      ).toEqual([`apps/web/tsconfig.json: ${key} は書けません。削除してください`]);
    },
  );

  it.each([
    ['apps/web/tsconfig.json', []],
    ['apps/web/tsconfig.json', ['vite.config.ts']],
    ['apps/web/tsconfig.json', ['src/features']],
    ['apps/web/tsconfig.json', ['src/**/*.ts']],
    ['apps/web/tsconfig.json', ['src', '../../packages']],
    ['apps/web/tsconfig.json', ['src', '*.ts']],
    ['apps/web/tsconfig.json', 'src'],
    ['packages/shared/tsconfig.json', ['src', 1]],
    ['e2e/tsconfig.json', ['fixtures.ts']],
    ['e2e/tsconfig.json', ['**/*.ts', 'qa']],
  ])('%s の include %j は報告する', async (path, include) => {
    const extendsPath = path.startsWith('e2e/')
      ? '../tsconfig.base.json'
      : '../../tsconfig.base.json';

    expect(await checkTsconfig(path, { extends: extendsPath, include })).toEqual([
      expect.stringMatching(/: include は/u),
    ]);
  });
});

describe('置き場所と形式', () => {
  it.each([
    'tsconfig.json',
    'scripts/tsconfig.json',
    'apps/web/src/tsconfig.json',
    'apps/web/src/features/x/tsconfig.base.json',
    'e2e/qa/tsconfig.json',
  ])('決まった場所ではない %s は、内容によらず報告する', async (path) => {
    expect(await checkTsconfig(path, WORKSPACE_BASE)).toEqual([
      `${path}: この場所に tsconfig は置けません。apps/* と packages/* の直下、e2e の直下だけに置きます`,
    ]);
  });

  it('同じ場所の別名の tsconfig にも、同じ規則を当てる', async () => {
    expect(
      await checkTsconfig('apps/web/tsconfig.build.json', {
        ...WORKSPACE_BASE,
        exclude: ['src/a.ts'],
      }),
    ).toEqual(['apps/web/tsconfig.build.json: exclude は書けません。削除してください']);
  });

  it.each(['{ broken', '// comment\n{}', '[]', 'null'])(
    '%j のように、コメントのない JSON のオブジェクトでなければ報告する',
    async (content) => {
      expect(await checkTsconfigText('apps/web/tsconfig.json', content)).toEqual([
        expect.stringMatching(/^apps\/web\/tsconfig\.json: 読み込めません/u),
      ]);
    },
  );
});

describe('改行文字を含む tsconfig の名前', () => {
  const NEWLINES = [
    ['LF', '\n'],
    ['CR', '\r'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
  ] as const;

  it.each(NEWLINES)('%s を含む名前も、置ける場所では中身を調べる', async (_label, newline) => {
    const path = `apps/api/tsconfig${newline}x.json`;

    expect(await checkTsconfig(path, { ...WORKSPACE_BASE, exclude: ['src/a.ts'] })).toEqual(
      `${path}: exclude は書けません。削除してください`.split('\n'),
    );
  });

  it.each(NEWLINES)('%s を含む名前も、置けない場所では報告する', async (_label, newline) => {
    const path = `apps/api/src/tsconfig${newline}x.json`;

    expect(await checkTsconfig(path, WORKSPACE_BASE)).toEqual(
      `${path}: この場所に tsconfig は置けません。apps/* と packages/* の直下、e2e の直下だけに置きます`.split(
        '\n',
      ),
    );
  });

  it.each(NEWLINES)(
    '%s を含む名前も、置ける場所にあれば案件の tsconfig と数える',
    (_label, newline) => {
      const count = (path: string): boolean => isProjectTsconfig(ProjectPathSchema.parse(path));

      expect(count(`apps/api/tsconfig${newline}x.json`)).toBe(true);
      expect(count(`e2e/tsconfig${newline}x.json`)).toBe(true);
      expect(count(`apps/api/src/tsconfig${newline}x.json`)).toBe(false);
      expect(count(`apps/api/tsconfig.json${newline}`)).toBe(false);
    },
  );
});

describe('案件の tsconfig を置ける場所と名前', () => {
  it.each([
    ['apps/api/tsconfig.json', true],
    ['apps/web/tsconfig.build.json', true],
    ['packages/shared/tsconfig.json', true],
    ['e2e/tsconfig.json', true],
    ['e2e/tsconfig.qa.json', true],
    ['tsconfig.base.json', false],
    ['tsconfig.json', false],
    ['apps/tsconfig.json', false],
    ['apps/api/src/tsconfig.json', false],
    ['e2e/support/tsconfig.json', false],
    ['tools/api/tsconfig.json', false],
    ['apps/api/package.json', false],
    ['apps/api/my-tsconfig.json', false],
    ['apps/api/tsconfig.json.bak', false],
  ])('%s を案件の tsconfig と数えるか: %s', (path, expected) => {
    expect(isProjectTsconfig(ProjectPathSchema.parse(path))).toBe(expected);
  });

  it.each([
    ['apps/api/tsconfig.json'],
    ['apps/web/tsconfig.build.json'],
    ['packages/shared/tsconfig.json'],
    ['e2e/tsconfig.qa.json'],
    ['tsconfig.json'],
    ['apps/tsconfig.json'],
    ['apps/api/src/tsconfig.json'],
    ['e2e/support/tsconfig.json'],
    ['tools/api/tsconfig.json'],
  ])(
    '%s を案件の tsconfig と数えるかが、config の検査が場所を受け入れるかと一致する',
    async (path) => {
      const problems = await checkTsconfig(path, {});

      expect(problems.some((problem) => problem.includes('この場所に tsconfig は置けません'))).toBe(
        !isProjectTsconfig(ProjectPathSchema.parse(path)),
      );
    },
  );
});
