import { newRuleTester } from '../testing/rule-tester.ts';
import { requireQaResetInQaSpecRule } from './require-qa-reset-in-qa-spec.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

ruleTester.run('require-qa-reset-in-qa-spec', requireQaResetInQaSpecRule, {
  valid: [
    {
      name: '仕様案の valid: page.goto の前に qa.resetAndSeed を呼ぶ',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 一覧に表示される', async ({ page, qa }) => {
          expect((await qa.resetAndSeed(scenario))._unsafeUnwrap().scenario).toBe('default');
          await page.goto('/clients/');
          await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        });
      `,
    },
    {
      name: 'newIdempotencyKey や expectResponse の後に resetAndSeed し、その後に loginAs / apiRequest / newSession / goto を呼ぶ',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C17][B2B:idempotency] 冪等性', async ({ page, qa }) => {
          const key = qa.newIdempotencyKey();
          qa.expectResponse({ method: 'POST', route: '/api/clients', status: 201, count: { exactly: 1 } });
          await qa.resetAndSeed(scenario);
          await qa.loginAs(adminSession);
          const second = (await qa.newSession())._unsafeUnwrap();
          await qa.apiRequest('POST', path, { idempotencyKey: key });
          await page.goto('/clients/');
          await second.page.goto('/clients/');
        });
      `,
    },
    {
      name: 'qa の分割代入・別名・ブラケット記法・call・test.step 経由で resetAndSeed を先に呼ぶ形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 分割代入', async ({ page, qa }) => {
          const { resetAndSeed } = qa;
          await resetAndSeed(scenario);
          await page.goto('/clients/');
        });
        test('[QA-clients.list-H02][A1] 引数別名', async ({ page, qa: fixture }) => {
          await fixture.resetAndSeed(scenario);
          await page.goto('/clients/');
        });
        test('[QA-clients.list-H03][A1] ブラケットと call', async ({ page, qa }) => {
          await qa['resetAndSeed'].call(qa, scenario);
          await page.goto('/clients/');
        });
        test('[QA-clients.list-H04][A1] test.step 内', async ({ page, qa }) => {
          await test.step('初期化', async () => {
            await qa.resetAndSeed(scenario);
          });
          await page.goto('/clients/');
        });
      `,
    },
    {
      name: '最初の resetAndSeed の後に操作し、さらに 2 回目の resetAndSeed を行うテストは許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 再初期化', async ({ page, qa }) => {
          await qa.resetAndSeed(scenario);
          await page.goto('/clients/');
          await qa.resetAndSeed(otherScenario);
          await page.goto('/clients/');
        });
      `,
    },
    {
      name: 'qa / page 以外の無関係なオブジェクトの goto / loginAs は先行操作とみなさない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 無関係オブジェクト', async ({ page, qa }) => {
          const helper = { goto: () => {}, loginAs: () => {} };
          helper.goto();
          helper.loginAs();
          await qa.resetAndSeed(scenario);
          await page.goto('/clients/');
        });
      `,
    },
    {
      name: 'e2e/smoke.spec.ts など QA 以外の E2E spec と packages/e2e 配下は対象外',
      filename: '/repo/e2e/smoke.spec.ts',
      code: `
        import { test } from './fixtures.ts';
        test('ホーム画面', async ({ page }) => {
          await page.goto('/');
        });
      `,
    },
    {
      name: 'packages/e2e 配下は対象外',
      filename: '/repo/packages/e2e/qa/clients.list.qa.spec.ts',
      code: `
        import { test } from './fixtures.ts';
        test('[QA-clients.list-H01][A1] t', async ({ page }) => {
          await page.goto('/');
        });
      `,
    },
    {
      name: 'リセットより前にローカル補助関数を定義し、リセット後に呼ぶ形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 登録', async ({ page, qa }) => {
          const create = (data: unknown) => qa.apiRequest('POST', path, { data });
          await qa.resetAndSeed(scenario);
          await create(first);
          await page.goto('/clients/');
        });
      `,
    },
    {
      name: '既知の制限: ヘルパー関数内の page.goto が resetAndSeed より前にある形は検出しない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        const visit = async (p) => {
          await p.goto('/clients/');
        };
        test('[QA-clients.list-H01][A1] ヘルパー経由の先行操作', async ({ page, qa }) => {
          await visit(page);
          await qa.resetAndSeed(scenario);
        });
      `,
    },
  ],
  invalid: [
    {
      name: '仕様案の invalid: qa.resetAndSeed がない',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 一覧に表示される', async ({ page }) => {
          await page.goto('/clients/');
          await expect(page.getByTestId('clients.table.row')).toHaveCount(20);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: '空のテスト本体にも qa.resetAndSeed がないため違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 空テスト', async () => {});
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'test.beforeEach への切り出しは認めない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test.beforeEach(async ({ qa }) => {
          await qa.resetAndSeed(scenario);
        });
        test('[QA-clients.list-H01][A1] beforeEach 頼み', async ({ page }) => {
          await page.goto('/clients/');
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'page.goto が qa.resetAndSeed より前にある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] goto が先', async ({ page, qa }) => {
          await page.goto('/clients/');
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'qa.loginAs が qa.resetAndSeed より前にある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] loginAs が先', async ({ qa }) => {
          await qa.loginAs(adminSession);
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'qa.apiRequest が qa.resetAndSeed より前にある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] apiRequest が先', async ({ qa }) => {
          await qa.apiRequest('GET', path);
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'qa.newSession が qa.resetAndSeed より前にある場合は違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] newSession が先', async ({ qa }) => {
          await qa.newSession();
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: '分割代入・別名・ブラケット・call・bind 経由の先行呼び出しを検出する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] loginAs 分割代入', async ({ qa }) => {
          const { loginAs } = qa;
          await loginAs(adminSession);
          await qa.resetAndSeed(scenario);
        });
        test('[QA-clients.list-H02][A1] page と qa の引数別名', async ({ page: p, qa: fixture }) => {
          await p['goto']('/clients/');
          await fixture.resetAndSeed(scenario);
        });
        test('[QA-clients.list-H03][A1] call と bind', async ({ qa }) => {
          const callApi = qa.apiRequest.bind(qa);
          await callApi('GET', path);
          await qa.resetAndSeed(scenario);
        });
        test('[QA-clients.list-H04][A1] newSession call', async ({ qa }) => {
          await qa.newSession.call(qa);
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [
        { messageId: 'requireQaReset' },
        { messageId: 'requireQaReset' },
        { messageId: 'requireQaReset' },
        { messageId: 'requireQaReset' },
      ],
    },
    {
      name: 'test の別名 import や修飾子付き test.only でも欠落を検出する',
      filename,
      code: `
        import { test as t } from '../fixtures.ts';
        t('[QA-clients.list-H01][A1] 別名 import', async ({ page }) => {
          await page.goto('/clients/');
        });
        t.only('[QA-clients.list-H02][A1] only', async ({ page }) => {
          await page.goto('/clients/');
        });
      `,
      errors: [{ messageId: 'requireQaReset' }, { messageId: 'requireQaReset' }],
    },
    {
      name: '無関係なオブジェクトの resetAndSeed や未呼出の内部関数内の resetAndSeed は認めない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] 偽オブジェクト', async ({ page }) => {
          const fake = { resetAndSeed: async () => {} };
          await fake.resetAndSeed();
          await page.goto('/clients/');
        });
        test('[QA-clients.list-H02][A1] 未呼出関数', async ({ page, qa }) => {
          const unused = async () => {
            await qa.resetAndSeed(scenario);
          };
          void unused;
          await page.goto('/clients/');
        });
      `,
      errors: [{ messageId: 'requireQaReset' }, { messageId: 'requireQaReset' }],
    },
    {
      name: 'ヘルパー関数内への resetAndSeed 隠蔽はテスト本体に呼び出しがないため違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        const resetDefault = async (qa) => {
          await qa.resetAndSeed(scenario);
        };
        test('[QA-clients.list-H01][A1] ヘルパー経由', async ({ page, qa }) => {
          await resetDefault(qa);
          await page.goto('/clients/');
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
    {
      name: 'テスト本体を変数・関数宣言・import 関数で渡すと requireInlineTestBody 違反になる',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        import { importedBody } from './helpers.ts';
        const body = async ({ page }) => {
          await page.goto('/clients/');
        };
        async function declaredBody({ page }) {
          await page.goto('/clients/');
        }
        test('[QA-clients.list-H01][A1] 変数本体', body);
        test('[QA-clients.list-H02][A1] 関数宣言本体', declaredBody);
        test('[QA-clients.list-H03][A1] import 本体', importedBody);
      `,
      errors: [
        { messageId: 'requireInlineTestBody' },
        { messageId: 'requireInlineTestBody' },
        { messageId: 'requireInlineTestBody' },
      ],
    },
    {
      name: 'リセット前に expect(async () => { await page.goto(...) }).toPass() を呼ぶ形は違反になる',
      filename,
      code: `
        import { expect, test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] コールバック内の先行 goto', async ({ page, qa }) => {
          await expect(async () => {
            await page.goto('/');
          }).toPass();
          await qa.resetAndSeed(scenario);
        });
      `,
      errors: [{ messageId: 'requireQaReset' }],
    },
  ],
});
