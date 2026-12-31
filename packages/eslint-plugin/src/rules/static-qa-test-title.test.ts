import tsParser from '@typescript-eslint/parser';
import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { describe, expect, it } from 'vitest';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticQaTestTitleRule } from './static-qa-test-title.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

const ASSUMPTION_ID_HINT = 'A<n> または <接頭辞>-A<n>（例: A4、W3-A12。接頭辞は大文字と数字）';

const PENDING_FORMAT_HINT =
  '@pending: の直後に空白を入れず、半角で A4 や W3-A12 の形の ID を 1 つだけ続け、ID（または閉じ丸括弧）の後ろは空白で区切ってください（複数あるときは @pending:A4 @pending:A5 のように 1 件ずつ空白で区切って書いてください）';

const newUnmarkedIdReason = (bareId: string): string =>
  `@pending より後ろに印のない ID "${bareId}" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`;

const newError = (reason: string) => ({
  messageId: 'invalidQaTestTitle' as const,
  data: { reason },
});

const newDescribeError = (reason: string) => ({
  messageId: 'invalidQaDescribeTitle' as const,
  data: { reason },
});

const linter = new Linter({ configType: 'flat', cwd: '/repo' });

const lintMessages = (statement: string): readonly string[] =>
  linter
    .verify(
      `import { test } from '../fixtures.ts';\n${statement}`,
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser },
        plugins: { keel: { rules: { 'static-qa-test-title': staticQaTestTitleRule } } },
        rules: { 'keel/static-qa-test-title': 'error' },
      },
      filename,
    )
    .map(({ message }) => message);

describe('static-qa-test-title の違反文言', () => {
  it('接頭辞つき前提 ID の例（W3-A12）を含む', () => {
    expect(staticQaTestTitleRule.meta.messages.invalidQaTestTitle).toContain(ASSUMPTION_ID_HINT);
  });

  it.each([
    ['塊が不正', "test('[QA-clients.list-H01][A4] 本文 @pending:A4。', async () => {});"],
    ['まがいもの', "test('[QA-clients.list-H01][A4] 本文 pending:A4', async () => {});"],
    ['後続の裸の ID', "test('[QA-clients.list-H01][A4] 本文 @pending:A4 A5', async () => {});"],
    [
      '文字を含む語の後ろの裸の ID',
      "test('[QA-clients.list-H01][A4] 本文 @pending:A4 と A5', async () => {});",
    ],
    ['test.describe の塊が不正', "test.describe('一覧 @pending:A4。', () => {});"],
    ['test.describe の後続の裸の ID', "test.describe('一覧 @pending:A4 A5', () => {});"],
  ])('承認待ちの違反（%s）では直し方の説明を 1 回だけ出す', (_label, statement) => {
    const messages = lintMessages(statement);
    expect(messages).toHaveLength(1);
    const surroundings = messages[0]?.split(PENDING_FORMAT_HINT) ?? [];
    expect(surroundings).toHaveLength(2);
    expect(surroundings.join('')).not.toContain('空白で区切って');
  });

  it.each([
    ['タイトルの形式', "test('一覧を表示できる', async () => {});"],
    ['oracle', "test('[QA-clients.list-H01][根拠なし] 本文', async () => {});"],
    ['featureId', "test('[QA-invoices.list-H01][A4] 本文', async () => {});"],
    ['文字列リテラルでないタイトル', 'test(title, async () => {});'],
  ])('承認待ちと関係のない違反（%s）には承認待ちの直し方を出さない', (_label, statement) => {
    const messages = lintMessages(statement);
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toContain('@pending');
    expect(messages[0]).not.toContain('空白で区切って');
  });
});

const LOOP_CASES = [
  [
    'for',
    "for (let i = 0; i < 2; i += 1) { test('[QA-clients.list-H01][A1] a', async () => {}); }",
  ],
  ['for-in', "for (const key in roles) { test('[QA-clients.list-H01][A1] a', async () => {}); }"],
  ['while', "while (next()) { test('[QA-clients.list-H01][A1] a', async () => {}); }"],
  ['do-while', "do { test('[QA-clients.list-H01][A1] a', async () => {}); } while (next());"],
  [
    'Array.from',
    "Array.from({ length: 2 }, () => { test('[QA-clients.list-H01][A1] a', async () => {}); });",
  ],
  ...['map', 'flatMap', 'reduce', 'reduceRight'].map((method) => [
    method,
    `roles.${method}(() => { test('[QA-clients.list-H01][A1] a', async () => {}); });`,
  ]),
] as const;

ruleTester.run('static-qa-test-title', staticQaTestTitleRule, {
  valid: [
    {
      name: '印より後ろに裸の ID がないタイトル（ID ごとの印・ID の形でない語・印より前の ID・引用の中の ID）を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R20][A4] 検証 @pending:A4 と @pending:A5', async () => {});
        test('[QA-clients.list-R21][A4] 検証 @pending:A4 と @pending:W3-A5', async () => {});
        test('[QA-clients.list-R22][A4] 検証 @pending:A4 B2B 取引先の一覧', async () => {});
        test('[QA-clients.list-R23][A4] 検証 @pending:A4 S3 へのアップロード', async () => {});
        test('[QA-clients.list-R24][A4] 検証 @pending:A4 CSV と PDF を出力する', async () => {});
        test('[QA-clients.list-R25][A4] 検証 @pending:A4 ISO8601 形式で HTTP 404 を返す', async () => {});
        test('[QA-clients.list-R26][A4] 検証 @pending:A4 と 2A5 と A5x', async () => {});
        test('[QA-clients.list-R27][A4] 検証 帳票を A5 判で印刷する @pending:A4', async () => {});
        test('[QA-clients.list-R40][SPEC:"A5 判"] 検証 @pending:A4', async () => {});
        test.describe('一覧 @pending:A4 と @pending:A5', () => {});
      `,
    },
    {
      name: 'F1: 印の後ろに空白のない 32 万文字が続いても、長さに見合う時間で判定する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('@pending:A4 ${'x'.repeat(320_000)}', () => {});
      `,
    },
    {
      name: '仕様案の valid: SPEC oracle を持つタイトル',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][SPEC:"取引先の一覧が見られること"] 一覧に表示される', async ({ page }) => {});
      `,
    },
    {
      name: '仕様案の valid: Assumption oracle と @pending タグを持つタイトル',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A2] 仮決定どおり拒否される @pending:A2', async ({ page }) => {});
      `,
    },
    {
      name: 'スキル（keel-qa）の @pending 記入例を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R03][A2] 請求書が紐づく取引先の論理削除可否が仮決定どおりに制御される @pending:A2', async () => {});
      `,
    },
    {
      name: 'SPEC 引用内の pending:A4 を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H03][SPEC:"ステータス pending:A4 の扱い"] 本文', async () => {});
      `,
    },
    {
      name: 'SPEC 引用内の pending: を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H04][SPEC:"pending: は保留を意味する"] 本文', async () => {});
      `,
    },
    {
      name: 'SPEC 引用内で直後が ID でない @pending: を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H31][SPEC:"@pending: の説明"] 本文', async () => {});
        test('[QA-clients.list-H32][SPEC:"@pending:A4x"] 本文', async () => {});
      `,
    },
    {
      name: 'SPEC 引用内の小文字 @pending:a4 を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H07][SPEC:"@pending:a4"] 本文', async () => {});
      `,
    },
    {
      name: 'SPEC 引用内のコロンなし @pending・大文字始まり @Pending:A4・非印 pending: と本文 @pending:A5 の併用を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H20][SPEC:"@pending の説明"] 本文', async () => {});
        test('[QA-clients.list-H21][SPEC:"@Pending:A4"] 本文', async () => {});
        test('[QA-clients.list-H22][SPEC:"pending: は保留"] 本文 @pending:A5', async () => {});
      `,
    },
    {
      name: '接頭辞つき Assumption oracle と @pending（閉じ括弧直前・複数・通常語を含む）を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][P2A1-A1] 接頭辞つき仮決定 @pending:P2A1-A1', async () => {});
        test('[QA-clients.list-R02][W3-A12] 全角かっこ直前（@pending:W3-A12）', async () => {});
        test('[QA-clients.list-R04][A4] 半角かっこ直前 (@pending:A4)', async () => {});
        test('[QA-clients.list-R06][A4] 複数 @pending:A4 @pending:P2A1-A1', async () => {});
        test('[QA-clients.list-R10][A4] 括弧付き複数（@pending:A4） （@pending:A5）', async () => {});
        test('[QA-clients.list-R11][A4] 記号区切り印つき @pending:A4 / @pending:A5', async () => {});
        test('[QA-clients.list-R12][A4] 後続英数字 @pending:A4 A5x', async () => {});
        test('[QA-clients.list-R14][A4] 記号＋後続英数字 @pending:A4 , A5x', async () => {});
        test('[QA-clients.list-R13][A4] 後続説明 @pending:A4 - 権限は仮決定', async () => {});
        test('[QA-clients.list-R15][A4] 数字と通常語 @pending:A4 3 件まで', async () => {});
        test('[QA-clients.list-R07][A4] pending 状態の請求書を一覧に出す', async () => {});
        test('[QA-clients.list-R08][A4] status が pending のときは編集できる', async () => {});
        test('[QA-clients.list-R09][A4] status: pending の請求書を表示する', async () => {});
      `,
    },
    {
      name: 'すべての有効区分と B2B oracle を受け入れる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][B2B:pagination-20] H', async () => {});
        test('[QA-clients.list-V02][B2B:strict-body-400] V', async () => {});
        test('[QA-clients.list-B03][B2B:soft-delete] B', async () => {});
        test('[QA-clients.list-R04][B2B:error-order-401-403-400-404] R', async () => {});
        test('[QA-clients.list-T05][B2B:tenant-isolation] T', async () => {});
        test('[QA-clients.list-S06][B2B:utc-store-jst-display] S', async () => {});
        test('[QA-clients.list-C07][B2B:idempotency] C', async () => {});
        test('[QA-clients.list-G08][A10] G', async () => {});
      `,
    },
    {
      name: 'HQ 決定の既知の制限: B2B:<ID> の ID が既定一覧にあるかは検査しない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][B2B:unknown-id] 一覧に表示される', async ({ page }) => {});
      `,
    },
    {
      name: 'test.describe の直下で静的に書いたテストと修飾子付きテストは許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe.configure({ mode: 'serial' });
        test.describe('取引先一覧', () => {
          test('[QA-clients.list-H01][A1] 一覧に表示される', async () => {});
          test.only('[QA-clients.list-H02][A1] 単独実行', async () => {});
          test.skip('[QA-clients.list-H03][A1] スキップ', async () => {});
          test.fixme('[QA-clients.list-H04][A1] 修正予定', async () => {});
          test.fail('[QA-clients.list-H05][A1] 失敗予定', async () => {});
        });
        test.describe('pending 状態の取引先', () => {
          test('[QA-clients.list-R01][A2] 削除を拒否する @pending:A2', async () => {});
        });
        test.describe('一覧（@pending:A4）', () => {
          test('[QA-clients.list-R02][A4] 仮決定どおり', async () => {});
        });
        test.describe('一覧（@pending:P2A1-A1）', () => {
          test('[QA-clients.list-R03][P2A1-A1] 接頭辞つき仮決定', async () => {});
        });
        test.describe(() => {
          test('[QA-clients.list-H06][A1] 無名 describe', async () => {});
        });
      `,
    },
    {
      name: 'テスト本体内の test.step や実行時アノテーション呼び出しは誤検知しない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.beforeEach(async () => {});
        test('[QA-clients.list-H01][A1] 一覧に表示される', async () => {
          await test.step('手順 1', async () => {});
          test.skip();
        });
      `,
    },
    {
      name: 'ネストした e2e/qa 配下のファイル名から featureId を取り出せる',
      filename: '/repo/e2e/qa/billing/clients.list.qa.spec.ts',
      code: `
        import { test } from '../../fixtures.ts';
        test('[QA-clients.list-H01][A1] 一覧に表示される', async () => {});
      `,
    },
    {
      name: 'e2e/smoke.spec.ts など QA 以外の E2E spec は対象外',
      filename: '/repo/e2e/smoke.spec.ts',
      code: `
        import { test } from './fixtures.ts';
        test('ホーム画面が表示される', async ({ page }) => {});
      `,
    },
    {
      name: 'packages/e2e 配下は対象外',
      filename: '/repo/packages/e2e/qa/clients.list.qa.spec.ts',
      code: `
        import { test } from './fixtures.ts';
        test('通常のテスト', async () => {});
      `,
    },
  ],
  invalid: [
    ...(
      [
        ['@pending:A4 と A5', 'A5'],
        ['@pending:A4 および A5', 'A5'],
        ['@pending:A4 and A5', 'A5'],
        ['@pending:A4 , 2 A5', 'A5'],
        ['@pending:A4 1/A5', 'A5'],
        ['@pending:A4 とA5', 'A5'],
        ['@pending:A4 と a5', 'a5'],
        ['@pending:A4 と W3-A12', 'W3-A12'],
        ['@pending:A4 の検証（A5）', 'A5'],
        ['@pending:A4 帳票を A5 判で印刷する', 'A5'],
        ['@pending:A4 と @pending:A5 と A6', 'A6'],
        ['@pending:A4]A5', 'A5'],
        ['@pending:A4 と A5 と A6', 'A5'],
      ] as const
    ).flatMap(([body, bareId]) => [
      {
        name: `test のタイトルで正しい印より後ろに裸の ID がある: ${body}`,
        filename,
        code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 ${body}', async () => {});
      `,
        errors: [newError(newUnmarkedIdReason(bareId))],
      },
      {
        name: `test.describe のタイトルで正しい印より後ろに裸の ID がある: ${body}`,
        filename,
        code: `
        import { test } from '../fixtures.ts';
        test.describe('一覧 ${body}', () => {});
      `,
        errors: [newDescribeError(newUnmarkedIdReason(bareId))],
      },
    ]),
    {
      name: 'F2: test.describe のタイトルで、正しい印と裸の ID の間に改行がある',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('一覧 @pending:A4 と\\nA5', () => {});
      `,
      errors: [newDescribeError(newUnmarkedIdReason('A5'))],
    },
    {
      name: '仕様案の invalid: 規約に沿わない通常タイトル',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('取引先を登録できる', async ({ page }) => {});
      `,
      errors: [{ messageId: 'invalidQaTestTitle' }],
    },
    {
      name: '仕様案の invalid: ファイル名と異なる featureId',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-invoices.list-H01][A1] 一覧に表示される', async ({ page }) => {});
      `,
      errors: [{ messageId: 'invalidQaTestTitle' }],
    },
    {
      name: 'テンプレートリテラル（式あり・式なし）・文字列連結・変数は文字列リテラルでないため違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        const label = '一覧';
        const title = '[QA-clients.list-H01][A1] 一覧に表示される';
        test(\`[QA-clients.list-H01][A1] \${label}\`, async () => {});
        test(\`[QA-clients.list-H02][A1] 一覧に表示される\`, async () => {});
        test('[QA-clients.list-H03][A1] ' + '一覧に表示される', async () => {});
        test(title, async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: '区分文字の誤り・桁数不足・期待挙動の欠落は形式違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-X01][A1] 区分誤り', async () => {});
        test('[QA-clients.list-H1][A1] 桁数不足', async () => {});
        test('[QA-clients.list-H001][A1] 桁数超過', async () => {});
        test('[QA-clients.list-H01][A1]', async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: 'oracle が SPEC:"..." / B2B:<ID> / A<n> のいずれでもない場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][OTHER:foo] 不正 oracle', async () => {});
        test('[QA-clients.list-H02][SPEC:""] 空 SPEC', async () => {});
        test('[QA-clients.list-H03][SPEC:取引先] 引用符なし SPEC', async () => {});
        test('[QA-clients.list-H04][B2B:] 空 B2B', async () => {});
        test('[QA-clients.list-H05][B2B:   ] 空白のみ B2B', async () => {});
        test('[QA-clients.list-H06][A] 数字なし Assumption', async () => {});
        test('[QA-clients.list-H07][p2-A1] 小文字接頭辞', async () => {});
        test('[QA-clients.list-H08][P2-] 番号なし接頭辞', async () => {});
        test('[QA-clients.list-H09][P2-A] 数字なし接頭辞', async () => {});
        test('[QA-clients.list-H10][-A1] 空接頭辞', async () => {});
        test('[QA-clients.list-H11][P2--A1] 連続ハイフン', async () => {});
        test('[QA-clients.list-H12][P2-A1-A2] 二重ハイフン', async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        newError(
          `oracle "p2-A1" が SPEC:"..." / B2B:<ID> / ${ASSUMPTION_ID_HINT} のいずれにも一致しません`,
        ),
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: 'タイトル内の @pending 表記が前提 ID の文法に合わない場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 小文字 @pending:a4', async () => {});
        test('[QA-clients.list-R02][A4] 空白あり @pending: A4', async () => {});
        test('[QA-clients.list-R03][A4] 末尾ゴミ @pending:A4x', async () => {});
        test('[QA-clients.list-R04][A4] コロンなし @pending', async () => {});
        test('[QA-clients.list-R05][A4] 大文字混じり @Pending:A4', async () => {});
        test('[QA-clients.list-R06][A4] 不正接頭辞 @pending:p2-A1', async () => {});
        test('[QA-clients.list-R07][A4] 二重ハイフン @pending:P2-A1-A2', async () => {});
      `,
      errors: [
        newError(`@pending 表記 "@pending:a4" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:A4x" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@Pending:A4" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:p2-A1" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:P2-A1-A2" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '全角・ゼロ幅文字・空白入り・@ なし・列挙の pending 表記は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 全角 ＠pending:A4', async () => {});
        test('[QA-clients.list-R02][P2A1-A1] 接頭辞全角 ＠pending:P2A1-A1', async () => {});
        test('[QA-clients.list-R03][A4] 記号なし pending:A4', async () => {});
        test('[QA-clients.list-R04][P2A1-A1] 接頭辞記号なし pending:P2A1-A1', async () => {});
        test('[QA-clients.list-R05][A4] 全角文字 @ｐending:A4', async () => {});
        test('[QA-clients.list-R06][A4] 空白入り @ pending:A4', async () => {});
        test('[QA-clients.list-R07][A4] ゼロ幅 @\u200Bpending:A4', async () => {});
        test('[QA-clients.list-R08][A4] 途中ゼロ幅 @pen\u200Cding:A4', async () => {});
        test('[QA-clients.list-R09][A4] 途中 U+200D @pen\u200Dding:A4', async () => {});
        test('[QA-clients.list-R10][A4] 途中 U+2060 @pen\u2060ding:A4', async () => {});
        test('[QA-clients.list-R11][A4] 途中 U+FEFF @pen\uFEFFding:A4', async () => {});
        test('[QA-clients.list-R12][A4] 全角末尾 @pending:A4ｘ', async () => {});
        test('[QA-clients.list-R13][A4] ゼロ幅末尾 @pending:A4\u200Bx', async () => {});
        test('[QA-clients.list-R14][A4] カンマ列挙 @pending:A4,A5', async () => {});
        test('[QA-clients.list-R15][A4] 読点列挙 @pending:A4、A5', async () => {});
        test('[QA-clients.list-R16][P2A1-A1] 接頭辞列挙 @pending:P2A1-A1,P2A1-A2', async () => {});
        test('[QA-clients.list-R17][A4] 末尾全角数字 @pending:A4５', async () => {});
        test('[QA-clients.list-R18][A4] 末尾ゼロ幅数字 @pending:A4\u200B5', async () => {});
        test('[QA-clients.list-R19][P2A1-A1] 接頭辞末尾全角数字 @pending:P2A1-A1２', async () => {});
        test('[QA-clients.list-R20][P2A1-A1] 接頭辞末尾ゼロ幅数字 @pending:P2A1-A1\u200B2', async () => {});
        test('[QA-clients.list-R21][A4] 途中 U+00AD @pen\u00ADding:A4', async () => {});
        test('[QA-clients.list-R22][A4] 途中 U+200E @pen\u200Eding:A4', async () => {});
        test('[QA-clients.list-R23][A4] 途中 U+200F @pen\u200Fding:A4', async () => {});
        test('[QA-clients.list-R24][A4] 末尾 U+00AD 数字 @pending:A4\u00AD5', async () => {});
      `,
      errors: [
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(`@pending 表記 "@pending:A4x" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:A4x" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:A4,A5" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:A4、A5" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:P2A1-A1,P2A1-A2" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '塊として不正な未知の区切り・範囲表記・末尾文字を含む @pending は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4〜A6', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4〜A6" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 全角チルダ範囲 @pending:A4～A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4～A6', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4~A6" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 半角チルダ範囲 @pending:A4~A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4~A6', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4~A6" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: セミコロン列挙 @pending:A4;A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4;A5', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4;A5" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 矢印列挙 @pending:A4→A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4→A5', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4→A5" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 縦棒列挙 @pending:A4|A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4|A5', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4|A5" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 二重ドット範囲 @pending:A4..A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4..A6', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4..A6" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 直後日本語 @pending:A4のため',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4のため', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4のため" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 閉じ括弧の直後に続く文字（@pending:A4）のため',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証（@pending:A4）のため', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4)のため" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 二重閉じ括弧（（@pending:A4））',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証（（@pending:A4））', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4))" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 連続する @pending:A4@pending:A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4@pending:A5', async () => {});
      `,
      errors: [
        newError(`@pending 表記 "@pending:A4@pending:A5" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '塊として不正: 読点で繋いだ複数（@pending:A4、@pending:A5）',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証（@pending:A4、@pending:A5）', async () => {});
      `,
      errors: [
        newError(`@pending 表記 "@pending:A4、@pending:A5)" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '塊として不正: 接頭辞つき範囲 @pending:W3-A1〜W3-A3',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][W3-A1] 検証 @pending:W3-A1〜W3-A3', async () => {});
      `,
      errors: [
        newError(`@pending 表記 "@pending:W3-A1〜W3-A3" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '塊として不正: 鉤括弧 @pending:A4」',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証「@pending:A4」', async () => {});
      `,
      errors: [newError(`@pending 表記 "@pending:A4」" が不正です（${PENDING_FORMAT_HINT}）`)],
    },
    {
      name: '塊として不正: 句読点直前 @pending:A4。日本語 と読点直前 @pending:A4、その他',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R03][A4] 句読点直前 @pending:A4。日本語', async () => {});
        test('[QA-clients.list-R05][A4] 読点と通常語 @pending:A4、その他', async () => {});
      `,
      errors: [
        newError(`@pending 表記 "@pending:A4。日本語" が不正です（${PENDING_FORMAT_HINT}）`),
        newError(`@pending 表記 "@pending:A4、その他" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）に正規の @pending:A4 がある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][SPEC:"x @pending:A4 "] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用末尾）に @pending:A4 がある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H02][SPEC:"x @pending:A4"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）に全角 ＠pending:A4 がある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H06][SPEC:"＠pending:A4 の記述"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）の @pending:A4 と本文の @pending:A5 の併用は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H08][SPEC:"x @pending:A4"] 本文 @pending:A5', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）の @@pending:A4 は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H14][SPEC:"@@pending:A4"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用末尾）: 請求書を作成できる @pending:A4',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H16][SPEC:"請求書を作成できる @pending:A4"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 複数引用符内）: "請求書を作成できる" "@pending:A4"',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H17][SPEC:"請求書を作成できる" "@pending:A4"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 複数引用符の間）: "仕様A" @pending:A4 "仕様B"',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H18][SPEC:"仕様A" @pending:A4 "仕様B"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内の括弧付き）: x（@pending:A4）',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H19][SPEC:"x（@pending:A4）"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 括弧と句点が続く（@pending:A4）。',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H23][SPEC:"請求書を作成できる（@pending:A4）。"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 句点が続く @pending:A4。',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H24][SPEC:"請求書を作成できる @pending:A4。"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: かぎ括弧の「@pending:A4」',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H25][SPEC:"「@pending:A4」"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 読点で列挙した @pending:A4、A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H26][SPEC:"x @pending:A4、A5"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 範囲の @pending:A4〜A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H05][SPEC:"@pending:A4〜A6 の仕様記述"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 接頭辞つき @pending:W3-A12。',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H27][SPEC:"x @pending:W3-A12。"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: 日本語が続く @pending:A4のため',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H28][SPEC:"x @pending:A4のため"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: ゼロ幅文字を挟んだ @pend\u200bing:A4。',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H29][SPEC:"x @pend\u200bing:A4。"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（SPEC 引用内）: ゼロ幅文字で英字とつながる @pending:A4\u200bx',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H30][SPEC:"x @pending:A4\u200bx"] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（B2B oracle 内）に @pending:A4 を置いた場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H09][B2B:tax-floor @pending:A4] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（B2B:@pending:A4）に @pending を置いた場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H10][B2B:@pending:A4] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（B2B:pending:A4）に pending まがいものを置いた場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H11][B2B:pending:A4] 本文', async () => {});
      `,
      errors: [
        newError(`@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '本文の外（oracle 単独・SPEC 引用外・Assumption 並記）に @pending を置いた場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H11][@pending:A4] 本文', async () => {});
        test('[QA-clients.list-H12][SPEC:"仕様" @pending:A4] 本文', async () => {});
        test('[QA-clients.list-H13][A4 @pending:A4] 本文', async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: '正しい印の後ろに裸の ID が続く: @pending:A4 A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに裸の ID が続く: @pending:A4 W3-A12',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 W3-A12', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "W3-A12" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 , A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 , A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 ,A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 ,A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 / A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 / A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 〜 A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 〜 A6', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 → A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 → A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 ; A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 ; A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに記号＋裸の ID が続く: @pending:A4 & A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 & A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに複数文字記号＋裸の ID が続く: @pending:A4 .. A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 .. A6', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '閉じ括弧付き印の後ろに裸の ID が続く: （@pending:A4） A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証（@pending:A4） A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '閉じ括弧付き印の後ろに記号＋裸の ID が続く: （@pending:A4） / A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証（@pending:A4） / A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに括弧入り裸の ID が続く: @pending:A4 (A5)',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 (A5)', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '2 つ目の印の後ろに裸の ID が続く: @pending:A4 @pending:A5 A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 @pending:A5 A6', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに偶然 ID 形式が続く場合も違反: @pending:A4 A4 サイズの用紙',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 A4 サイズの用紙', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A4" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに小文字の裸の ID が続く: @pending:A4 , a5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 , a5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに小文字の裸の ID が続く: @pending:A4 / a5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 / a5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに小文字の接頭辞付き裸の ID が続く: @pending:A4 ・ w3-a12',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 ・ w3-a12', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "w3-a12" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに小文字の裸の ID が続く: @pending:A4 a5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 a5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに長音記号＋裸の ID が続く: @pending:A4 ー A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 ー A6', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに半角長音記号＋裸の ID が続く: @pending:A4 ｰ A6',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 ｰ A6', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: '正しい印の後ろに数字だけの語＋裸の ID が続く: @pending:A4 1 A5',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-R01][A4] 検証 @pending:A4 1 A5', async () => {});
      `,
      errors: [
        newError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: 'test.describe のタイトルで印の後ろに小文字 ID・長音記号・数字の語＋裸の ID が続く場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('一覧 @pending:A4 , a5', () => {
          test('[QA-clients.list-R01][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 / a5', () => {
          test('[QA-clients.list-R02][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 a5', () => {
          test('[QA-clients.list-R03][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 ー A6', () => {
          test('[QA-clients.list-R04][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 1 A5', () => {
          test('[QA-clients.list-R05][A4] 検証', async () => {});
        });
      `,
      errors: [
        newDescribeError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "a5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "A6" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: 'test.describe のタイトルで印の後ろに裸の ID が続く場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('一覧 @pending:A4 A5', () => {
          test('[QA-clients.list-R01][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 , A5', () => {
          test('[QA-clients.list-R02][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4 / A5', () => {
          test('[QA-clients.list-R03][A4] 検証', async () => {});
        });
      `,
      errors: [
        newDescribeError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `@pending より後ろに印のない ID "A5" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`,
        ),
      ],
    },
    {
      name: 'test.describe のタイトルの塊として不正な @pending は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('一覧 @pending:A4〜A6', () => {
          test('[QA-clients.list-R01][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4;A5', () => {
          test('[QA-clients.list-R02][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4のため', () => {
          test('[QA-clients.list-R03][A4] 検証', async () => {});
        });
      `,
      errors: [
        newDescribeError(`@pending 表記 "@pending:A4〜A6" が不正です（${PENDING_FORMAT_HINT}）`),
        newDescribeError(`@pending 表記 "@pending:A4;A5" が不正です（${PENDING_FORMAT_HINT}）`),
        newDescribeError(`@pending 表記 "@pending:A4のため" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: 'test.describe のタイトルの文字列リテラルにある不正な pending 表記は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('取引先の削除 ＠pending:A2', () => {
          test('[QA-clients.list-R01][A2] 削除を拒否する', async () => {});
        });
        test.describe('一覧 pending:A4', () => {
          test('[QA-clients.list-R02][A4] 検証', async () => {});
        });
        test.describe('一覧 @ pending:A4', () => {
          test('[QA-clients.list-R03][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4, A5', () => {
          test('[QA-clients.list-R04][A4] 検証', async () => {});
        });
        test.describe('一覧 @pending:A4５', () => {
          test('[QA-clients.list-R05][A4] 検証', async () => {});
        });
        test.describe.serial('一覧 ＠pending:P2A1-A1', () => {
          test('[QA-clients.list-R06][P2A1-A1] 検証', async () => {});
        });
        test.describe.only('一覧 @pen\u00ADding:A4', () => {
          test('[QA-clients.list-R07][A4] 検証', async () => {});
        });
        test.describe.skip('一覧 ＠pending:A4', () => {
          test('[QA-clients.list-R08][A4] 検証', async () => {});
        });
        test.describe.fixme('一覧 pending:A4', () => {
          test('[QA-clients.list-R09][A4] 検証', async () => {});
        });
        test.describe.parallel('一覧 @pending:a4', () => {
          test('[QA-clients.list-R10][A4] 検証', async () => {});
        });
      `,
      errors: [
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(`@pending 表記 "@pending:A4," が不正です（${PENDING_FORMAT_HINT}）`),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(
          `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`,
        ),
        newDescribeError(`@pending 表記 "@pending:a4" が不正です（${PENDING_FORMAT_HINT}）`),
      ],
    },
    {
      name: '同じファイル内で QA-<featureId>-<区分><番号> が重複している場合は 2 件目を違反にする',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 1 件目', async () => {});
        test('[QA-clients.list-H01][A2] 2 件目', async () => {});
      `,
      errors: [{ messageId: 'invalidQaTestTitle' }],
    },
    {
      name: 'test.only / test.skip / test.fixme / test.fail とブラケット記法のすり抜けを検出する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.only('不正', async () => {});
        test.skip('不正', async () => {});
        test.fixme('不正', async () => {});
        test.fail('不正', async () => {});
        test['only']('不正', async () => {});
        test['skip']('不正', async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: '別名 import・ローカル別名・間接呼び出し（(0, test)・call・apply・bind）のすり抜けを検出する',
      filename,
      code: `
        import { test as t } from '../fixtures.ts';
        t('別名 import', async () => {});
        const run = t;
        run('ローカル別名', async () => {});
        (0, t)('シーケンス式', async () => {});
        t.call(null, 'call 経由', async () => {});
        t.apply(null, ['apply 経由', async () => {}]);
        const bound = t.bind(null, 'bind 経由');
        bound(async () => {});
      `,
      errors: [
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
        { messageId: 'invalidQaTestTitle' },
      ],
    },
    {
      name: 'test.describe 内のループ（for-of / forEach）によるテスト生成を検出する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.describe('ループ生成', () => {
          for (const role of ['admin', 'viewer']) {
            test('[QA-clients.list-H01][A1] 固定タイトル', async () => {});
          }
          ['a', 'b'].forEach(() => {
            test('[QA-clients.list-H02][A1] forEach 生成', async () => {});
          });
        });
      `,
      errors: [{ messageId: 'invalidQaTestTitle' }, { messageId: 'invalidQaTestTitle' }],
    },
    ...LOOP_CASES.map(([name, code]) => ({
      name: `${name} によるテスト生成を検出する`,
      filename,
      code: `import { test } from '../fixtures.ts';\n${code}`,
      errors: [newError('ループ内で test(...) を生成しています')],
    })),
    {
      name: '違反ごとに理由を報告する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test(title, async () => {});
        test('不正');
        test('[QA-clients.list-H01][TODO] a', async () => {});
        test('[QA-invoices.list-H01][A1] a', async () => {});
        test('[QA-clients.list-H02][A1] a', async () => {});
        test('[QA-clients.list-H02][A2] b', async () => {});
      `,
      errors: [
        newError('タイトルが文字列リテラルではありません'),
        newError('タイトルの形式が [QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動 に一致しません'),
        newError(
          `oracle "TODO" が SPEC:"..." / B2B:<ID> / ${ASSUMPTION_ID_HINT} のいずれにも一致しません`,
        ),
        newError('タイトルの featureId "invoices.list" がファイル名 "clients.list" と一致しません'),
        newError('テスト ID "QA-clients.list-H02" が同じファイル内で重複しています'),
      ],
    },
  ],
});
