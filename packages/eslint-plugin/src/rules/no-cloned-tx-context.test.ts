import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noClonedTxContextRule } from './no-cloned-tx-context.ts';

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

ruleTester.run('no-cloned-tx-context', noClonedTxContextRule, {
  valid: [
    {
      name: 'txCtx をそのままリポジトリへ渡す記述は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const createOrder = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.create(txCtx, input));',
    },
    {
      name: 'txCtx の個別フィールド参照は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const auditOrder = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findByTenant(txCtx, { actorId: txCtx.userId }));',
    },
    {
      name: 'txCtx の単一フィールド分割代入とログ参照は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const logOrder = (container, ctx) => container.db.readOnlyTransaction(ctx, ({ tenantId }) => { log(tenantId); return container.orderRepo.list(tenantId); });',
    },
    {
      name: '無関係なローカルオブジェクトのスプレッドは許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const createOrder = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.create(txCtx, { ...input }));',
    },
    {
      name: '型注釈内で txCtx を参照してもエラーにならない',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const run = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => { const next: typeof txCtx = txCtx; return container.orderRepo.create(next, input); });',
    },
    {
      name: 'トランザクション外のオブジェクト複製は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const cloneCtx = (ctx) => ({ ...ctx, extra: 1 });',
    },
    {
      name: 'テストファイルでの txCtx 検証用シリアライズは対象外',
      filename: '/repo/packages/runtime/src/scoped-repo.test.ts',
      code: 'export const testShape = (db, ctxA) => db.readWriteTransaction(ctxA, (txCtx) => expect(JSON.parse(JSON.stringify(txCtx))).toEqual(ctxA));',
    },
    {
      name: 'role を含まない監査ペイロードの部分オブジェクト生成は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const audit = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(txCtx, { tenantId: txCtx.tenantId, userId: txCtx.userId }));',
    },
    {
      name: 'structuredClone.bind の thisArg 位置に txCtx を渡すだけなら誤検知しない',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const run = (container, ctx, value) => container.db.readOnlyTransaction(ctx, (txCtx) => structuredClone.bind(txCtx)(value));',
    },
    {
      name: 'JSON.stringify.bind を呼び出さずに JSON.parse へ渡す記述は誤検知しない',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const run = (container, ctx) => container.db.readOnlyTransaction(ctx, (txCtx) => JSON.parse(JSON.stringify.bind(JSON, txCtx)));',
    },
  ],
  invalid: [
    {
      name: 'readWriteTransaction 内で txCtx をスプレッド複製するとエラーになる',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const createOrder = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.create({ ...txCtx }, input));',
      errors: [{ messageId: 'clonedTxContext', data: { name: 'txCtx' } }],
    },
    {
      name: 'Object.assign や globalThis.Object["assign"] で txCtx を複製するとエラーになる',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: "export const a = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.update(Object.assign({}, txCtx), input)); export const b = (container, ctx, input) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(globalThis.Object['assign']({}, txCtx), input));",
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
    {
      name: 'Object.assign の分割代入と structuredClone / JSON round-trip はエラーになる',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, id) => { const { assign } = Object; return container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(assign({}, txCtx), id)); }; export const b = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(structuredClone(txCtx), id)); export const c = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(JSON.parse(JSON.stringify(txCtx)), id));',
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
    {
      name: 'const エイリアス経由の txCtx 複製・ブラケット tx メソッド・名前付きコールバックも検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: "export const a = (container, ctx, id) => { const run = (t) => { const alias = t; return container.orderRepo.findById({ ...alias }, id); }; return container.db['readOnlyTransaction'](ctx, run); };",
      errors: [{ messageId: 'clonedTxContext', data: { name: 'alias' } }],
    },
    {
      name: 'txCtx の .call 呼び出し経由での structuredClone.call 複製も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, id) => container.db.readOnlyTransaction.call(container.db, ctx, (txCtx) => container.orderRepo.findById(globalThis.structuredClone.call(globalThis, txCtx), id));',
      errors: [{ messageId: 'clonedTxContext', data: { name: 'txCtx' } }],
    },
    {
      name: '分割代入した tenantId / userId / role からオブジェクトを再構築するとエラーになる',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, id) => container.db.readOnlyTransaction(ctx, ({ tenantId, userId, role }) => container.orderRepo.findById({ tenantId, userId, role }, id));',
      errors: [{ messageId: 'clonedTxContext', data: { name: 'txCtx' } }],
    },
    {
      name: '呼び出し前に定義された名前付きアロー関数・function 宣言の分割代入再構築も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, id) => { const run = ({ tenantId, userId, role }) => container.orderRepo.findById({ tenantId, userId, role }, id); return container.db.readOnlyTransaction(ctx, run); }; export const b = (container, ctx, id) => { function run({ tenantId, userId, role }) { return container.orderRepo.findById({ tenantId, userId, role }, id); } return container.db.readOnlyTransaction(ctx, run); };',
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
    {
      name: '.apply / .bind 経由の複製および readWriteTransaction.apply 内の複製も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, id) => container.db.readWriteTransaction.apply(container.db, [ctx, (txCtx) => container.orderRepo.findById(Object.assign.apply(Object, [{}, txCtx]), id)]); export const b = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => structuredClone.apply(globalThis, [txCtx])); export const c = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => JSON.parse(JSON.stringify.apply(JSON, [txCtx]))); export const d = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => structuredClone.bind(globalThis)(txCtx)); export const e = (container, ctx, id) => container.db.readOnlyTransaction(ctx, (txCtx) => structuredClone.bind(globalThis, txCtx));',
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
    {
      name: 'Rest 分割代入および本体内での分割代入・プロパティ再構築も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'export const a = (container, ctx, input) => container.db.readWriteTransaction(ctx, ({ ...cloned }) => container.orderRepo.create(cloned, input)); export const b = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => { const { ...cloned } = txCtx; return container.orderRepo.create(cloned, input); }); export const c = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => { const { tenantId, userId, role } = txCtx; return container.orderRepo.create({ tenantId, userId, role }, input); }); export const d = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.create({ tenantId: txCtx.tenantId, userId: txCtx.userId, role: txCtx.role }, input));',
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'cloned' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
    {
      name: 'satisfies ラッパー越しの Object.assign / structuredClone / apply と JSON.stringify.bind() round-trip も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/order-interactor.ts',
      code: 'type AuthContext = { tenantId: string; userId: string; role: string }; export const a = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.update(Object.assign({}, txCtx satisfies AuthContext), input)); export const b = (container, ctx, input) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(structuredClone(txCtx satisfies AuthContext), input)); export const c = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.orderRepo.update(Object.assign.apply(Object, [{}, txCtx satisfies AuthContext]), input)); export const d = (container, ctx, input) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(structuredClone.apply(globalThis, [txCtx satisfies AuthContext]), input)); export const e = (container, ctx, input) => container.db.readOnlyTransaction(ctx, (txCtx) => container.orderRepo.findById(JSON.parse(JSON.stringify.bind(JSON, txCtx)()), input));',
      errors: [
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
        { messageId: 'clonedTxContext', data: { name: 'txCtx' } },
      ],
    },
  ],
});
