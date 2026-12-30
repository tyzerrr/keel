import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireIdempotencyKeyInAppMutationRule } from './require-idempotency-key-in-app-mutation.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run('require-idempotency-key-in-app-mutation', requireIdempotencyKeyInAppMutationRule, {
  valid: [
    {
      name: 'mutationFn の第 2 引数 { idempotencyKey } を API 関数へそのまま渡す記述は許可される',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const useUpdateClient = () => useAppMutation({ mutationFn: (payload, { idempotencyKey }) => updateClient(payload.id, payload.input, idempotencyKey) });",
    },
    {
      name: '第 2 引数 meta の meta.idempotencyKey や const 別名・オブジェクト引数経由の受け渡しは許可される',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = () => useAppMutation({ mutationFn: (payload, meta) => updateClient(payload, meta.idempotencyKey) }); export const b = () => useAppMutation({ mutationFn: (payload, { idempotencyKey: key }) => { const k = key; return updateClient({ payload, idempotencyKey: k }); } });",
    },
    {
      name: 'テストファイル・型ファイル・無関係なモジュールの useAppMutation は対象外',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.test.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = () => useAppMutation({ mutationFn: (p) => updateClient(p) });",
    },
    {
      name: 'ローカル定義の useAppMutation は対象外',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from './local'; export const a = () => useAppMutation({ mutationFn: (p) => updateClient(p) });",
    },
    {
      name: 'request の形では @keel/ui が冪等キーを付けるので mutationFn を求めない',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = () => useAppMutation({ request: createClient, affectedQueries }); export const b = () => useAppMutation({ request: (input) => updateClient(input), affectedQueries });",
    },
  ],
  invalid: [
    {
      name: 'request と mutationFn を併記した場合や、request の後ろにスプレッドがある場合はエラーになる',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = () => useAppMutation({ request: createClient, mutationFn: (p) => createClient(p) }); export const b = (extra) => useAppMutation({ request: createClient, ...extra });",
      errors: [
        { messageId: 'missingIdempotencyKeyInAppMutation' },
        { messageId: 'missingIdempotencyKeyInAppMutation' },
      ],
    },
    {
      name: 'mutationFn の第 2 引数を省略するとエラーになる',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const useUpdateClient = () => useAppMutation({ mutationFn: (payload) => updateClient(payload.id, payload.input) });",
      errors: [{ messageId: 'missingIdempotencyKeyInAppMutation' }],
    },
    {
      name: '第 2 引数を受け取っても未使用または console.log のみだとエラーになる',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = () => useAppMutation({ mutationFn: (p, { idempotencyKey }) => { console.log(idempotencyKey); return updateClient(p); } });",
      errors: [{ messageId: 'missingIdempotencyKeyInAppMutation' }],
    },
    {
      name: '非リテラル options・外部関数参照 mutationFn・デフォルト値付き分割代入・末尾スプレッドはエラーになる',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation } from '@keel/ui'; export const a = (opts) => useAppMutation(opts); export const b = () => useAppMutation({ mutationFn: createClient }); export const c = () => useAppMutation({ mutationFn: (p, { idempotencyKey = fallback }) => updateClient(p, idempotencyKey) }); export const d = (extra) => useAppMutation({ mutationFn: (p, { idempotencyKey }) => updateClient(p, idempotencyKey), ...extra });",
      errors: [
        { messageId: 'missingIdempotencyKeyInAppMutation' },
        { messageId: 'missingIdempotencyKeyInAppMutation' },
        { messageId: 'missingIdempotencyKeyInAppMutation' },
        { messageId: 'missingIdempotencyKeyInAppMutation' },
      ],
    },
    {
      name: '別名 import・名前空間 import・const 別名・間接 .call はエラーになる',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: "import { useAppMutation as useMut } from '@keel/ui'; import * as ui from '@keel/ui'; const run = useMut; export const a = () => run({ mutationFn: (p) => createClient(p) }); export const b = () => ui.useAppMutation.call(null, { mutationFn: (p, { idempotencyKey }) => createClient(p, idempotencyKey) });",
      errors: [
        { messageId: 'missingIdempotencyKeyInAppMutation' },
        { messageId: 'missingIdempotencyKeyInAppMutation' },
      ],
    },
  ],
});
