import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireCountBeforeReadAllInE2eRule } from './require-count-before-read-all-in-e2e.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

const inTest = (body: string): string =>
  `import { expect, test } from '../fixtures.ts';\ntest('t', async ({ page }) => {\n${body}\n});\n`;

ruleTester.run('require-count-before-read-all-in-e2e', requireCountBeforeReadAllInE2eRule, {
  valid: [
    {
      name: '仕様案の valid: 直前に toHaveCount(20) を確かめてから allTextContents() を読む',
      filename,
      code: inTest(`
        await page.getByTestId('clients.table.next-page').click();
        await expect(page.getByTestId('clients.table.summary')).toContainText('2 / 2 ページ');
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(new Set(rows).size).toBe(20);
      `),
    },
    {
      name: '同じロケータ変数に toHaveCount(数値) してから allInnerTexts() / all() を読む場合は許可する',
      filename,
      code: inTest(`
        const rows = page.getByTestId('clients.table.row');
        await expect(rows).toHaveCount(10);
        const texts = await rows.allInnerTexts();
        const handles = await rows.all();
        expect(texts.length).toBe(handles.length);
      `),
    },
    {
      name: 'Promise.all のようなロケータ以外の all() は誤検知しない',
      filename,
      code: inTest(`
        const [res] = await Promise.all([
          page.waitForResponse((r) => r.status() === 200),
          page.getByTestId('clients.form-submit-btn').click(),
        ]);
        expect(res.status()).toBe(200);
      `),
    },
    {
      name: '別ページのクリック操作は元ページの toHaveCount 検証状態を消さない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
          await secondSession.page.getByTestId('clients.table.next-page').click();
          const rows = await page.getByTestId('clients.table.row').allTextContents();
          expect(rows).toHaveLength(20);
        });
      `,
    },
    {
      name: '全体に toHaveCount(20) してから filter() して読む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        const rows = await page.getByTestId('clients.table.row').filter({ hasText: 'A' }).allTextContents();
        expect(rows).toBeDefined();
      `),
    },
    {
      name: '同じ filter() に toHaveCount(1) してからそれを読む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row').filter({ hasText: 'A' })).toHaveCount(1);
        const rows = await page.getByTestId('clients.table.row').filter({ hasText: 'A' }).allTextContents();
        expect(rows).toHaveLength(1);
      `),
    },
    {
      name: '入れ子の getByTestId で toHaveCount(20) してから読む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table').getByTestId('clients.table.row')).toHaveCount(20);
        const rows = await page.getByTestId('clients.table').getByTestId('clients.table.row').allTextContents();
        expect(rows).toHaveLength(20);
      `),
    },
    {
      name: 'getByRole で範囲を絞ったロケータに toHaveCount してから同じ範囲を読む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByRole('dialog').getByTestId('clients.table.row')).toHaveCount(2);
        const rows = await page.getByRole('dialog').getByTestId('clients.table.row').allTextContents();
        expect(rows).toHaveLength(2);
      `),
    },
    {
      name: 'ページ全体に toHaveCount(20) してから getByRole の中を読む場合は許可する',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        const rows = await page.getByRole('dialog').getByTestId('clients.table.row').allTextContents();
        expect(rows).toBeDefined();
      `),
    },
    {
      name: 'toHaveCount(20) と読み取りの間に配列の fill() があっても確認済み状態を消さない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        const expected = Array(20).fill('x');
        const created = new Array(20).fill('y');
        const literal = [1, 2].fill(0);
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect([expected.length, created.length, literal.length, rows.length]).toBeDefined();
      `),
    },
    {
      name: 'filter() に toHaveCount(1) してから同じ filter().first() を読む場合は許可する',
      filename,
      code: inTest(`
        const rows = page.getByTestId('clients.table.row');
        await expect(rows.filter({ hasText: 'A' })).toHaveCount(1);
        const texts = await rows.filter({ hasText: 'A' }).first().allTextContents();
        expect(texts).toHaveLength(1);
      `),
    },
    {
      name: 'e2e の spec 以外のファイルは対象外',
      filename: '/repo/e2e/fixtures.ts',
      code: inTest(`
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(rows).toHaveLength(1);
      `),
    },
    {
      name: 'packages/e2e 配下のテストファイルは対象外',
      filename: '/repo/packages/e2e/src/keel-test.test.ts',
      code: inTest(`
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(rows).toHaveLength(1);
      `),
    },
    {
      name: '既知の制限: ヘルパー関数内の読み取りや textContent() / count() は検出しない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        const readRows = (p: typeof page) => p.getByTestId('clients.table.row').allTextContents();
        test('t', async ({ page }) => {
          const rows = await readRows(page);
          const count = await page.getByTestId('clients.table.row').count();
          const first = await page.getByTestId('clients.table.row').first().textContent();
          expect([rows.length, count, first]).toBeDefined();
        });
      `,
    },
  ],
  invalid: [
    {
      name: '仕様案の invalid: click 後に toHaveCount なしで allTextContents() を読む',
      filename,
      code: inTest(`
        await page.getByTestId('clients.table.next-page').click();
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(new Set(rows).size).toBe(rows.length);
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount を一度も呼ばずに allInnerTexts() / all() を読む',
      filename,
      code: inTest(`
        const texts = await page.getByTestId('clients.table.row').allInnerTexts();
        const handles = await page.getByTestId('clients.table.row').all();
        expect(texts.length).toBe(handles.length);
      `),
      errors: [
        { messageId: 'requireCountBeforeReadAll' },
        { messageId: 'requireCountBeforeReadAll' },
      ],
    },
    {
      name: 'ロケータを const 変数に入れたすり抜けを検出する',
      filename,
      code: inTest(`
        const rows = page.getByTestId('clients.table.row');
        await page.getByTestId('clients.table.next-page').click();
        const texts = await rows.allTextContents();
        expect(texts).toHaveLength(1);
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount の後に click / goto / reload / fill / goBack を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.getByTestId('clients.table.next-page').click();
        const afterClick = await page.getByTestId('clients.table.row').allTextContents();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
        await page.reload();
        const afterReload = await page.getByTestId('clients.table.row').allInnerTexts();
        await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
        await page.goBack();
        const afterBack = await page.getByTestId('clients.table.row').all();
        expect([afterClick, afterReload, afterBack]).toBeDefined();
      `),
      errors: [
        { messageId: 'requireCountBeforeReadAll' },
        { messageId: 'requireCountBeforeReadAll' },
        { messageId: 'requireCountBeforeReadAll' },
      ],
    },
    {
      name: '別ロケータの toHaveCount や否定検証 (.not.toHaveCount) では読み取りを許可しない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('invoices.table.row')).toHaveCount(5);
        await expect(page.getByTestId('clients.table.row')).not.toHaveCount(0);
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(rows).toBeDefined();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount の引数が数値リテラルでない場合は読み取りを許可しない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(dynamicCount);
        const rows = await page.getByTestId('clients.table.row').allTextContents();
        expect(rows).toBeDefined();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'ブラケット記法・bind・call を経由した allTextContents() も検出する',
      filename,
      code: inTest(`
        const rows = page['getByTestId']('clients.table.row');
        const readAll = rows['allTextContents'].bind(rows);
        await readAll();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: '別ページの toHaveCount は別ページの読み取りを許可しない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('t', async ({ page, qa }) => {
          const secondSession = (await qa.newSession())._unsafeUnwrap();
          await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
          await secondSession.page.getByTestId('clients.table.row').allTextContents();
        });
      `,
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'first() に toHaveCount(1) しても一覧全体の読み取りは許可しない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row').first()).toHaveCount(1);
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'filter() に toHaveCount(1) しても一覧全体の読み取りは許可しない',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row').filter({ hasText: 'A' })).toHaveCount(1);
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: '入れ子の getByTestId を経由した click 後は再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.getByTestId('dialog').getByTestId('next').click();
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'getByRole を挟んだ getByTestId の click 後も再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.getByRole('dialog').getByTestId('next').click();
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'getByRole(dialog) の中の toHaveCount だけではページ全体の一覧読み取りを許可しない',
      filename,
      code: inTest(`
        await expect(page.getByRole('dialog').getByTestId('clients.table.row')).toHaveCount(2);
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: '別領域の getByRole(region) の toHaveCount では他の領域の読み取りを許可しない',
      filename,
      code: inTest(`
        await expect(page.getByRole('region', { name: 'A' }).getByTestId('clients.table.row')).toHaveCount(2);
        await page.getByRole('region', { name: 'B' }).getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'locator(tbody) の中の toHaveCount だけではページ全体の一覧読み取りを許可しない',
      filename,
      code: inTest(`
        await expect(page.locator('tbody').getByTestId('clients.table.row')).toHaveCount(2);
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: '共通の親ロケータから分岐した 2 領域のうち片方だけ toHaveCount した場合は読み取りを許可しない',
      filename,
      code: inTest(`
        const main = page.locator('main');
        const target = (
          Math.random() > 0.5
            ? main.getByRole('region', { name: 'A' })
            : main.getByRole('region', { name: 'B' })
        ).getByTestId('clients.table.row');
        await expect(main.getByRole('region', { name: 'A' }).getByTestId('clients.table.row')).toHaveCount(2);
        await target.allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後に page.keyboard.press を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.keyboard.press('Enter');
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後に page.mouse.click を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.mouse.click(1, 2);
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後にページオブジェクト経由の click を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        const pom = makePom(page);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await pom.next.click();
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後に contentFrame() を挟んだ click があると再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.locator('iframe').contentFrame().getByRole('button').click();
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後にコールバック仮引数経由の fill を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        [page.getByTestId('clients.search-input')].forEach((c) => {
          void c.fill('x');
        });
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    {
      name: 'toHaveCount(20) の後にページオブジェクト経由の goto を挟むと再検証が必要になる',
      filename,
      code: inTest(`
        const pom = makePom(page);
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await pom.goto('/clients');
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' }],
    },
    ...(
      [
        ['pressSequentially', "pressSequentially('甲商事')"],
        ['setChecked', 'setChecked(true)'],
        ['setInputFiles', "setInputFiles('a.csv')"],
        ['tap', 'tap()'],
        ['dragTo', "dragTo(page.getByTestId('clients.drop'))"],
        ['dispatchEvent', "dispatchEvent('change')"],
      ] as const
    ).map(([method, call]) => ({
      name: `toHaveCount(20) の後に ${method} を挟むと再検証が必要になる`,
      filename,
      code: inTest(`
        await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        await page.getByTestId('clients.search-input').${call};
        await page.getByTestId('clients.table.row').allTextContents();
      `),
      errors: [{ messageId: 'requireCountBeforeReadAll' as const }],
    })),
  ],
});

describe('require-count-before-read-all-in-e2e の自己再代入性能', () => {
  it('let 変数への filter() 自己再代入を 12 回重ねても階乗爆発せず 200ms 未満で違反を 1 件検出する', () => {
    const reassignments = Array.from(
      { length: 12 },
      (_, index) => `l = l.filter({ hasText: 'x${index}' });`,
    ).join('\n');
    const code = inTest(`
      let l = page.getByTestId('clients.table.row');
      ${reassignments}
      await l.allTextContents();
    `);
    const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
    const startedAt = performance.now();
    const messages = linter.verify(
      code,
      [
        {
          files: ['**/*.ts'],
          languageOptions: {
            parser: tsParser,
            ecmaVersion: 2023,
            sourceType: 'module',
          },
          plugins: {
            keel: {
              rules: {
                'require-count-before-read-all-in-e2e': requireCountBeforeReadAllInE2eRule,
              },
            },
          },
          rules: {
            'keel/require-count-before-read-all-in-e2e': 'error',
          },
        },
      ],
      { filename },
    );
    const elapsedMs = performance.now() - startedAt;

    expect(messages).toHaveLength(1);
    expect(messages[0]?.messageId).toBe('requireCountBeforeReadAll');
    expect(elapsedMs).toBeLessThan(200);
  });
});
