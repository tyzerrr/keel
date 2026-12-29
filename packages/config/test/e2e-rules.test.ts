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
