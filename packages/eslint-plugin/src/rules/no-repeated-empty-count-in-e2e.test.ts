import { newRuleTester } from '../testing/rule-tester.ts';
import { noRepeatedEmptyCountInE2eRule } from './no-repeated-empty-count-in-e2e.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

const inTest = (body: string): string =>
  `import { expect, test } from '../fixtures.ts';\ntest('t', async ({ page }) => {\n${body}\n});\n`;

ruleTester.run('no-repeated-empty-count-in-e2e', noRepeatedEmptyCountInE2eRule, {
  valid: [
    {
      name: '仕様案の valid: 間に toHaveCount(20) を挟んでから再度 toHaveCount(0) する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.getByTestId('clients.search-clear-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.getByTestId('clients.search-input').fill('B');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に同じ一覧の toContainText を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table')).toContainText('株式会社甲');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に同じ一覧の summary の toHaveText を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.summary')).toHaveText('全 20 件');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に同じページの goto を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.goto('/clients/');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に同じページの reload を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.reload();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に同じページの goBack / goForward を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.goBack();
        await page.goForward();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に「全 100 件」の toContainText を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.summary')).toContainText('全 100 件');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に not.toHaveCount(0) を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.getByTestId('clients.search-clear-btn').click();
        await expect(page.getByTestId('clients.table.row')).not.toHaveCount(0);
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '間に行ロケータへの toBeVisible() を挟む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.getByTestId('clients.search-clear-btn').click();
        await expect(page.getByTestId('clients.table.row').first()).toBeVisible();
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '.row と一覧本体への 1 回ずつの toHaveCount(0) は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table')).toHaveCount(0);
      `),
    },
    {
      name: '.row と .summary への 1 回ずつの toHaveCount(0) は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.summary')).toHaveCount(0);
      `),
    },
    {
      name: '別ページの同じ testId への toHaveCount(0) は許可する',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
          await expect(secondSession.page.getByTestId('clients.table.row')).toHaveCount(0);
        });
      `,
    },
    {
      name: '別の一覧の testId への toHaveCount(0) は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('invoices.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '別の test ブロックの toHaveCount(0) は独立して扱う',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t1', async ({ page }) => {
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        });
        test('t2', async ({ page }) => {
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        });
      `,
    },
    {
      name: 'filter で絞り込んだ別々の行の不在検証を連続で行う場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row').filter({ hasText: 'A' })).toHaveCount(0);
        await expect(page.getByTestId('clients.table.row').filter({ hasText: 'B' })).toHaveCount(0);
      `),
    },
    {
      name: 'e2e の spec 以外のファイルは対象外',
      filename: '/repo/e2e/fixtures.ts',
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: 'packages/e2e 配下のテストファイルは対象外',
      filename: '/repo/packages/e2e/src/keel-test.test.ts',
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
    },
    {
      name: '既知の制限: ヘルパー関数内の toHaveCount(0) 呼び出しは追わない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        const assertEmpty = async (p: typeof page) => {
          await expect(p.getByTestId('clients.table.row')).toHaveCount(0);
        };
        test('t', async ({ page }) => {
          await assertEmpty(page);
          await assertEmpty(page);
        });
      `,
    },
  ],
  invalid: [
    {
      name: '仕様案の invalid: 間に肯定検証も goto/reload もなく toHaveCount(0) が連続する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.getByTestId('clients.search-input').fill('B');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: 'ロケータを const 変数に入れたすり抜けを検出する',
      filename,
      code: inTest(`
        const rows = page.getByTestId('clients.table.row');
        await expect(rows).toHaveCount(0);
        await page.getByTestId('clients.search-btn').click();
        await expect(rows).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: 'ページ別名と testId 定数とブラケット記法を組み合わせたすり抜けを検出する',
      filename,
      code: inTest(`
        const p = page;
        const rowId = 'clients.table.row';
        await expect(p['getByTestId'](rowId))['toHaveCount'](0);
        const zero = 0;
        await expect(page.getByTestId('clients.table.row')).toHaveCount(zero);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: 'bind と call を経由した getByTestId / toHaveCount のすり抜けを検出する',
      filename,
      code: inTest(`
        const getRows = page.getByTestId.bind(page, 'clients.table.row');
        await expect(getRows()).toHaveCount(0);
        const assertion = expect(page.getByTestId.call(page, 'clients.table.row'));
        await assertion.toHaveCount.call(assertion, 0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '別ページの reload は元ページの 0 件状態を解除しない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
          await secondSession.page.reload();
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        });
      `,
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '否定検証 (.not.toContainText) や無関係要素の検証は 0 件状態を解除しない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.form-modal')).toBeHidden();
        await expect(page.getByTestId('clients.table')).not.toContainText('甲');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: 'secondSession.page とその別名での連続 toHaveCount(0) を検出する',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          const p2 = secondSession.page;
          await expect(secondSession.page.getByTestId('clients.table.row')).toHaveCount(0);
          await expect(p2.getByTestId('clients.table.row')).toHaveCount(0);
        });
      `,
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: 'test.step の中と外をまたいだ連続 toHaveCount(0) も検出する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await test.step('step2', async () => {
          await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        });
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '3 回連続の toHaveCount(0) は 2 回目・3 回目をともに報告する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }, { messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '間に「全 0 件」の toContainText を挟んでも 0 件状態は解除されず検出する',
      filename,
      code: inTest(`
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.summary')).toContainText('全 0 件');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await page.getByTestId('clients.search-input').fill('B');
        await page.getByTestId('clients.search-btn').click();
        await expect(page.getByTestId('clients.table.summary')).toContainText('全 0 件');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '間に「全 0 件（1 / 1 ページ）」の toHaveText を挟んでも 0 件状態は解除されず検出する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table.summary')).toHaveText('全 0 件（1 / 1 ページ）');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
    {
      name: '間に「取引先がありません」の toContainText を挟んでも 0 件状態は解除されず検出する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
        await expect(page.getByTestId('clients.table')).toContainText('取引先がありません');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(0);
      `),
      errors: [{ messageId: 'noRepeatedEmptyCount' }],
    },
  ],
});
