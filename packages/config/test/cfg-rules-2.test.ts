import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import { crossCuttingConfigs } from '../presets/eslint-base.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const LinterOptionsConfigSchema = z.object({
  linterOptions: z.object({
    noInlineConfig: z.boolean().optional(),
    reportUnusedDisableDirectives: z.union([z.number(), z.string()]).optional(),
  }),
});

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const lintKeel = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await keelEslint.lintText(code, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(({ messages }) => messages);
};

const matchingMessages = (
  messages: readonly Linter.LintMessage[],
  ruleId: string,
  substring: string,
): readonly Linter.LintMessage[] =>
  messages.filter((message) => message.ruleId === ruleId && message.message.includes(substring));

describe('項目 1: インライン設定の禁止を crossCuttingConfigs で明示する (#212 R1)', () => {
  const crossCuttingWithoutPlugin = new ESLint({
    cwd: '/repo',
    overrideConfigFile: true,
    overrideConfig: crossCuttingConfigs.filter(({ name }) => name !== '@keel/strict'),
  });

  const REPRESENTATIVE_APP_PATHS = [
    'apps/api/src/main.ts',
    'apps/web/src/routes/index.tsx',
    'apps/api/src/util.mts',
    'apps/api/src/util.cts',
    'apps/web/src/legacy.js',
    'apps/web/src/legacy.jsx',
    'apps/api/src/legacy.mjs',
    'apps/api/src/legacy.cjs',
    'packages/shared/src/index.ts',
    'packages/shared/src/index.test.ts',
    'apps/api/src/app.test.ts',
    'apps/web/src/routes/index.test.tsx',
    'e2e/smoke.spec.ts',
  ] as const;

  const REPRESENTATIVE_KEEL_PATHS = [
    'packages/runtime/src/sample.ts',
    'packages/ui/src/sample.tsx',
    'packages/cli/src/sample.mts',
    'packages/cli/src/sample.cts',
    'packages/runtime/src/sample.js',
    'packages/ui/src/sample.jsx',
    'packages/cli/src/sample.mjs',
    'packages/cli/src/sample.cjs',
    'packages/runtime/src/sample.test.ts',
    'packages/ui/src/sample.test.tsx',
  ] as const;

  it.each(REPRESENTATIVE_APP_PATHS)(
    '@keel/strict を除いた crossCuttingConfigs 単体でも %s で noInlineConfig が true になる',
    async (filePath) => {
      const config = LinterOptionsConfigSchema.parse(
        await crossCuttingWithoutPlugin.calculateConfigForFile(`/repo/${filePath}`),
      );
      expect(config.linterOptions).toEqual({
        noInlineConfig: true,
        reportUnusedDisableDirectives: 2,
      });
    },
  );

  it.each(REPRESENTATIVE_APP_PATHS)(
    'アプリ向けプリセットの %s で noInlineConfig が true になる',
    async (filePath) => {
      const config = LinterOptionsConfigSchema.parse(
        await appEslint.calculateConfigForFile(`/repo/${filePath}`),
      );
      expect(config.linterOptions).toEqual({
        noInlineConfig: true,
        reportUnusedDisableDirectives: 2,
      });
    },
  );

  it.each(REPRESENTATIVE_KEEL_PATHS)(
    'keel 自身の設定の %s で noInlineConfig が true になる',
    async (filePath) => {
      const config = LinterOptionsConfigSchema.parse(
        await keelEslint.calculateConfigForFile(resolve(repositoryRoot, filePath)),
      );
      expect(config.linterOptions).toEqual({
        noInlineConfig: true,
        reportUnusedDisableDirectives: 2,
      });
    },
  );

  it('プラグイン設定なしでも eslint-disable コメントがルール違反を抑制できない', async () => {
    const code = '/* eslint-disable functional/no-classes */\nexport class Bypass {}\n';
    const results = await crossCuttingWithoutPlugin.lintText(code, {
      filePath: '/repo/apps/api/src/bypass.ts',
    });
    const ruleIds = results.flatMap(({ messages }) => messages.map(({ ruleId }) => ruleId));
    expect(ruleIds).toContain('functional/no-classes');
  });

  it('アプリと keel 自身の両方で eslint-disable が機能しない', async () => {
    const code = '/* eslint-disable */\nexport class Bypass {}\n';
    const appRules = (await lintApp(code, 'apps/api/src/bypass.ts')).map(({ ruleId }) => ruleId);
    const keelRules = (await lintKeel(code, 'packages/runtime/src/bypass.ts')).map(
      ({ ruleId }) => ruleId,
    );
    expect(appRules).toContain('functional/no-classes');
    expect(keelRules).toContain('functional/no-classes');
  });
});

describe('項目 4: var の全ファイル禁止 (#228 R1)', () => {
  it.each([
    ['トップレベルの var 宣言', 'export var count = 1;\n'],
    ['関数内の var 宣言', 'export const run = () => {\n  var total = 0;\n  return total;\n};\n'],
    [
      'for ループの var 宣言',
      'export const loop = () => {\n  for (var i = 0; i < 1; i += 1) {\n    void i;\n  }\n};\n',
    ],
    [
      '分割代入の var 宣言',
      'export const pick = (obj: { readonly a: number }) => {\n  var { a } = obj;\n  return a;\n};\n',
    ],
  ])('アプリ側の本番・テストを含む全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/main.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/routes/index.tsx',
      'packages/shared/src/index.ts',
      'e2e/smoke.spec.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter(({ ruleId }) => ruleId === 'no-var');
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身の本番・テストファイルでも var 宣言を禁止する', async () => {
    const code = 'export var count = 1;\n';
    for (const filePath of [
      'packages/runtime/src/sample.ts',
      'packages/runtime/src/sample.test.ts',
    ]) {
      const hits = (await lintKeel(code, filePath)).filter(({ ruleId }) => ruleId === 'no-var');
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('const 宣言は許可する', async () => {
    const code = 'export const count = 1;\n';
    const appHits = (await lintApp(code, 'apps/api/src/main.ts')).filter(
      ({ ruleId }) => ruleId === 'no-var',
    );
    const keelHits = (await lintKeel(code, 'packages/runtime/src/sample.ts')).filter(
      ({ ruleId }) => ruleId === 'no-var',
    );
    expect(appHits).toEqual([]);
    expect(keelHits).toEqual([]);
  });
});

describe('項目 5: アプリの全ファイルで functional/no-let を有効化 (#227 R1)', () => {
  it.each([
    [
      '再代入のある let 宣言',
      'export const run = () => {\n  let total = 0;\n  total += 1;\n  return total;\n};\n',
    ],
    [
      'for ループの let 宣言',
      'export const loop = () => {\n  for (let i = 0; i < 1; i += 1) {\n    void i;\n  }\n};\n',
    ],
    [
      '分割代入の let 宣言',
      'export const pick = (obj: { readonly a: number }) => {\n  let { a } = obj;\n  a += 1;\n  return a;\n};\n',
    ],
  ])('アプリの本番・テスト・e2e を含む全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/main.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/routes/index.tsx',
      'apps/web/src/shared/qa-auth.test.ts',
      'packages/shared/src/index.ts',
      'e2e/smoke.spec.ts',
      'e2e/fixtures.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter(
        ({ ruleId }) => ruleId === 'functional/no-let',
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('アプリでは const 宣言を許可し、keel 自身には functional/no-let を掛けない', async () => {
    const appHits = (await lintApp('export const total = 1;\n', 'apps/api/src/main.ts')).filter(
      ({ ruleId }) => ruleId === 'functional/no-let',
    );
    const keelHits = (
      await lintKeel(
        'export const run = () => {\n  let total = 0;\n  total += 1;\n  return total;\n};\n',
        'packages/runtime/src/sample.ts',
      )
    ).filter(({ ruleId }) => ruleId === 'functional/no-let');
    expect(appHits).toEqual([]);
    expect(keelHits).toEqual([]);
  });
});

describe('項目 6: 検証関数なしの z.custom() の全ファイル禁止 (#214 R1)', () => {
  const Z_CUSTOM_FRAGMENT = '検証関数なしの z.custom() は型検証を素通しするため禁止です';

  it.each([
    ['引数なしドット記法', 'export const S = z.custom<string>();\n'],
    ['引数なしブラケット記法', "export const S = z['custom']<string>();\n"],
    ['引数なしテンプレートリテラル記法', 'export const S = z[`custom`]<string>();\n'],
    [
      '別名 import の引数なし呼び出し',
      "import { z as zod } from 'zod';\nexport const S = zod.custom<string>();\n",
    ],
    [
      '名前空間 import の引数なし呼び出し',
      "import * as zod from 'zod';\nexport const S = zod.z.custom<string>();\n",
    ],
    ['undefined 明示渡し', 'export const S = z.custom<string>(undefined);\n'],
    ['void 0 明示渡し', 'export const S = z.custom<string>(void 0);\n'],
    ['分割代入', 'const { custom } = z;\nexport const S = custom<string>();\n'],
    [
      'テンプレートリテラルキーの分割代入',
      'const { [`custom`]: c } = z;\nexport const S = c<string>();\n',
    ],
    ['名前空間経由の分割代入', 'const { custom } = zod.z;\nexport const S = custom<string>();\n'],
    ['関数引数の分割代入', 'export const make = ({ custom }: typeof z) => custom<string>();\n'],
    [
      'zod からの直接 import',
      "import { custom } from 'zod';\nexport const S = custom<string>();\n",
    ],
    [
      'zod からの別名 import',
      "import { custom as c } from 'zod';\nexport const S = c<string>();\n",
    ],
    ['zod からの再 export', "export { custom } from 'zod';\n"],
    ['zod からの別名再 export', "export { custom as c } from 'zod';\n"],
  ])('アプリ側の本番・テストを含む全ファイルで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/domain/client/client.type.ts',
      'apps/api/src/app.test.ts',
      'apps/web/src/features/clients/api.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        Z_CUSTOM_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身の本番・テストファイルでも検証関数なしの z.custom() を禁止する', async () => {
    const code = 'export const S = z.custom<string>();\n';
    for (const filePath of [
      'packages/runtime/src/sample.ts',
      'packages/runtime/src/sample.test.ts',
    ]) {
      const hits = matchingMessages(
        await lintKeel(code, filePath),
        'no-restricted-syntax',
        Z_CUSTOM_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      '検証関数付きの z.custom(fn)',
      "export const S = z.custom<string>((v) => typeof v === 'string');\n",
    ],
    [
      '検証関数とエラーメッセージ付きの z.custom(fn, message)',
      "export const S = z.custom<string>((v) => typeof v === 'string', '文字列を指定してください');\n",
    ],
    [
      'custom という名前の変数・オブジェクトプロパティ',
      'export const custom = 1;\nexport const obj = { custom };\n',
    ],
    ['zod 以外からの custom 再 export', "export { custom } from './theme.ts';\n"],
    [
      'zod 以外の変数からの custom 分割代入',
      'export const read = (theme: { readonly custom: string }) => { const { custom } = theme; return custom; };\n',
    ],
    [
      'zod 以外のオブジェクトからの別名 custom 分割代入',
      'export const read = (props: { readonly custom: string }) => { const { custom: label } = props; return label; };\n',
    ],
    [
      'zod 以外の関数引数での custom 分割代入',
      'type BadgeProps = { readonly custom: string };\nexport const Badge = ({ custom }: BadgeProps) => custom;\n',
    ],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/api/src/domain/client/client.type.ts'),
        'no-restricted-syntax',
        Z_CUSTOM_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 7: apps/web/src での import.meta.glob と data-testid 後ろの JSX スプレッド禁止 (#236 R1・R2)', () => {
  const GLOB_FRAGMENT = 'import.meta.glob は Feature Map の静的解析で追えないため禁止です';
  const SPREAD_AFTER_TESTID_FRAGMENT =
    'data-testid の後ろに JSX スプレッド属性を書くと、静的な testId が実行時に上書きされ';

  it.each([
    ['ドット記法', "export const pages = import.meta.glob('./pages/*.tsx');\n"],
    ['ブラケット記法', "export const pages = import.meta['glob']('./pages/*.tsx');\n"],
    ['オプショナルチェーン', "export const pages = import.meta?.glob('./pages/*.tsx');\n"],
    ['分割代入', "const { glob } = import.meta;\nexport const pages = glob('./pages/*.tsx');\n"],
    [
      '別名分割代入',
      "const { glob: load } = import.meta;\nexport const pages = load('./pages/*.tsx');\n",
    ],
  ])('apps/web/src の本番コードで import.meta.glob (%s) を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/web/src/routes/index.tsx',
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'apps/web/src/shared/api-client.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        GLOB_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['import.meta.env', 'export const mode = import.meta.env.MODE;\n'],
    ['import.meta.url', 'export const url = import.meta.url;\n'],
    ['glob という名前の変数', 'export const glob = 1;\nexport const obj = { glob };\n'],
  ])('import.meta.glob 以外の正当な書き方 (%s) は許可する', async (_label, code) => {
    expect(
      matchingMessages(
        await lintApp(code, 'apps/web/src/routes/index.tsx'),
        'no-restricted-syntax',
        GLOB_FRAGMENT,
      ),
    ).toEqual([]);
  });

  it.each([
    [
      '直後のスプレッド',
      'export const View = (props: Record<string, string>) => <div data-testid="clients.row" {...props} />;\n',
    ],
    [
      '別属性を挟んだ後ろのスプレッド',
      'export const View = (props: Record<string, string>) => <div data-testid="clients.row" className="x" {...props} />;\n',
    ],
    [
      '大文字 data-testid の後ろのスプレッド',
      'export const View = (props: Record<string, string>) => <div DATA-TESTID="clients.row" {...props} />;\n',
    ],
    [
      '子要素を持つ開始タグでの後ろスプレッド',
      'export const View = (props: Record<string, string>) => <section data-testid="clients.card" {...props}>ok</section>;\n',
    ],
  ])(
    'apps/web/src の本番コードで data-testid の後ろの JSX スプレッド (%s) を禁止する',
    async (_label, code) => {
      const hits = matchingMessages(
        await lintApp(code, 'apps/web/src/features/clients/pages/ClientsPage.tsx'),
        'no-restricted-syntax',
        SPREAD_AFTER_TESTID_FRAGMENT,
      );
      expect(hits).toHaveLength(1);
    },
  );

  it.each([
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const View = (props: Record<string, string>) => <div {...props} data-testid="clients.row" />;\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const View = (props: Record<string, string>) => <div {...props} className="x" data-testid="clients.row" />;\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const View = () => <div data-testid="clients.row" className="x" />;\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.tsx',
      'export const View = (props: Record<string, string>) => <div {...props} />;\n',
    ],
    [
      'apps/web/src/features/clients/pages/ClientsPage.test.tsx',
      'export const View = (props: Record<string, string>) => <div data-testid="clients.row" {...props} />;\n',
    ],
  ])('%s で正当な JSX 属性の並びは許可する: %s', async (filePath, code) => {
    expect(
      matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        SPREAD_AFTER_TESTID_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 8: apps/api/src 本番コードで中身のない reportInternalError を禁止', () => {
  const EMPTY_REPORT_FRAGMENT = 'reportInternalError に中身のない空関数を渡さないでください';

  it.each([
    ['空ブロックのアロー関数', 'export const o = { reportInternalError: () => {} };\n'],
    [
      '空ブロックの async アロー関数',
      'export const o = { reportInternalError: async () => {} };\n',
    ],
    ['undefined を返すアロー関数', 'export const o = { reportInternalError: () => undefined };\n'],
    ['void 0 を返すアロー関数', 'export const o = { reportInternalError: () => void 0 };\n'],
    [
      'void で引数を捨てるアロー関数',
      'export const o = { reportInternalError: (event: unknown) => void event };\n',
    ],
    ['空ブロックの関数式', 'export const o = { reportInternalError: function () {} };\n'],
    ['空ブロックのメソッド省略記法', 'export const o = { reportInternalError() {} };\n'],
    [
      '空の return のみのブロック',
      'export const o = { reportInternalError: () => { return; } };\n',
    ],
    [
      'return undefined のみのブロック',
      'export const o = { reportInternalError: () => { return undefined; } };\n',
    ],
    [
      'return void 0 のみのブロック',
      'export const o = { reportInternalError: () => { return void 0; } };\n',
    ],
    ['文字列キーの空関数', "export const o = { 'reportInternalError': () => {} };\n"],
    [
      '計算プロパティキーの空関数',
      "export const o = { ['reportInternalError']: () => undefined };\n",
    ],
  ])('apps/api/src の本番コードで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/main.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/__qa/qa-app.ts',
      'apps/api/src/adapter/infrastructure/db/client.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        EMPTY_REPORT_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'apps/api/src/app.ts',
      'export const o = { reportInternalError: (event: unknown) => { console.error(event); } };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const o = { reportInternalError: (event: unknown) => console.error(event) };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const o = { reportInternalError: (event: unknown) => void sendReport(event) };\n',
    ],
    [
      'apps/api/src/app.ts',
      'export const o = { reportInternalError: (event: unknown) => { return void sendReport(event); } };\n',
    ],
    ['apps/api/src/app.ts', 'export const o = { reportInternalError: logError };\n'],
    ['apps/api/src/app.test.ts', 'export const o = { reportInternalError: () => {} };\n'],
    ['apps/web/src/routes/index.tsx', 'export const o = { reportInternalError: () => {} };\n'],
  ])('%s で正当な書き方または対象外ファイルは許可する: %s', async (filePath, code) => {
    expect(
      matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        EMPTY_REPORT_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 9: QA 認証ヘッダー名・Cookie 名の直書き禁止 (#238 R1)', () => {
  const QA_PROTOCOL_FRAGMENT = 'QA 認証のヘッダー名・Cookie 名を直接書かないでください';

  it.each([
    ['x-keel-tenant-id 文字列リテラル', "export const h = 'x-keel-tenant-id';\n"],
    ['x-keel-role 文字列リテラル', "export const h = 'x-keel-role';\n"],
    ['x-keel-user-id 文字列リテラル', "export const h = 'x-keel-user-id';\n"],
    ['keel_qa_tenant 文字列リテラル', "export const c = 'keel_qa_tenant';\n"],
    ['keel_qa_role 文字列リテラル', "export const c = 'keel_qa_role';\n"],
    ['keel_qa_user 文字列リテラル', "export const c = 'keel_qa_user';\n"],
    ['大文字混在のヘッダー名', "export const h = 'X-Keel-Tenant-Id';\n"],
    ['Cookie ヘッダーの部分一致リテラル', "export const c = 'keel_qa_tenant=tenant-a';\n"],
    ['オブジェクトリテラルのキー', "export const h = { 'x-keel-tenant-id': 'tenant-a' };\n"],
    ['テンプレートリテラルの固定部分', 'export const make = (v: string) => `keel_qa_role=${v}`;\n'],
    [
      '正規表現リテラルでの Cookie 名直書き',
      'export const read = (cookie: string) => /keel_qa_tenant=([^;]+)/.exec(cookie);\n',
    ],
    [
      '引用符なしのプロパティ参照での Cookie 名直書き',
      'export const read = (cookies: { readonly keel_qa_tenant?: string }) => cookies.keel_qa_tenant;\n',
    ],
    [
      '分割代入での Cookie 名直書き',
      'export const read = ({ keel_qa_role }: { readonly keel_qa_role?: string }) => keel_qa_role;\n',
    ],
    [
      '引用符なしオブジェクトリテラルキーでの Cookie 名直書き',
      "export const entry = { keel_qa_user: 'user-1' };\n",
    ],
    [
      'z.object の引用符なしキーでの Cookie 名直書き',
      'export const schema = z.object({ keel_qa_tenant: z.string() });\n',
    ],
  ])('アプリの本番コード（QA 用ファイル含む）で %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/__qa/reset.ts',
      'apps/web/src/shared/qa-auth.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        'no-restricted-syntax',
        QA_PROTOCOL_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('keel 自身の本番コードでも QA 認証ヘッダー名・Cookie 名の直書きを禁止する', async () => {
    const code = "export const h = 'x-keel-tenant-id';\n";
    const hits = matchingMessages(
      await lintKeel(code, 'packages/runtime/src/sample.ts'),
      'no-restricted-syntax',
      QA_PROTOCOL_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
  });

  it.each([
    [
      'apps/web/src/shared/qa-auth.type.ts',
      "export type Cookie = { readonly name: 'keel_qa_tenant'; readonly value: string };\n",
    ],
    [
      'apps/web/src/shared/qa-auth.type.ts',
      "export type Headers = { readonly 'x-keel-tenant-id': string; readonly 'x-keel-role': string; readonly 'x-keel-user-id': string };\n",
    ],
    [
      'apps/web/src/shared/qa-auth.type.ts',
      "export type CookieName = 'keel_qa_tenant' | 'keel_qa_role' | 'keel_qa_user';\n",
    ],
    [
      'apps/web/src/shared/qa-auth.type.ts',
      'export type CookieEntry = `keel_qa_tenant=${string}`;\n',
    ],
    [
      'apps/web/src/shared/qa-auth.type.ts',
      'export type CookieRecord = { readonly keel_qa_tenant: string };\n',
    ],
    [
      'apps/web/src/shared/qa-auth.ts',
      "import { QA_TENANT_COOKIE, QA_TENANT_HEADER } from '@keel/runtime/qa-protocol';\nexport const used = [QA_TENANT_COOKIE, QA_TENANT_HEADER];\n",
    ],
    [
      'apps/web/src/shared/qa-auth.ts',
      "import { QA_TENANT_COOKIE } from '@keel/runtime/qa-protocol';\nexport const read = (cookies: Readonly<Record<string, string>>) => cookies[QA_TENANT_COOKIE];\nexport const entry = { [QA_TENANT_COOKIE]: 'tenant-1' };\n",
    ],
    [
      'apps/web/src/shared/qa-auth.test.ts',
      "export const cookie = 'keel_qa_tenant=tenant-a; keel_qa_role=admin';\n",
    ],
    [
      'apps/api/src/__qa/qa-app.test.ts',
      "export const headers = { 'x-keel-tenant-id': 'tenant-a' };\n",
    ],
    ['apps/api/src/qa-main.ts', "export const runIdHeader = 'x-keel-qa-run-id';\n"],
  ])('%s で型位置のリテラル・定数 import・テストファイルは許可する: %s', async (filePath, code) => {
    expect(
      matchingMessages(await lintApp(code, filePath), 'no-restricted-syntax', QA_PROTOCOL_FRAGMENT),
    ).toEqual([]);
  });

  it('keel 自身の型位置（qa-session.type.ts 相当）とテストファイルでは許可する', async () => {
    const typeCode =
      "export type QaHeaders = { readonly 'x-keel-tenant-id': string; readonly name: 'keel_qa_tenant' };\n";
    const testCode = "export const cookie = 'keel_qa_tenant=tenant-a';\n";
    expect(
      matchingMessages(
        await lintKeel(typeCode, 'packages/e2e/src/sample.type.ts'),
        'no-restricted-syntax',
        QA_PROTOCOL_FRAGMENT,
      ),
    ).toEqual([]);
    expect(
      matchingMessages(
        await lintKeel(testCode, 'packages/runtime/src/sample.test.ts'),
        'no-restricted-syntax',
        QA_PROTOCOL_FRAGMENT,
      ),
    ).toEqual([]);
  });
});

describe('項目 11: アプリの apps/*/src 配下に JavaScript ソースを置かせない', () => {
  const NO_JS_SOURCE_FRAGMENT = 'apps/*/src 配下に JavaScript ソースファイル';

  it.each([
    'apps/api/src/helper.js',
    'apps/api/src/helper.mjs',
    'apps/api/src/helper.cjs',
    'apps/api/src/__qa/helper.js',
    'apps/api/src/app.test.js',
    'apps/web/src/components/view.jsx',
    'apps/web/src/shared/util.js',
    'apps/web/src/shared/api-client.mjs',
    'apps/web/src/features/clients/api.test.js',
    'apps/worker/src/job.cjs',
  ])('%s はファイルそのものが違反になる', async (filePath) => {
    const hits = matchingMessages(
      await lintApp('export const x = 1;\n', filePath),
      'no-restricted-syntax',
      NO_JS_SOURCE_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
  });

  it('apps/web/src の .jsx では多重防御として @keel ルールと他の禁止も引き続き効く', async () => {
    const messages = await lintApp(
      'export const View = () => <button data-testid="a.b" type="button">ok</button>;\n',
      'apps/web/src/features/clients/components/View.jsx',
    );
    const ruleIds = messages.map(({ ruleId }) => ruleId);
    expect(ruleIds).toContain('@keel/no-raw-form-elements');
    expect(matchingMessages(messages, 'no-restricted-syntax', NO_JS_SOURCE_FRAGMENT)).toHaveLength(
      1,
    );
  });

  it.each([
    'apps/api/src/main.ts',
    'apps/api/src/util.mts',
    'apps/api/src/util.cts',
    'apps/web/src/routes/index.tsx',
    'apps/web/src/routes/index.test.tsx',
    'apps/web/vite.config.js',
    'apps/web/helper.mjs',
    'packages/shared/src/index.ts',
    'e2e/smoke.spec.ts',
  ])('%s では JavaScript ソース禁止が発火しない', async (filePath) => {
    const hits = matchingMessages(
      await lintApp('export const x = 1;\n', filePath),
      'no-restricted-syntax',
      NO_JS_SOURCE_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 13: 本番コードからの @keel/runtime/testing の import 禁止（ファイル単位）', () => {
  const RUNTIME_TESTING_FRAGMENT =
    '@keel/runtime/testing はテスト専用です。本番コードから import しないでください。';

  it.each([
    [
      '値 import',
      "import { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport const db = createFakeKeelDatabase;\n",
    ],
    [
      '名前空間 import',
      "import * as testing from '@keel/runtime/testing';\nexport const db = testing;\n",
    ],
    [
      '型専用 import',
      "import type { FakeKeelDatabase } from '@keel/runtime/testing';\nexport type Db = FakeKeelDatabase;\n",
    ],
    [
      're-export (export ... from)',
      "export { createFakeKeelDatabase } from '@keel/runtime/testing';\n",
    ],
    ['export type ... from', "export type { FakeKeelDatabase } from '@keel/runtime/testing';\n"],
    [
      'TS import = require',
      "import testing = require('@keel/runtime/testing');\nexport const db = testing;\n",
    ],
  ])('アプリ本番コード（apps/*/src・packages/*/src）で %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/unused.ts',
      'apps/api/src/main.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/__qa/seed.ts',
      'apps/api/src/adapter/infrastructure/db/client.ts',
      'apps/api/src/adapter/di/container.ts',
      'apps/web/src/features/clients/api.ts',
      'apps/web/src/shared/api-client.ts',
      'apps/worker/src/job.ts',
      'packages/shared/src/index.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter((message) =>
        message.message.includes(RUNTIME_TESTING_FRAGMENT),
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    'apps/api/src/app.test.ts',
    'apps/api/src/usecase/interactors/client-interactor.spec.ts',
    'apps/web/src/features/clients/api.test.ts',
    'packages/shared/src/index.test.ts',
    'e2e/smoke.spec.ts',
  ])('テストファイル %s からの @keel/runtime/testing import は許可する', async (filePath) => {
    const code =
      "import { createFakeKeelDatabase } from '@keel/runtime/testing';\nexport const db = createFakeKeelDatabase;\n";
    const hits = (await lintApp(code, filePath)).filter((message) =>
      message.message.includes(RUNTIME_TESTING_FRAGMENT),
    );
    expect(hits).toEqual([]);
  });

  it('本番コードからの通常の @keel/runtime import は影響を受けない', async () => {
    const code =
      "import { createKeelDatabase } from '@keel/runtime';\nexport const db = createKeelDatabase;\n";
    const hits = (await lintApp(code, 'apps/api/src/adapter/di/container.ts')).filter((message) =>
      message.message.includes(RUNTIME_TESTING_FRAGMENT),
    );
    expect(hits).toEqual([]);
  });
});
