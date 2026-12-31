import { newRuleTester } from '../testing/rule-tester.ts';
import { noInconsistentIdempotencyKeyInE2eRule } from './no-inconsistent-idempotency-key-in-e2e.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

ruleTester.run('no-inconsistent-idempotency-key-in-e2e', noInconsistentIdempotencyKeyInE2eRule, {
  valid: [
    {
      name: '仕様案の valid: 同じキーを同じメソッドの 2 回の apiRequest に渡す',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await qa.apiRequest('DELETE', deletePathV1, { idempotencyKey: key });
          await qa.apiRequest('DELETE', deletePathV2, { idempotencyKey: key });
        });
      `,
    },
    {
      name: 'Promise.all や別セッションで同じキー・同じメソッド（大文字小文字差含む）を使う形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C17][B2B:idempotency] t', async ({ qa }) => {
          const sharedKey = qa.newIdempotencyKey();
          await Promise.all([
            qa.apiRequest('POST', collectionPath, { idempotencyKey: sharedKey, data }),
            child.apiRequest('post', collectionPath, { idempotencyKey: sharedKey, data }),
          ]);
        });
      `,
    },
    {
      name: '省略形プロパティとオプション変数経由で 2 回同じメソッドに渡す形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const idempotencyKey = qa.newIdempotencyKey();
          const opts = { idempotencyKey, data };
          await qa.apiRequest('PATCH', targetPath, opts);
          await qa.apiRequest('PATCH', targetPath, { ...opts });
        });
      `,
    },
    {
      name: 'rules-e2e 項目 9 との重複報告を避けるため、idempotencyKey への newIdempotencyKey() 直書きは報告しない',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          await qa.apiRequest('POST', path, { idempotencyKey: qa.newIdempotencyKey(), data });
        });
      `,
    },
    {
      name: 'idempotencyKey を省略・null 指定する apiRequest は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-H01][A1] t', async ({ qa }) => {
          await qa.apiRequest('POST', path, { data });
          await qa.apiRequest('PATCH', path, { idempotencyKey: null, data });
        });
      `,
    },
    {
      name: 'ローカル関数経由で同じキーを再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          const send = () => qa.apiRequest('POST', path, { idempotencyKey: key, data });
          await Promise.all([send(), send()]);
        });
      `,
    },
    {
      name: 'Array.from のコールバック内で同じキーを並列再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await Promise.all(
            Array.from({ length: 5 }, () => qa.apiRequest('POST', path, { idempotencyKey: key, data })),
          );
        });
      `,
    },
    {
      name: 'ループ内で同じキーを再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          for (const data of [first, second]) {
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
          }
        });
      `,
    },
    {
      name: 'ヘルパー関数へキーを渡して再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await createClient(qa, key);
          await createClient(qa, key);
        });
      `,
    },
    {
      name: '配列に入れたリクエストを map で apiRequest へ渡して再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          const requests = [
            { idempotencyKey: key, data: first },
            { idempotencyKey: key, data: second },
          ];
          await Promise.all(requests.map((request) => qa.apiRequest('POST', path, request)));
        });
      `,
    },
    {
      name: 'オプション生成関数を経由して 2 回送信する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          const newOptions = (data) => ({ idempotencyKey: key, data });
          await qa.apiRequest('POST', path, newOptions(first));
          await qa.apiRequest('POST', path, newOptions(first));
        });
      `,
    },
    {
      name: 'ヘルパーから return で返したキーを受け取って 2 回目を送信する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        const createFirst = async (qa) => {
          const key = qa.newIdempotencyKey();
          const response = await qa.apiRequest('POST', path, { idempotencyKey: key, data });
          return { key, response };
        };
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const { key } = await createFirst(qa);
          await qa.apiRequest('POST', path, { idempotencyKey: key, data });
        });
      `,
    },
    {
      name: 'オブジェクトプロパティ経由でヘルパーへキーを渡して再送する形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          const context = { key };
          await createClient(qa, context.key);
          await createClient(qa, context.key);
        });
      `,
    },
    {
      name: 'オプション変数内で作ったキーを同じメソッドの 2 回の apiRequest に渡す形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const options = { idempotencyKey: qa.newIdempotencyKey(), data };
          await qa.apiRequest('POST', path, options);
          await qa.apiRequest('POST', path, options);
        });
      `,
    },
    {
      name: 'テーブル駆動ループで操作ごとに別キーと別メソッドを組にして 2 回ずつ送る形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] table-driven', async ({ qa }) => {
          for (const { method, key } of [
            { method: 'POST', key: qa.newIdempotencyKey() },
            { method: 'PATCH', key: qa.newIdempotencyKey() },
          ]) {
            await qa.apiRequest(method, path, { idempotencyKey: key });
            await qa.apiRequest(method, path, { idempotencyKey: key });
          }
        });
      `,
    },
    {
      name: '配列分割代入で複数キーを別々に束縛して各メソッドで 2 回ずつ送る形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] array-destructure', async ({ qa }) => {
          const [postKey, patchKey] = [qa.newIdempotencyKey(), qa.newIdempotencyKey()];
          await qa.apiRequest('POST', path, { idempotencyKey: postKey });
          await qa.apiRequest('POST', path, { idempotencyKey: postKey });
          await qa.apiRequest('PATCH', path, { idempotencyKey: patchKey });
          await qa.apiRequest('PATCH', path, { idempotencyKey: patchKey });
        });
      `,
    },
    {
      name: 'メソッドのループ内で毎回新しいキーを作って 2 回送る形は許可する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] per-method-loop', async ({ qa }) => {
          for (const method of ['PATCH', 'DELETE']) {
            const key = qa.newIdempotencyKey();
            await qa.apiRequest(method, path, { idempotencyKey: key });
            await qa.apiRequest(method, path, { idempotencyKey: key });
          }
        });
      `,
    },
    {
      name: 'e2e の spec 以外のファイルは対象外',
      filename: '/repo/e2e/fixtures.ts',
      code: `
        export const run = async (qa) => {
          const key = qa.newIdempotencyKey();
          await qa.apiRequest('POST', '/a', { idempotencyKey: key });
          await qa.apiRequest('PATCH', '/b', { idempotencyKey: key });
        };
      `,
    },
    {
      name: 'packages/e2e 配下は対象外',
      filename: '/repo/packages/e2e/src/keel-test.spec.ts',
      code: `
        test('t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await qa.apiRequest('POST', '/a', { idempotencyKey: key });
        });
      `,
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: '/repo/e2e/qa/clients.list.qa.spec.tsx',
      code: "import React from 'react'; import { test } from '../fixtures.ts'; test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => { const key = qa.newIdempotencyKey(); const send = () => React.useRef(qa).current.apiRequest('POST', path, { idempotencyKey: key, data }); await Promise.all([send(), send()]); }); export const View = () => <i />;",
    },
  ],
  invalid: [
    {
      name: '仕様案の invalid (b): 同じキーを POST と PATCH に使い回す',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
          await qa.apiRequest('PATCH', targetPath, { idempotencyKey: key, data });
        });
      `,
      errors: [{ messageId: 'mixedMethodKey' }],
    },
    {
      name: '仕様案の invalid (a): 2 つの別々のキーをそれぞれ 1 回だけ使う',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const firstKey = qa.newIdempotencyKey();
          const secondKey = qa.newIdempotencyKey();
          await qa.apiRequest('POST', path, { idempotencyKey: firstKey, data });
          await qa.apiRequest('POST', path, { idempotencyKey: secondKey, data });
        });
      `,
      errors: [{ messageId: 'unusedOrSingleUseKey' }, { messageId: 'unusedOrSingleUseKey' }],
    },
    {
      name: '作ったキーを 1 回も apiRequest に渡さない場合は (a) で違反',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const unusedKey = qa.newIdempotencyKey();
          void unusedKey;
        });
      `,
      errors: [{ messageId: 'unusedOrSingleUseKey' }],
    },
    {
      name: 'keel-poc 65ece96 C14 再現: POST のキーを PATCH と DELETE に使い回すと各異メソッド呼び出しを報告する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C14][B2B:idempotency] t', async ({ qa }) => {
          const postKey = qa.newIdempotencyKey();
          await qa.apiRequest('POST', collectionPath, { idempotencyKey: postKey, data });
          await qa.apiRequest('PATCH', targetPath, { idempotencyKey: postKey, data });
          await qa.apiRequest('DELETE', targetDeletePath, { idempotencyKey: postKey });
        });
      `,
      errors: [{ messageId: 'mixedMethodKey' }, { messageId: 'mixedMethodKey' }],
    },
    {
      name: '分割代入・ブラケット記法・別名変数・メソッド定数経由のすり抜けを検出する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const { newIdempotencyKey, apiRequest } = qa;
          const key1 = newIdempotencyKey();
          await apiRequest('POST', path, { idempotencyKey: key1 });

          const key2 = qa['newIdempotencyKey']();
          const alias2 = key2;
          const postMethod = 'POST';
          const patchMethod = 'PATCH';
          await qa['apiRequest'](postMethod, path, { 'idempotencyKey': key2 });
          await qa.apiRequest(patchMethod, path, { ['idempotencyKey']: alias2 });
        });
      `,
      errors: [{ messageId: 'unusedOrSingleUseKey' }, { messageId: 'mixedMethodKey' }],
    },
    {
      name: 'オプション変数・スプレッド・call・bind 経由の異メソッド使い回しを検出する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          const opts = { idempotencyKey: key };
          const sendPost = qa.apiRequest.bind(qa, 'POST');
          await sendPost(path, opts);
          await qa.apiRequest.call(qa, 'PUT', path, { ...opts });
        });
      `,
      errors: [{ messageId: 'mixedMethodKey' }],
    },
    {
      name: 'e2e/smoke.spec.ts など通常の E2E spec も対象とする',
      filename: '/repo/e2e/smoke.spec.ts',
      code: `
        import { test } from './fixtures.ts';
        test('smoke', async ({ qa }) => {
          const key = qa.newIdempotencyKey();
          await qa.apiRequest('POST', '/api/clients', { idempotencyKey: key });
        });
      `,
      errors: [{ messageId: 'unusedOrSingleUseKey' }],
    },
    {
      name: 'オプション変数の中で作ったキーを POST と PATCH に使い回すと mixedMethodKey を報告する',
      filename,
      code: `
        import { test } from '../fixtures.ts';
        test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
          const options = { idempotencyKey: qa.newIdempotencyKey(), data };
          await qa.apiRequest('POST', collectionPath, options);
          await qa.apiRequest('PATCH', targetPath, options);
        });
      `,
      errors: [{ messageId: 'mixedMethodKey' }],
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/e2e/qa/clients.list.qa.spec.tsx',
      code: "import React from 'react'; import { test } from '../fixtures.ts'; test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => { const options = { idempotencyKey: qa.newIdempotencyKey(), data }; await React.useRef(qa).current.apiRequest('POST', collectionPath, options); await qa.apiRequest('PATCH', targetPath, options); }); export const View = () => <i />;",
      errors: [{ messageId: 'mixedMethodKey' }],
    },
  ],
});
