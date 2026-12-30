import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireStateCheckAfterIdempotentWriteInE2eRule } from './require-state-check-after-idempotent-write-in-e2e.ts';

const ruleTester = newRuleTester();

const filename = '/repo/e2e/qa/clients.list.qa.spec.ts';

ruleTester.run(
  'require-state-check-after-idempotent-write-in-e2e',
  requireStateCheckAfterIdempotentWriteInE2eRule,
  {
    valid: [
      {
        name: '仕様案の valid: 最後の更新系 apiRequest の後に GET apiRequest がある',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
            const key = qa.newIdempotencyKey();
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            const listRes = (await qa.apiRequest('GET', path))._unsafeUnwrap();
            expect((await listRes.json()).pagination.total).toBe(1);
          });
        `,
      },
      {
        name: 'PUT / PATCH / DELETE の後に GET（別セッション・小文字・分割代入・test.step 含む）がある場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C10][B2B:idempotency] PATCH', async ({ qa }) => {
            await qa.apiRequest('PATCH', targetPath, { data });
            await child.apiRequest('get', targetPath);
          });
          test('[QA-clients.list-C11][B2B:idempotency] DELETE', async ({ qa }) => {
            const { apiRequest } = qa;
            await apiRequest('DELETE', targetPath);
            await test.step('状態確認', async () => {
              const method = 'GET';
              await apiRequest(method, collectionPath);
            });
          });
        `,
      },
      {
        name: 'タイトルに [B2B:idempotency] を含まないテストは対象外',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C01][B2B:optimistic-lock] t', async ({ qa }) => {
            await qa.apiRequest('POST', path, { data });
          });
        `,
      },
      {
        name: '[B2B:idempotency] でも更新系 apiRequest が 1 つもないテストは対象外',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] GET のみ', async ({ qa }) => {
            await qa.apiRequest('GET', path);
          });
        `,
      },
      {
        name: 'QA 雛形 C02 相当: 更新系 apiRequest の後に page.goto と toHaveCount で画面から確認する形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C02][B2B:idempotency] 画面で重複がないことを確認', async ({ page, qa }) => {
            const key = qa.newIdempotencyKey();
            await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
            await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
            await page.goto('/clients/');
            await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
          });
        `,
      },
      {
        name: 'テスト内先頭で宣言した GET ヘルパーを最後の更新の後に呼ぶ形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] テスト内ヘルパー', async ({ qa }) => {
            const readTotal = async () => (await qa.apiRequest('GET', path))._unsafeUnwrap();
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            expect(await readTotal()).toBeDefined();
          });
        `,
      },
      {
        name: 'モジュールスコープで宣言した GET ヘルパーを最後の更新の後に呼ぶ形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          const readTotal = async (qa) => (await qa.apiRequest('GET', path))._unsafeUnwrap();
          test('[QA-clients.list-C09][B2B:idempotency] モジュールヘルパー', async ({ qa }) => {
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            expect(await readTotal(qa)).toBeDefined();
          });
        `,
      },
      {
        name: '先行宣言した GET ヘルパーを入れ子の検証ヘルパー内で POST の後に呼ぶ形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          const readTotal = async (qa) => (await qa.apiRequest('GET', path))._unsafeUnwrap();
          const createClient = async (qa) => (await qa.apiRequest('POST', path, { data }))._unsafeUnwrap();
          const verifyRetry = async (qa) => {
            await createClient(qa);
            await createClient(qa);
            expect(await readTotal(qa)).toBe(1);
          };
          test('[QA-clients.list-C09][B2B:idempotency] 入れ子ヘルパー', async ({ qa }) => {
            await verifyRetry(qa);
          });
        `,
      },
      {
        name: '最後の POST の後に expect.poll(readTotal) で GET ヘルパーを引数渡しする形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] expect.poll ヘルパー渡し', async ({ qa }) => {
            const readTotal = async () => (await qa.apiRequest('GET', path))._unsafeUnwrap();
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await expect.poll(readTotal).toBe(1);
          });
        `,
      },
      {
        name: '最後の POST の後に test.step に GET ヘルパーを引数渡しする形は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] test.step ヘルパー渡し', async ({ qa }) => {
            const readTotal = async () => (await qa.apiRequest('GET', path))._unsafeUnwrap();
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            await test.step('状態確認', readTotal);
          });
        `,
      },
      {
        name: '更新系ヘルパーをローカル検証ヘルパーへ引数渡しし中で最後に GET する形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] sendTwiceAndCheck(send)', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            const read = async () => (await qa.apiRequest('GET', path))._unsafeUnwrap();
            const sendTwiceAndCheck = async (fn) => {
              await fn();
              await fn();
              expect(await read()).toBe(1);
            };
            await sendTwiceAndCheck(send);
          });
        `,
      },
      {
        name: 'ローカル検証ヘルパー内で POST 2 回の後に引数渡しの GET ヘルパーを呼ぶ形は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] verify(read)', async ({ qa }) => {
            const read = async () => (await qa.apiRequest('GET', path))._unsafeUnwrap();
            const verify = async (fn) => {
              await qa.apiRequest('POST', path, { data });
              await qa.apiRequest('POST', path, { data });
              await fn();
            };
            await verify(read);
          });
        `,
      },
      {
        name: 'ローカル検証ヘルパーへインラインの GET 関数を引数渡しする形は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] verify(inline get)', async ({ qa }) => {
            const verify = async (fn) => {
              await qa.apiRequest('POST', path, { data });
              await fn();
            };
            await verify(() => qa.apiRequest('GET', path));
          });
        `,
      },
      {
        name: 'GET ヘルパーを別名変数に入れて最後の POST 後に呼ぶ形は許可する',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          const readTotal = async (qa) => (await qa.apiRequest('GET', path))._unsafeUnwrap();
          test('[QA-clients.list-C09][B2B:idempotency] helper alias', async ({ qa }) => {
            const r = readTotal;
            await qa.apiRequest('POST', path, { data });
            expect(await r(qa)).toBeDefined();
          });
        `,
      },
      {
        name: '外側の仮引数 fn を内側のローカル関数 attempt から呼ぶ形でインライン GET を渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] withRetry(inline get)', async ({ qa }) => {
            const withRetry = async (fn) => {
              const attempt = async () => {
                await fn();
              };
              await attempt();
            };
            await qa.apiRequest('POST', path, { data });
            await withRetry(() => qa.apiRequest('GET', path));
          });
        `,
      },
      {
        name: '外側の仮引数 fn を内側のローカル関数 attempt から呼ぶ形で GET ヘルパーを渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] withRetry(read)', async ({ qa }) => {
            const read = async () => qa.apiRequest('GET', path);
            const withRetry = async (fn) => {
              const attempt = async () => {
                await fn();
              };
              await attempt();
            };
            await qa.apiRequest('POST', path, { data });
            await withRetry(read);
          });
        `,
      },
      {
        name: '分割代入仮引数のヘルパーへオブジェクトで GET ヘルパーを渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] verify({ read }) destructured', async ({ qa }) => {
            const read = async () => qa.apiRequest('GET', path);
            const verify = async ({ read: check }) => {
              await check();
            };
            await qa.apiRequest('POST', path, { data });
            await verify({ read });
          });
        `,
      },
      {
        name: '位置仮引数 opts を受け取るヘルパーへオブジェクトで GET ヘルパーを渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] verify({ read }) opts', async ({ qa }) => {
            const read = async () => qa.apiRequest('GET', path);
            const verify = async (opts) => {
              await opts.read();
            };
            await qa.apiRequest('POST', path, { data });
            await verify({ read });
          });
        `,
      },
      {
        name: 'function 宣言のヘルパーへ POST 後にインライン GET を渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] function withRetry(inline get)', async ({ qa }) => {
            async function withRetry(fn) {
              await fn();
            }
            await qa.apiRequest('POST', path, { data });
            await withRetry(() => qa.apiRequest('GET', path));
          });
        `,
      },
      {
        name: 'function 宣言のヘルパーへ POST 後に GET ヘルパー参照を渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] function withRetry(read)', async ({ qa }) => {
            const read = async () => qa.apiRequest('GET', path);
            async function withRetry(fn) {
              await fn();
            }
            await qa.apiRequest('POST', path, { data });
            await withRetry(read);
          });
        `,
      },
      {
        name: '分割代入仮引数の後ろにあるコールバックへ POST 後にインライン GET を渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] destructured withRetry(inline get)', async ({ qa }) => {
            const withRetry = async ({ times }, fn) => {
              void times;
              await fn();
            };
            await qa.apiRequest('POST', path, { data });
            await withRetry({ times: 2 }, () => qa.apiRequest('GET', path));
          });
        `,
      },
      {
        name: '分割代入仮引数の後ろにあるコールバックへ POST 後に GET ヘルパー参照を渡す場合は許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] destructured withRetry(read)', async ({ qa }) => {
            const read = async () => qa.apiRequest('GET', path);
            const withRetry = async ({ times }, fn) => {
              void times;
              await fn();
            };
            await qa.apiRequest('POST', path, { data });
            await withRetry({ times: 2 }, read);
          });
        `,
      },
      {
        name: '既知の制限: GET の応答を検証していなくても GET 呼び出し自体があれば許可する',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] 応答未検証', async ({ qa }) => {
            await qa.apiRequest('POST', path, { data });
            await qa.apiRequest('GET', path);
          });
        `,
      },
      {
        name: 'e2e の spec 以外のファイルと packages/e2e 配下は対象外',
        filename: '/repo/e2e/fixtures.ts',
        code: `
          test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
            await qa.apiRequest('POST', path, { data });
          });
        `,
      },
      {
        name: 'packages/e2e 配下は対象外',
        filename: '/repo/packages/e2e/src/keel-test.spec.ts',
        code: `
          test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
            await qa.apiRequest('POST', path, { data });
          });
        `,
      },
    ],
    invalid: [
      {
        name: '仕様案の invalid: POST 再送の後に GET がない',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] t', async ({ qa }) => {
            const key = qa.newIdempotencyKey();
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            const retryRes = (await qa.apiRequest('POST', path, { idempotencyKey: key, data }))._unsafeUnwrap();
            expect(retryRes.status()).toBe(201);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'PUT / PATCH / DELETE の各更新系メソッドも後続 GET がなければ違反',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C10][B2B:idempotency] PUT', async ({ qa }) => {
            await qa.apiRequest('PUT', path, { data });
          });
          test('[QA-clients.list-C11][B2B:idempotency] PATCH', async ({ qa }) => {
            await qa.apiRequest('PATCH', path, { data });
          });
          test('[QA-clients.list-C12][B2B:idempotency] DELETE', async ({ qa }) => {
            await qa.apiRequest('DELETE', path);
          });
        `,
        errors: [
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
        ],
      },
      {
        name: '更新系より前にしか GET がない場合と、GET の後に再度更新系がある場合を違反にする',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C13][B2B:idempotency] GET が先', async ({ qa }) => {
            await qa.apiRequest('GET', path);
            await qa.apiRequest('POST', path, { data });
          });
          test('[QA-clients.list-C14][B2B:idempotency] 最後の更新後に GET なし', async ({ qa }) => {
            await qa.apiRequest('POST', path, { data });
            await qa.apiRequest('GET', path);
            await qa.apiRequest('PATCH', targetPath, { data });
          });
        `,
        errors: [
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
        ],
      },
      {
        name: '別名 import・test.only・タイトル変数・分割代入・ブラケット・call・bind のすり抜けを検出する',
        filename,
        code: `
          import { test as t } from '../fixtures.ts';
          const title = '[QA-clients.list-C15][B2B:idempotency] 変数タイトル';
          t(title, async ({ qa }) => {
            const { apiRequest } = qa;
            await apiRequest('post', path, { data });
          });
          t['only']('[QA-clients.list-C16][B2B:idempotency] bind 経由', async ({ qa }) => {
            const method = 'DELETE';
            const send = qa['apiRequest'].bind(qa, method);
            await send(path);
          });
        `,
        errors: [
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
          { messageId: 'requireStateCheckAfterIdempotentWrite' },
        ],
      },
      {
        name: 'e2e/smoke.spec.ts など通常の E2E spec も対象とする',
        filename: '/repo/e2e/smoke.spec.ts',
        code: `
          import { test } from './fixtures.ts';
          test('[B2B:idempotency] smoke', async ({ qa }) => {
            await qa.apiRequest('POST', '/api/clients', { data });
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'page.goto / page.reload なしで toHaveCount を呼ぶだけでは状態確認とみなさない',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C02][B2B:idempotency] 再読み込みなし', async ({ page, qa }) => {
            await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
            await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'page.goto と toHaveCount の後にもう一度 POST する場合は違反になる',
        filename,
        code: `
          import { expect, test } from '../fixtures.ts';
          test('[QA-clients.list-C02][B2B:idempotency] 確認後の再 POST', async ({ page, qa }) => {
            await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
            await page.goto('/clients/');
            await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
            await qa.apiRequest('POST', collectionPath, { idempotencyKey: key, data });
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '一度も呼ばれない GET ヘルパー定義では違反が消えない',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] 未呼出 GET ヘルパー', async ({ qa }) => {
            await qa.apiRequest('POST', path, { idempotencyKey: key, data });
            const readTotal = () => qa.apiRequest('GET', path);
            void readTotal;
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'POST ヘルパーを GET の前後で呼び最後の POST 後に GET がない場合は違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] send -> GET -> send', async ({ qa }) => {
            const send = () => qa.apiRequest('POST', path, { data });
            await send();
            await qa.apiRequest('GET', path);
            await send();
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '入れ子ヘルパー内で GET の後に POST を呼ぶ形は違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] 入れ子 read -> send', async ({ qa }) => {
            const send = () => qa.apiRequest('POST', path, { data });
            const read = () => qa.apiRequest('GET', path);
            const run = async () => {
              await read();
              await send();
            };
            await run();
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '入れ子ヘルパー内で send -> read -> send の順に呼ぶ形は違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] 入れ子 send -> read -> send', async ({ qa }) => {
            const send = () => qa.apiRequest('POST', path, { data });
            const read = () => qa.apiRequest('GET', path);
            const run = async () => {
              await send();
              await read();
              await send();
            };
            await run();
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'GET の後に test.step へ更新系ヘルパーを引数渡しする形は違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] GET -> test.step(send)', async ({ qa }) => {
            const send = () => qa.apiRequest('POST', path, { data });
            await qa.apiRequest('POST', path, { data });
            await qa.apiRequest('GET', path);
            await test.step('再送', send);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'ローカルヘルパー内で read の後に引数渡しの更新系ヘルパーを呼ぶ形は違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] readThenSend(send)', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            const read = async () => qa.apiRequest('GET', path);
            const readThenSend = async (fn) => {
              await read();
              await fn();
            };
            await readThenSend(send);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '外側の仮引数 fn を内側のインライン関数から呼ぶ形で GET 後にインライン POST を渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] runWrapped(inline post)', async ({ qa }) => {
            const run = async (fn) => {
              await fn();
            };
            const runWrapped = async (fn) => {
              await run(() => fn());
            };
            await qa.apiRequest('GET', path);
            await runWrapped(() => qa.apiRequest('POST', path, { data }));
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '外側の仮引数 fn を内側のインライン関数から呼ぶ形で GET 後に更新系ヘルパーを渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] runWrapped(send)', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            const run = async (fn) => {
              await fn();
            };
            const runWrapped = async (fn) => {
              await run(() => fn());
            };
            await qa.apiRequest('GET', path);
            await runWrapped(send);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '位置仮引数 opts を受け取るヘルパーへ GET 後にオブジェクトで更新系ヘルパーを渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] verify({ send }) opts', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            const verify = async (opts) => {
              await opts.send();
            };
            await qa.apiRequest('GET', path);
            await verify({ send });
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'function 宣言のヘルパーへ GET 後にインライン POST を渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] function withRetry(inline post)', async ({ qa }) => {
            async function withRetry(fn) {
              await fn();
            }
            await qa.apiRequest('GET', path);
            await withRetry(() => qa.apiRequest('POST', path, { data }));
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: 'function 宣言のヘルパーへ GET 後に更新系ヘルパー参照を渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] function withRetry(send)', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            async function withRetry(fn) {
              await fn();
            }
            await qa.apiRequest('GET', path);
            await withRetry(send);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '分割代入仮引数の後ろにあるコールバックへ GET 後にインライン POST を渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] destructured withRetry(inline post)', async ({ qa }) => {
            const withRetry = async ({ times }, fn) => {
              void times;
              await fn();
            };
            await qa.apiRequest('GET', path);
            await withRetry({ times: 2 }, () => qa.apiRequest('POST', path, { data }));
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
      {
        name: '分割代入仮引数の後ろにあるコールバックへ GET 後に更新系ヘルパー参照を渡すと違反になる',
        filename,
        code: `
          import { test } from '../fixtures.ts';
          test('[QA-clients.list-C09][B2B:idempotency] destructured withRetry(send)', async ({ qa }) => {
            const send = async () => qa.apiRequest('POST', path, { data });
            const withRetry = async ({ times }, fn) => {
              void times;
              await fn();
            };
            await qa.apiRequest('GET', path);
            await withRetry({ times: 2 }, send);
          });
        `,
        errors: [{ messageId: 'requireStateCheckAfterIdempotentWrite' }],
      },
    ],
  },
);

describe('require-state-check-after-idempotent-write-in-e2e のダイヤモンド呼び出し性能', () => {
  it('深さ 25 のダイヤモンド型ヘルパー連鎖でも指数爆発せず 500ms 未満で違反を 1 件検出する', () => {
    const depth = 25;
    const helpers = [
      "const h0 = async (qa) => qa.apiRequest('POST', path, { data });",
      ...Array.from(
        { length: depth },
        (_, index) =>
          `const h${index + 1} = async (qa) => { await h${index}(qa); await h${index}(qa); };`,
      ),
    ].join('\n');
    const code = `
      import { test } from '../fixtures.ts';
      ${helpers}
      test('[QA-clients.list-C09][B2B:idempotency] diamond', async ({ qa }) => {
        await h${depth}(qa);
      });
    `;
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
                'require-state-check-after-idempotent-write-in-e2e':
                  requireStateCheckAfterIdempotentWriteInE2eRule,
              },
            },
          },
          rules: {
            'keel/require-state-check-after-idempotent-write-in-e2e': 'error',
          },
        },
      ],
      { filename },
    );
    const elapsedMs = performance.now() - startedAt;

    expect(messages).toHaveLength(1);
    expect(messages[0]?.messageId).toBe('requireStateCheckAfterIdempotentWrite');
    expect(elapsedMs).toBeLessThan(500);
  });
});
