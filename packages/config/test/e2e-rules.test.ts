import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const matchingMessages = (
  messages: readonly Linter.LintMessage[],
  ruleIds: readonly string[],
  substring: string,
): readonly Linter.LintMessage[] =>
  messages.filter(
    (message) =>
      message.ruleId !== null &&
      ruleIds.includes(message.ruleId) &&
      message.message.includes(substring),
  );

const SPEC_FILES = ['e2e/smoke.spec.ts', 'e2e/qa/clients.list.qa.spec.ts'] as const;
const NON_SPEC_E2E_FILES = ['e2e/fixtures.ts', 'e2e/helpers/clock.ts'] as const;

describe('項目 1: e2e-spec での Date と Temporal の禁止', () => {
  const DATE_FRAGMENT =
    'E2E の期待値を Date で計算すると、実行時刻によって検出力が変わります。シードの固定時刻を使い、期待する JST 表示を';
  const TEMPORAL_FRAGMENT =
    'E2E の期待値を Temporal で計算すると、実行時刻によって検出力が変わります。シードの固定時刻を使い、期待する JST 表示を';
  const RULES = ['no-restricted-globals', 'no-restricted-properties', 'no-restricted-syntax'];

  it.each([
    ['new Date()', 'const now = new Date();\nexport { now };\n'],
    ['Date.parse', "const ms = Date.parse('2026-03-31T15:30:00Z');\nexport { ms };\n"],
    ['Date.now', 'const ms = Date.now();\nexport { ms };\n'],
    ['別名代入 const D = Date', 'const D = Date;\nexport const now = new D();\n'],
    ['globalThis.Date', 'export const now = new globalThis.Date();\n'],
    ['window.Date', 'export const now = new window.Date();\n'],
    ['self.Date', 'export const now = new self.Date();\n'],
    ['global.Date', 'export const now = new global.Date();\n'],
    ['global.Date.now', 'export const ms = global.Date.now();\n'],
    ['globalThis["Date"]', "export const now = new globalThis['Date']();\n"],
    ['window["Date"]', "export const now = new window['Date']();\n"],
    ['global["Date"]', "export const now = new global['Date']();\n"],
    ['window.globalThis.Date', 'export const now = new window.globalThis.Date();\n'],
    ['globalThis.global.Date', 'export const now = new globalThis.global.Date();\n'],
    ['window.globalThis["Date"]', "export const now = new window.globalThis['Date']();\n"],
    [
      'window.globalThis からの分割代入',
      'const { Date: D } = window.globalThis;\nexport const now = new D();\n',
    ],
    ['globalThis からの分割代入', 'const { Date: D } = globalThis;\nexport const now = new D();\n'],
    ['global からの分割代入', 'const { Date: D } = global;\nexport const now = new D();\n'],
    [
      'window からのリテラルキー分割代入',
      "const { 'Date': D } = window;\nexport const now = new D();\n",
    ],
  ])('e2e/**/*.spec.* で Date の利用 (%s) を禁止する', async (_label, code) => {
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(await lintApp(code, filePath), RULES, DATE_FRAGMENT);
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('仕様案の invalid 例（Date.parse と new Date の併用）を検出する', async () => {
    const code =
      'const day = (iso: string) => new Date(Date.parse(iso) + 32400000).getUTCDate();\nexport { day };\n';
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      RULES,
      DATE_FRAGMENT,
    );
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ['Temporal.Now', 'export const today = Temporal.Now.plainDateISO();\n'],
    ['別名代入 const T = Temporal', 'const T = Temporal;\nexport const t = T;\n'],
    ['globalThis.Temporal', 'export const t = globalThis.Temporal;\n'],
    ['window.Temporal', 'export const t = window.Temporal;\n'],
    ['self.Temporal', 'export const t = self.Temporal;\n'],
    ['global.Temporal.Now.instant', 'export const t = global.Temporal.Now.instant();\n'],
    ['globalThis["Temporal"]', "export const t = globalThis['Temporal'];\n"],
    ['globalThis からの分割代入', 'const { Temporal: T } = globalThis;\nexport { T };\n'],
  ])('e2e/**/*.spec.* で Temporal の利用 (%s) を禁止する', async (_label, code) => {
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(await lintApp(code, filePath), RULES, TEMPORAL_FRAGMENT);
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'リテラルでの JST 表示検証',
      "await expect(page.getByTestId('clients.row-updated-at')).toHaveText('2026/04/01 00:30');\n",
    ],
    [
      'qa.setNow の ISO 文字列指定',
      "const session = (await qa.setNow('2026-03-31T15:30:00Z'))._unsafeUnwrap();\nexport { session };\n",
    ],
    ['無関係なオブジェクトの Date プロパティ', 'export const label = labels.Date;\n'],
  ])('e2e/**/*.spec.* の正当な書き方 (%s) は許可する', async (_label, code) => {
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      RULES,
      '検出力が変わります',
    );
    expect(hits).toEqual([]);
  });

  it('e2e/fixtures.ts と非 spec のヘルパーでは Date と Temporal を禁止しない', async () => {
    const code = 'export const now = new Date();\nexport const t = Temporal.Now;\n';
    for (const filePath of NON_SPEC_E2E_FILES) {
      const hits = matchingMessages(await lintApp(code, filePath), RULES, '検出力が変わります');
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: globalThis の別名や動的キー経由の Date 参照は検出しない', async () => {
    const code =
      "const g = globalThis;\nconst key = 'Date';\nexport const a = g.Date;\nexport const b = globalThis[key];\n";
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      RULES,
      DATE_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 2: e2e-spec 全体での条件分岐と既定値 (??・||) の禁止', () => {
  const CONDITIONAL_FRAGMENT =
    'E2E の spec では、ヘルパー関数を含めて条件分岐と既定値（??・||）を使わないでください。前提は expect で確かめ、分岐が必要ならテストを分けてください。';
  const DESTRUCTURING_DEFAULT_FRAGMENT =
    'E2E の spec では、分割代入の既定値（{ a = 0 } / [a = 0]）で値の欠落を埋めないでください。値はそのまま取り出し、前提は expect で確かめてください。';
  const AWAIT_AND_FRAGMENT =
    'E2E の spec では、&& で操作や検証の実行を分岐させないでください。前提は expect で確かめ、分岐が必要ならテストを分けてください。';
  const ALL_ITEM2_FRAGMENTS = [
    CONDITIONAL_FRAGMENT,
    DESTRUCTURING_DEFAULT_FRAGMENT,
    AWAIT_AND_FRAGMENT,
  ] as const;

  it.each([
    [
      'ヘルパー関数内の三項演算子',
      'const pickCount = (c: { readonly active: number } | undefined) => (c ? c.active : 0);\nexport { pickCount };\n',
    ],
    [
      'ヘルパー関数内の ?? 既定値',
      "const getActive = (counts: Readonly<Record<string, { readonly active: number }>>) => counts['clients']?.active ?? 0;\nexport { getActive };\n",
    ],
    [
      'ヘルパー関数内の || 既定値',
      "const fallback = (v: string) => v || 'default';\nexport { fallback };\n",
    ],
    [
      'ヘルパー関数内の if 文',
      'const choose = (ok: boolean): number => {\n  if (ok) {\n    return 1;\n  }\n  return 0;\n};\nexport { choose };\n',
    ],
    [
      'ヘルパー関数内の switch 文',
      "const label = (kind: string): string => {\n  switch (kind) {\n    default:\n      return 'x';\n  }\n};\nexport { label };\n",
    ],
    [
      'テスト関数内の ?? 既定値',
      "import { expect, test } from '../fixtures.ts';\ntest('t', async ({ qa }) => {\n  const count = (await qa.readCount()) ?? 0;\n  expect(count).toBe(1);\n});\n",
    ],
    [
      '論理代入 ??=',
      'const apply = (box: { value?: number }): void => {\n  box.value ??= 0;\n};\nexport { apply };\n',
    ],
    [
      '論理代入 ||=',
      'const apply = (box: { value?: number }): void => {\n  box.value ||= 0;\n};\nexport { apply };\n',
    ],
  ])('e2e/**/*.spec.* で %s を禁止する', async (_label, code) => {
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        CONDITIONAL_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'オブジェクト分割代入の既定値',
      'const readClients = (counts: { readonly clients?: number }) => {\n  const { clients = 0 } = counts;\n  return clients;\n};\nexport { readClients };\n',
    ],
    [
      '配列分割代入の既定値',
      'const readFirst = (rows: readonly (number | undefined)[]) => {\n  const [first = 0] = rows;\n  return first;\n};\nexport { readFirst };\n',
    ],
    [
      '引数分割代入の既定値',
      'const readCount = ({ count = 1 }: { readonly count?: number }) => count;\nexport { readCount };\n',
    ],
  ])('e2e/**/*.spec.* で %s を禁止する', async (_label, code) => {
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        DESTRUCTURING_DEFAULT_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('e2e/**/*.spec.* で右辺が await の && による検証分岐を禁止する', async () => {
    const code =
      "const checkIfVisible = async (page: { isVisible: (s: string) => Promise<boolean> }) =>\n  (await page.isVisible('a')) && (await expect(page).toHaveURL('/x'));\nexport { checkIfVisible };\n";
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        AWAIT_AND_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('playwright/no-conditional-in-test も引き続き有効である', async () => {
    const code =
      "import { expect, test } from '../fixtures.ts';\ntest('t', async ({ page }) => {\n  if (await page.isVisible('a')) {\n    await expect(page).toHaveURL('/');\n  }\n});\n";
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.some((m) => m.ruleId === 'playwright/no-conditional-in-test')).toBe(true);
    expect(matchingMessages(messages, ['no-restricted-syntax'], CONDITIONAL_FRAGMENT).length).toBe(
      1,
    );
  });

  it.each([
    [
      '省略可能チェーン (?.) による前提検証',
      "expect(seeded.counts['tenant-a']['clients']?.active).toBe(21);\n",
    ],
    [
      'waitForResponse 条件での &&',
      "const res = await page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes('/api/clients/'));\nexport { res };\n",
    ],
    [
      '&& の右辺が await を含む比較式',
      'const hasTarget = async (r: { ok: () => boolean; json: () => Promise<{ readonly id: number }> }) =>\n  r.ok() && (await r.json()).id === 1;\nexport { hasTarget };\n',
    ],
    ['関数引数の単純既定値', 'const pageOf = (n = 20): number => n;\nexport { pageOf };\n'],
    [
      '条件分岐を含まない純粋ヘルパー',
      "const pad = (v: number): string => String(v).padStart(2, '0');\nexport { pad };\n",
    ],
  ])('e2e/**/*.spec.* の正当な書き方 (%s) は許可する', async (_label, code) => {
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    const hits = ALL_ITEM2_FRAGMENTS.flatMap((fragment) =>
      matchingMessages(messages, ['no-restricted-syntax'], fragment),
    );
    expect(hits).toEqual([]);
  });

  it('e2e/fixtures.ts と非 spec のヘルパーでは条件分岐・分割代入既定値・await && を禁止しない', async () => {
    const code =
      "export const pick = (a: string | undefined, b: boolean) => (b ? (a ?? 'x') : (a || 'y'));\nexport const unpack = ({ n = 0 }: { readonly n?: number }) => n;\nexport const runIf = async (ok: () => Promise<boolean>, fn: () => Promise<void>) => (await ok()) && (await fn());\n";
    for (const filePath of NON_SPEC_E2E_FILES) {
      const messages = await lintApp(code, filePath);
      const hits = ALL_ITEM2_FRAGMENTS.flatMap((fragment) =>
        matchingMessages(messages, ['no-restricted-syntax'], fragment),
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: 配列添字や filter による分岐は検出しない', async () => {
    const code =
      'const byIndex = (flag: boolean): number => [0, 1][Number(flag)];\nconst found = [1, 2].filter((n) => n > 1);\nexport { byIndex, found };\n';
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      ['no-restricted-syntax'],
      CONDITIONAL_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 3: e2e-spec での version とリテラルの比較禁止', () => {
  const VERSION_FRAGMENT =
    'version の初期値と増え方は楽観ロックの仕様ではありません。作成時や更新前のレスポンスの version と比べてください。';

  it.each([
    ['toBe(2)', 'expect(latestBody.version).toBe(2);\n'],
    ['toEqual(1)', 'expect(intactBody.version).toEqual(1);\n'],
    ['toStrictEqual(2)', 'expect(latestBody.version).toStrictEqual(2);\n'],
    ['.not.toBe(2)', 'expect(latestBody.version).not.toBe(2);\n'],
    ['.not.toEqual(1)', 'expect(latestBody.version).not.toEqual(1);\n'],
    ['body["version"]', "expect(latestBody['version']).toBe(2);\n"],
    ['body?.version', 'expect(latestBody?.version).toBe(2);\n'],
    ['body?.["version"]', "expect(latestBody?.['version']).not.toBe(1);\n"],
    ['bracket matcher', "expect(latestBody.version)['toBe'](2);\n"],
    ['toMatchObject({ version: 2 })', 'expect(latestBody).toMatchObject({ version: 2 });\n'],
    [
      'toEqual({ ..., version: 2 })',
      "expect(latestBody).toEqual({ companyName: 'Acme', version: 2 });\n",
    ],
    [
      'toStrictEqual({ ..., "version": 1 })',
      "expect(latestBody).toStrictEqual({ companyName: 'Acme', 'version': 1 });\n",
    ],
    [
      'ネストしたオブジェクトの version リテラル',
      'expect(res).toMatchObject({ item: { version: 2 } });\n',
    ],
    [
      '.not.toMatchObject({ version: 1 })',
      'expect(latestBody).not.toMatchObject({ version: 1 });\n',
    ],
    [
      'expect.objectContaining({ version: 2 })',
      'expect(latestBody).toEqual(expect.objectContaining({ version: 2 }));\n',
    ],
    ['toEqual([{ id, version: 1 }])', 'expect(listBody.items).toEqual([{ id, version: 1 }]);\n'],
    [
      'toMatchObject([{ version: 1 }])',
      'expect(listBody.items).toMatchObject([{ version: 1 }]);\n',
    ],
    [
      'toContainEqual({ id, version: 1 })',
      'expect(listBody.items).toContainEqual({ id, version: 1 });\n',
    ],
    [
      'expect.arrayContaining([{ version: 1 }])',
      'expect(listBody.items).toEqual(expect.arrayContaining([{ version: 1 }]));\n',
    ],
    ["toHaveProperty('version', 2)", "expect(latestBody).toHaveProperty('version', 2);\n"],
  ])('e2e/**/*.spec.* で %s を禁止する', async (_label, code) => {
    for (const filePath of SPEC_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        VERSION_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    ['レスポンスの version 同士の比較', 'expect(intactBody.version).toBe(createdBody.version);\n'],
    [
      'レスポンスの version との .not.toBe 比較',
      'expect(latestBody.version).not.toBe(createdBody.version);\n',
    ],
    [
      'toMatchObject での変数 version 比較',
      'expect(latestBody).toMatchObject({ version: createdBody.version });\n',
    ],
    [
      '配列期待値での変数 version 比較',
      'expect(listBody.items).toEqual([{ id, version: createdBody.version }]);\n',
    ],
    ['toHaveProperty の存在確認のみ', "expect(latestBody).toHaveProperty('version');\n"],
    [
      'toHaveProperty での変数 version 比較',
      "expect(latestBody).toHaveProperty('version', createdBody.version);\n",
    ],
    [
      '文字列の版番号オブジェクト比較',
      "expect(info).toEqual({ openapi: { version: '1.0.0' } });\n",
    ],
    ['文字列の版番号 toBe 比較', "expect(info.version).toBe('1.0.0');\n"],
    [
      '文字列の版番号 toHaveProperty 比較',
      "expect(info).toHaveProperty('openapi.version', '1.0.0');\n",
    ],
    ['リクエスト本文の version リテラル', 'const body = { version: 1 };\nexport { body };\n'],
    [
      'expect の第 1 引数側のオブジェクトリテラルは誤検知しない',
      'expect(buildPayload({ version: 1 })).toEqual(expected);\n',
    ],
  ])('e2e/**/*.spec.* の正当な書き方 (%s) は許可する', async (_label, code) => {
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      ['no-restricted-syntax'],
      VERSION_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });

  it('e2e/fixtures.ts と非 spec のヘルパーでは version リテラル比較を禁止しない', async () => {
    const code = 'expect(latestBody.version).toBe(2);\n';
    for (const filePath of NON_SPEC_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        VERSION_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: version を別変数に取り出してからの比較は検出しない', async () => {
    const code = 'const v = latestBody.version;\nexpect(v).toBe(2);\n';
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      ['no-restricted-syntax'],
      VERSION_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 4: アプリ向けプリセットで no-repeated-empty-count-in-e2e を e2e-spec のみ有効にする', () => {
  const RULE_ID = '@keel/no-repeated-empty-count-in-e2e';

  it('e2e/**/*.spec.* では有効で、連続する toHaveCount(0) を検出する', async () => {
    const code = [
      "import { expect, test } from '../fixtures.ts';",
      "test('t', async ({ page }) => {",
      "  await expect(page.getByTestId('clients.table.row')).toHaveCount(0);",
      "  await expect(page.getByTestId('clients.table.row')).toHaveCount(0);",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e-spec 以外のファイルではプリセット上でルールが無効 (off) である', async () => {
    for (const filePath of ['e2e/fixtures.ts', 'e2e/helpers/table.ts', 'apps/web/src/x.test.ts']) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('項目 5: アプリ向けプリセットで no-implicit-partial-search-in-e2e を e2e-spec のみ有効にする', () => {
  const RULE_ID = '@keel/no-implicit-partial-search-in-e2e';

  it('e2e/**/*.spec.* では有効で、検索語と異なる文字列の期待を検出する', async () => {
    const code = [
      "import { expect, test } from '../fixtures.ts';",
      "test('[QA-clients.list-C01][B2B:optimistic-lock] t', async ({ page }) => {",
      "  await page.getByTestId('clients.search-input').fill('甲商事');",
      "  await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e-spec 以外のファイルではプリセット上でルールが無効 (off) である', async () => {
    for (const filePath of ['e2e/fixtures.ts', 'e2e/helpers/table.ts', 'apps/web/src/x.test.ts']) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('項目 6: アプリ向けプリセットで require-count-before-read-all-in-e2e を e2e-spec のみ有効にする', () => {
  const RULE_ID = '@keel/require-count-before-read-all-in-e2e';

  it('e2e/**/*.spec.* では有効で、toHaveCount なしの allTextContents() を検出する', async () => {
    const code = [
      "import { expect, test } from '../fixtures.ts';",
      "test('t', async ({ page }) => {",
      "  const rows = await page.getByTestId('clients.table.row').allTextContents();",
      '  expect(rows).toBeDefined();',
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e-spec 以外のファイルではプリセット上でルールが無効 (off) である', async () => {
    for (const filePath of ['e2e/fixtures.ts', 'e2e/helpers/table.ts', 'apps/web/src/x.test.ts']) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('項目 7: e2e/** 全体での unrouteAll の禁止', () => {
  const UNROUTE_ALL_FRAGMENT =
    'unrouteAll は、QA フィクスチャが HTTP キャッシュを切るために登録した経路も外し、操作者の判定を誤らせるため禁止です。';
  const ALL_E2E_FILES = ['e2e/qa/clients.list.qa.spec.ts', 'e2e/fixtures.ts', 'e2e/helpers/net.ts'];

  it.each([
    ['context.unrouteAll()', 'await context.unrouteAll();\n'],
    ['page.context().unrouteAll()', 'await page.context().unrouteAll();\n'],
    ['page.unrouteAll()（レシーバを問わず禁止）', 'await page.unrouteAll();\n'],
    ['別名経由 c.unrouteAll()', 'const c = context;\nawait c.unrouteAll();\n'],
    ["ブラケット記法 context['unrouteAll']()", "await context['unrouteAll']();\n"],
    ['オプショナルチェーン context?.unrouteAll()', 'await context?.unrouteAll();\n'],
    [
      '分割代入 const { unrouteAll } = context',
      'const { unrouteAll } = context;\nawait unrouteAll();\n',
    ],
    ['関数取り出し const fn = context.unrouteAll', 'const fn = context.unrouteAll;\nawait fn();\n'],
    ['テンプレートリテラルのキー', 'await context[`unrouteAll`]();\n'],
    [
      'テンプレートリテラルのキーの分割代入',
      'const { [`unrouteAll`]: u } = context;\nawait u();\n',
    ],
  ])('e2e/** 全体で %s を禁止する', async (_label, code) => {
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-properties'],
        UNROUTE_ALL_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it('unrouteAll を使わない通常のページ操作や同名ローカル関数は許可する', async () => {
    const code =
      "await page.goto('/clients/');\nconst unrouteAll = (): number => 1;\nexport { unrouteAll };\n";
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-properties'],
        UNROUTE_ALL_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: 動的キー経由の unrouteAll 呼び出しは検出しない', async () => {
    const code = "const key = 'unrouteAll';\nawait context[key]();\n";
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      ['no-restricted-properties'],
      UNROUTE_ALL_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 8: e2e/** 全体での createKeelTest roleSchema 直書き禁止', () => {
  const ROLE_SCHEMA_FRAGMENT =
    'roleSchema を e2e 側で定義しないでください。サーバーと食い違うと操作者の判定が誤ります。サーバーの認証ミドルウェアに渡しているのと同じスキーマを import して渡してください。';
  const ALL_E2E_FILES = [
    'e2e/fixtures.ts',
    'e2e/qa/clients.list.qa.spec.ts',
    'e2e/helpers/setup.ts',
  ];

  it.each([
    [
      'z.enum([...]) の直書き',
      "export const test = createKeelTest(base, expect, { roleSchema: z.enum(['admin']) });\n",
    ],
    [
      'z.string() の直書き',
      'export const test = createKeelTest(base, expect, { roleSchema: z.string() });\n',
    ],
    [
      "文字列キー 'roleSchema' の直書き",
      "export const test = createKeelTest(base, expect, { 'roleSchema': z.enum(['admin']) });\n",
    ],
  ])('e2e/** 全体で %s を禁止する', async (_label, code) => {
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        ROLE_SCHEMA_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      'import した識別子を渡す形',
      'export const test = createKeelTest(base, expect, { roleSchema: RoleSchema });\n',
    ],
    [
      '省略形プロパティ { roleSchema }',
      'export const test = createKeelTest(base, expect, { roleSchema });\n',
    ],
    ['第 3 引数なしの createKeelTest', 'export const test = createKeelTest(base, expect);\n'],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        ROLE_SCHEMA_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: ローカル変数に定義したスキーマやオプション変数経由は検出しない', async () => {
    const code = [
      "const RoleSchema = z.enum(['admin']);",
      'export const testA = createKeelTest(base, expect, { roleSchema: RoleSchema });',
      'const options = { roleSchema: z.string() };',
      'export const testB = createKeelTest(base, expect, options);',
      '',
    ].join('\n');
    const hits = matchingMessages(
      await lintApp(code, 'e2e/fixtures.ts'),
      ['no-restricted-syntax'],
      ROLE_SCHEMA_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('項目 9: e2e/** 全体での apiRequest idempotencyKey への newIdempotencyKey() 直書き禁止', () => {
  const IDEMPOTENCY_FRAGMENT =
    'idempotencyKey に newIdempotencyKey() を直接書くと、毎回別のキーになり再送になりません。const key = qa.newIdempotencyKey(); で変数に取り、同じ key を各 apiRequest に渡してください。再送を検証しない場合は idempotencyKey を省略してください（自動で付きます）。';
  const ALL_E2E_FILES = ['e2e/qa/clients.list.qa.spec.ts', 'e2e/fixtures.ts', 'e2e/helpers/api.ts'];

  it.each([
    [
      'qa.apiRequest での直書き',
      "await qa.apiRequest('POST', path, { data, idempotencyKey: qa.newIdempotencyKey() });\n",
    ],
    [
      'child.apiRequest での直書き',
      "await child.apiRequest('POST', path, { data, idempotencyKey: qa.newIdempotencyKey() });\n",
    ],
    [
      'ブラケット記法・文字列キーでの直書き',
      "await qa['apiRequest']('POST', path, { data, 'idempotencyKey': qa['newIdempotencyKey']() });\n",
    ],
    [
      '関数直接呼び出しの直書き',
      "await apiRequest('POST', path, { data, idempotencyKey: newIdempotencyKey() });\n",
    ],
  ])('e2e/** 全体で %s を禁止する', async (_label, code) => {
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        IDEMPOTENCY_FRAGMENT,
      );
      expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
    }
  });

  it.each([
    [
      '変数に取って同じキーを渡す形',
      "const key = qa.newIdempotencyKey();\nawait qa.apiRequest('POST', path, { data, idempotencyKey: key });\nawait child.apiRequest('POST', path, { data, idempotencyKey: key });\n",
    ],
    ['idempotencyKey を省略する形', "await qa.apiRequest('POST', path, { data });\n"],
    [
      'idempotencyKey に null を渡す形',
      "await qa.apiRequest('POST', path, { data, idempotencyKey: null });\n",
    ],
  ])('正当な書き方 (%s) は許可する', async (_label, code) => {
    for (const filePath of ALL_E2E_FILES) {
      const hits = matchingMessages(
        await lintApp(code, filePath),
        ['no-restricted-syntax'],
        IDEMPOTENCY_FRAGMENT,
      );
      expect({ filePath, hits }).toEqual({ filePath, hits: [] });
    }
  });

  it('既知の制限: オプション変数経由やスプレッド経由の直書きは検出しない', async () => {
    const code = [
      'const options = { data, idempotencyKey: qa.newIdempotencyKey() };',
      "await qa.apiRequest('POST', path, options);",
      "await qa.apiRequest('POST', path, { data, ...{ idempotencyKey: qa.newIdempotencyKey() } });",
      '',
    ].join('\n');
    const hits = matchingMessages(
      await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts'),
      ['no-restricted-syntax'],
      IDEMPOTENCY_FRAGMENT,
    );
    expect(hits).toEqual([]);
  });
});

describe('rules-e2e-2 項目 1: アプリ向けプリセットで static-qa-test-title を e2e-qa-spec のみ有効にする', () => {
  const RULE_ID = '@keel/static-qa-test-title';

  it('e2e/qa/**/*.qa.spec.* では有効で、規約外のタイトルを検出する', async () => {
    const code = [
      "import { test } from '../fixtures.ts';",
      "test('取引先を登録できる', async () => {});",
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e/smoke.spec.ts を含む e2e-qa-spec 以外のファイルではプリセット上で無効 (off) である', async () => {
    for (const filePath of [
      'e2e/smoke.spec.ts',
      'e2e/fixtures.ts',
      'e2e/helpers/table.ts',
      'apps/web/src/x.test.ts',
    ]) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('rules-e2e-2 項目 2: アプリ向けプリセットで require-qa-reset-in-qa-spec を e2e-qa-spec のみ有効にする', () => {
  const RULE_ID = '@keel/require-qa-reset-in-qa-spec';

  it('e2e/qa/**/*.qa.spec.* では有効で、qa.resetAndSeed 欠落を検出する', async () => {
    const code = [
      "import { test } from '../fixtures.ts';",
      "test('[QA-clients.list-H01][A1] 一覧', async ({ page }) => {",
      "  await page.goto('/clients/');",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e/smoke.spec.ts を含む e2e-qa-spec 以外のファイルではプリセット上で無効 (off) である', async () => {
    for (const filePath of [
      'e2e/smoke.spec.ts',
      'e2e/fixtures.ts',
      'e2e/helpers/table.ts',
      'apps/web/src/x.test.ts',
    ]) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('rules-e2e-2 項目 3: アプリ向けプリセットで no-inconsistent-idempotency-key-in-e2e を e2e-spec のみ有効にする', () => {
  const RULE_ID = '@keel/no-inconsistent-idempotency-key-in-e2e';

  it('e2e/**/*.spec.* では有効で、異メソッド使い回しを検出する', async () => {
    const code = [
      "import { test } from '../fixtures.ts';",
      "test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {",
      '  await qa.resetAndSeed(scenario);',
      '  const key = qa.newIdempotencyKey();',
      "  await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });",
      "  await qa.apiRequest('PATCH', targetPath, { idempotencyKey: key, data });",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('idempotencyKey に newIdempotencyKey() を直書きした場合は rules-e2e 項目 9 のみ報告され二重エラーにならない', async () => {
    const code = [
      "import { test } from '../fixtures.ts';",
      "test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {",
      '  await qa.resetAndSeed(scenario);',
      "  await qa.apiRequest('POST', path, { idempotencyKey: qa.newIdempotencyKey(), data });",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(0);
    expect(
      messages.filter(
        (m) =>
          m.ruleId === 'no-restricted-syntax' &&
          m.message.includes('idempotencyKey に newIdempotencyKey() を直接書くと'),
      ),
    ).toHaveLength(1);
  });

  it('e2e-spec 以外のファイルではプリセット上で無効 (off) である', async () => {
    for (const filePath of ['e2e/fixtures.ts', 'e2e/helpers/api.ts', 'apps/web/src/x.test.ts']) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});

describe('rules-e2e-2 項目 4: アプリ向けプリセットで require-state-check-after-idempotent-write-in-e2e を e2e-spec のみ有効にする', () => {
  const RULE_ID = '@keel/require-state-check-after-idempotent-write-in-e2e';

  it('e2e/**/*.spec.* では有効で、最後の更新系 apiRequest 後に GET がない冪等性テストを検出する', async () => {
    const code = [
      "import { test } from '../fixtures.ts';",
      "test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {",
      '  await qa.resetAndSeed(scenario);',
      '  const key = qa.newIdempotencyKey();',
      "  await qa.apiRequest('POST', path, { idempotencyKey: key, data });",
      "  await qa.apiRequest('POST', path, { idempotencyKey: key, data });",
      '});',
      '',
    ].join('\n');
    const messages = await lintApp(code, 'e2e/qa/clients.list.qa.spec.ts');
    expect(messages.filter((m) => m.ruleId === RULE_ID)).toHaveLength(1);
  });

  it('e2e-spec 以外のファイルではプリセット上で無効 (off) である', async () => {
    for (const filePath of ['e2e/fixtures.ts', 'e2e/helpers/api.ts', 'apps/web/src/x.test.ts']) {
      const config = await appEslint.calculateConfigForFile(`/repo/${filePath}`);
      expect({ filePath, entry: config?.rules?.[RULE_ID] }).toEqual({ filePath, entry: [0] });
    }
  });
});
