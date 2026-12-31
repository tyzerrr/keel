import { describe, expect, it } from 'vitest';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noImplicitPartialSearchInE2eRule } from './no-implicit-partial-search-in-e2e.ts';

const ruleTester = newRuleTester();

describe('no-implicit-partial-search-in-e2e の違反文言', () => {
  it('接頭辞つき前提 ID の例（P2A1-A1）を含む', () => {
    expect(noImplicitPartialSearchInE2eRule.meta.messages.noImplicitPartialSearch).toContain(
      '[P2A1-A1]',
    );
  });
});

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

const inTest = (body: string, title = '[QA-clients.list-C01][B2B:optimistic-lock] t'): string =>
  `import { expect, test } from '../fixtures.ts';\ntest('${title}', async ({ page }) => {\n${body}\n});\n`;

ruleTester.run('no-implicit-partial-search-in-e2e', noImplicitPartialSearchInE2eRule, {
  valid: [
    {
      name: '仕様案の valid: 期待する文字列の全文で検索し直してから検証する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.getByTestId('clients.search-btn').click();
        await page.getByTestId('clients.form-submit-btn').click();
        await page.getByTestId('clients.search-input').fill('甲商事_先勝');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
    },
    {
      name: 'タイトルの oracle が [A<n>]（Assumption）のテストは対象外',
      filename,
      code: inTest(
        `
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table')).toContainText('株式会社甲商事');
      `,
        '[QA-clients.list-H05][A1] 社名の部分一致で検索できる',
      ),
    },
    {
      name: '複数桁の Assumption ([A12]) も対象外',
      filename,
      code: inTest(
        `
        await page.getByTestId('clients.search-input').fill('甲商事');
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `,
        '[QA-clients.list-H06][A12] 前方一致検索',
      ),
    },
    {
      name: '接頭辞つきの Assumption ([P2A1-A1] / [W3-A12]) も対象外',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-H07][P2A1-A1] 前方一致検索', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
        test('[QA-clients.list-H08][W3-A12] 部分一致検索', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('株式会社甲商事');
        });
      `,
    },
    {
      name: '検索語と完全一致する文字列を期待する場合は許可する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('株式会社アルファ検索対象');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table')).toContainText('株式会社アルファ検索対象');
      `),
    },
    {
      name: 'search-clear-btn クリック後は別の文字列を期待できる',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.getByTestId('clients.search-clear-btn').click();
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
    },
    {
      name: 'search-input に空文字を fill または clear() した後は許可する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.getByTestId('clients.search-input').fill('');
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        await page.getByTestId('clients.search-input').fill('乙商事');
        await page.getByTestId('clients.search-input').clear();
        await expect(page.getByTestId('clients.table')).toContainText('乙商事_先勝');
      `),
    },
    {
      name: 'goto または reload 後は許可する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.goto('/clients/');
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        await page.getByTestId('clients.search-input').fill('乙商事');
        await page.reload();
        await expect(page.getByTestId('clients.table')).toContainText('乙商事_先勝');
      `),
    },
    {
      name: 'goBack / goForward の後は許可する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.goBack();
        await page.goForward();
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
    },
    {
      name: 'page をヘルパーへ渡して再検索した後は許可する',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        const searchClients = async (p: typeof page, q: string) => {
          await p.getByTestId('clients.search-input').fill(q);
          await p.getByTestId('clients.search-btn').click();
        };
        test('[QA-clients.list-C01][B2B:optimistic-lock] t', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await searchClients(page, '甲商事_先勝');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
      `,
    },
    {
      name: '要素の全文一致を比べる toHaveText は部分一致前提ではないため許可する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await expect(page.getByTestId('clients.table.row')).toHaveText('甲商事山田太郎a@example.com');
      `),
    },
    {
      name: '否定検証 (.not.toContainText) は対象外',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await expect(page.getByTestId('clients.table')).not.toContainText('甲商事_別会社');
      `),
    },
    {
      name: '検索語を含まない文字列や別一覧・別ページの検証は許可する',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('全 1 件');
          await expect(page.getByTestId('invoices.table')).toContainText('甲商事_先勝');
          await expect(secondSession.page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
      `,
    },
    {
      name: 'e2e の spec 以外のファイルは対象外',
      filename: '/repo/e2e/fixtures.ts',
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
    },
    {
      name: '既知の制限: 動的テンプレートリテラルや filter({ hasText }) + toHaveCount(1) やヘルパー内検索は検出しない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        const runSearch = async (p: typeof page) => {
          await p.getByTestId('clients.search-input').fill('甲商事');
        };
        test('t', async ({ page }) => {
          await runSearch(page);
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
          const suffix = '_先勝';
          await page.getByTestId('clients.search-input').fill('乙商事');
          await expect(page.getByTestId('clients.table')).toContainText(\`乙商事\${suffix}\`);
          await expect(page.getByTestId('clients.table.row').filter({ hasText: '乙商事_先勝' })).toHaveCount(1);
        });
      `,
    },
  ],
  invalid: [
    {
      name: '仕様案の invalid: 検索語と異なる文字列を clients.table に期待する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await page.getByTestId('clients.search-btn').click();
        await page.getByTestId('clients.form-submit-btn').click();
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: '部分一致（前後どちらにも文字が増える）と table.row も検出する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('アルファ検索');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toContainText('株式会社アルファ検索対象');
      `),
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: 'ロケータと検索語と期待値を const 変数に入れたすり抜けを検出する',
      filename,
      code: inTest(`
        const searchInput = page.getByTestId('clients.search-input');
        const table = page.getByTestId('clients.table');
        const query = '甲商事';
        const renamed = '甲商事_先勝';
        await searchInput.fill(query);
        await expect(table).toContainText(renamed);
      `),
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: 'ブラケット記法・bind・配列引数の toContainText も検出する',
      filename,
      code: inTest(`
        const fillInput = page['getByTestId']('clients.search-input')['fill'].bind(page.getByTestId('clients.search-input'));
        await fillInput('甲商事');
        await expect(page.getByTestId('clients.table.row').first()).toContainText(['甲商事_先勝']);
      `),
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: 'secondSession.page とその別名での検索→期待も検出する',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-C01][B2B:optimistic-lock] t', async ({ qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          const p2 = secondSession.page;
          await secondSession.page.getByTestId('clients.search-input').fill('株式会社競合更新商事');
          await expect(p2.getByTestId('clients.table')).toContainText('株式会社競合更新商事_再保存');
        });
      `,
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: '別ページの goto や clear は元ページの検索状態を解除しない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await page.getByTestId('clients.search-input').fill('甲商事');
          await secondSession.page.goto('/clients/');
          await secondSession.page.getByTestId('clients.search-clear-btn').click();
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
      `,
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: 'expect(page).toHaveURL(...) は検索状態を解除しない',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-input').fill('甲商事');
        await expect(page).toHaveURL('/clients/');
        await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
      `),
      errors: [{ messageId: 'noImplicitPartialSearch' }],
    },
    {
      name: '不正な接頭辞つき Assumption oracle ([p2-A1] / [P2-A1-A2] / [-A1] / [P2--A1]) は対象外にならない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-H09][p2-A1] 小文字接頭辞', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
        test('[QA-clients.list-H10][P2-A1-A2] 二重ハイフン', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
        test('[QA-clients.list-H11][-A1] 空接頭辞', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
        test('[QA-clients.list-H12][P2--A1] 連続ハイフン', async ({ page }) => {
          await page.getByTestId('clients.search-input').fill('甲商事');
          await expect(page.getByTestId('clients.table')).toContainText('甲商事_先勝');
        });
      `,
      errors: [
        { messageId: 'noImplicitPartialSearch' },
        { messageId: 'noImplicitPartialSearch' },
        { messageId: 'noImplicitPartialSearch' },
        { messageId: 'noImplicitPartialSearch' },
      ],
    },
  ],
});
