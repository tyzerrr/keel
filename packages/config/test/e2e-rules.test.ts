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
