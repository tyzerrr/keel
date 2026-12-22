import { RuleTester } from '@typescript-eslint/rule-tester';
import tsParser from '@typescript-eslint/parser';
import { afterAll, describe, it } from 'vitest';
import { requireTransactionForMultiWriteRule } from './require-transaction-for-multi-write.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const INTERACTOR_FILE = '/repo/apps/api/src/usecase/interactors/invoice-interactor.ts';

ruleTester.run('require-transaction-for-multi-write', requireTransactionForMultiWriteRule, {
  valid: [
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createClient = (container, ctx, input) =>
          container.clientRepository.create(ctx, input);
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const listClients = (container, ctx, query) =>
          container.db.readOnlyTransaction(ctx, (txCtx) =>
            container.clientRepository.list(txCtx, query).andThen((items) =>
              container.clientRepository.count(txCtx, query).map((total) => ({ items, total })),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createInvoice = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input).andThen((invoice) =>
              container.itemRepository.insert(txCtx, { invoiceId: invoice.id }),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const updateWithLock = (container, ctx, id, input) =>
          container.db.readWriteTransaction(ctx, (txCtx) =>
            container.invoiceRepo.lockById(txCtx, id).andThen(() =>
              container.invoiceRepo.update(txCtx, id, input),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createA = (container, ctx, input) =>
          container.invoiceRepository.insert(ctx, input);
        export const createB = (container, ctx, input) =>
          container.itemRepository.insert(ctx, input);
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const shadowed = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (ctx) =>
            container.invoiceRepository.insert(ctx, input).andThen((invoice) =>
              container.itemRepository.insert(ctx, { invoiceId: invoice.id }),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const withTypeRefs = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (txCtx: typeof ctx) => {
            const pick = (row: { readonly ctx: string }) => row.ctx;
            const accept = (cb: (ctx: unknown) => unknown) => cb(pick({ ctx: 'x' }));
            return accept(() => container.invoiceRepository.insert(txCtx, input));
          });
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const shadowedMemberRoot = (container, deps, input) =>
          container.db.readWriteTransaction(deps.ctx, (deps) =>
            container.invoiceRepo.insert(deps.ctx, input),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedTxCallback = (container, ctx, id) => {
          const runInTx = (txCtx) => container.invoiceRepo.lockById(txCtx, id);
          return container.db.readWriteTransaction(ctx, runInTx);
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const destructuredDb = (container, ctx, input) => {
          const { db } = container;
          const { readWriteTransaction } = db;
          return readWriteTransaction(ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input).andThen((invoice) =>
              container.itemRepository.insert(txCtx, { invoiceId: invoice.id }),
            ),
          );
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedDestructuredTx = (container, ctx, input) => {
          const {
            db: { readWriteTransaction },
          } = container;
          return readWriteTransaction(ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input).andThen((invoice) =>
              container.itemRepository.insert(txCtx, { invoiceId: invoice.id }),
            ),
          );
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const paramDestructuredTx = (
          { db: { readWriteTransaction }, invoiceRepository, itemRepository },
          ctx,
          input,
        ) =>
          readWriteTransaction(ctx, (txCtx) =>
            invoiceRepository.insert(txCtx, input).andThen((invoice) =>
              itemRepository.insert(txCtx, { invoiceId: invoice.id }),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const outerHelperInRwTx = (container, ctx, id, input) => {
          const lockAndUpdate = (txCtx) =>
            container.invoiceRepository.lockById(txCtx, id).andThen(() =>
              container.invoiceRepository.update(txCtx, id, input),
            );
          return container.db.readWriteTransaction(ctx, (txCtx) =>
            lockAndUpdate(txCtx).map((row) => row),
          );
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedCallbackWithLocalHelper = (container, ctx, input) => {
          const saveInvoice = (txCtx) => container.invoiceRepository.insert(txCtx, input);
          const runInTx = (txCtx) =>
            saveInvoice(txCtx).andThen((inv) =>
              container.itemRepository.insert(txCtx, { invoiceId: inv.id }),
            );
          return container.db.readWriteTransaction(ctx, runInTx);
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedCallbackDirectAndWrapped = (container, flag, ctx, input) => {
          const runInTx = (txCtx) => container.invoiceRepository.insert(txCtx, input);
          return flag
            ? container.db.readWriteTransaction(ctx, runInTx)
            : container.db.readWriteTransaction(ctx, (txCtx) => runInTx(txCtx));
        };
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const conditionalTxCallbacks = (container, flag, ctx, input) =>
          container.db.readWriteTransaction(
            ctx,
            flag
              ? (txCtx) => container.invoiceRepository.insert(txCtx, input)
              : (txCtx) => container.itemRepository.insert(txCtx, input),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const serviceFactory = () => ({
          create: (repo, input) => repo.insert(input),
          archive: (repo, id) => repo.update(id, { active: false }),
        });
      `,
    },
    {
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.test.ts',
      code: `
        export const helper = (container, ctx, input) =>
          container.invoiceRepository.insert(ctx, input).andThen(() =>
            container.itemRepository.insert(ctx, input),
          );
      `,
    },
    {
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.test.tsx',
      code: `
        export const helper = (container, ctx, input) =>
          container.invoiceRepository.insert(ctx, input).andThen(() =>
            container.itemRepository.insert(ctx, input),
          );
      `,
    },
  ],
  invalid: [
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createInvoice = (container, ctx, input) =>
          container.invoiceRepository.insert(ctx, input).andThen((invoice) =>
            container.itemRepository.insert(ctx, { invoiceId: invoice.id }),
          );
      `,
      errors: [{ messageId: 'multiWriteWithoutTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const syncInvoice = (container, ctx, id, input) =>
          container.invoiceRepo['update'](ctx, id, input).andThen(() =>
            container.auditRepo.create(ctx, { id }),
          );
      `,
      errors: [{ messageId: 'multiWriteWithoutTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const lockWithoutTx = (container, ctx, id) =>
          container.invoiceRepository.lockById(ctx, id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const lockInReadOnly = (container, ctx, id) =>
          container.db.readOnlyTransaction(ctx, (txCtx) =>
            container.invoiceRepository.lockById(txCtx, id),
          );
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const writeInReadOnly = (container, ctx, input) =>
          container.db.readOnlyTransaction(ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input),
          );
      `,
      errors: [{ messageId: 'writeInReadOnlyTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createInvoice = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input).andThen((invoice) =>
              container.itemRepository.insert(ctx, { invoiceId: invoice.id }),
            ),
          );
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const aliasedOuterCtx = (container, ctx, input) => {
          const savedCtx = ctx;
          return container.db.readWriteTransaction(ctx, () =>
            container.invoiceRepository.insert(savedCtx, input),
          );
        };
      `,
      errors: [
        { messageId: 'outerContextUsedInTransaction' },
        { messageId: 'outerContextUsedInTransaction' },
      ],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const memberOuterCtx = (container, deps, input) =>
          container.db.readWriteTransaction(deps.ctx, (txCtx) =>
            container.invoiceRepository.insert(deps.ctx, input),
          );
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedCallbackOuterCtx = (container, ctx, input) => {
          const runInTx = (txCtx) => container.invoiceRepository.insert(ctx, input);
          return container.db.readWriteTransaction(ctx, runInTx);
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const missingCallbackArg = (container, ctx) =>
          container.db.readWriteTransaction(ctx);
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedRw = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (outerTxCtx) =>
            container.db.readWriteTransaction(outerTxCtx, (innerTxCtx) =>
              container.invoiceRepository.insert(innerTxCtx, input),
            ),
          );
      `,
      errors: [{ messageId: 'nestedTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedRoInRw = (container, ctx, query) =>
          container.db.readWriteTransaction(ctx, (outerTxCtx) =>
            container.db['readOnlyTransaction'](outerTxCtx, (innerTxCtx) =>
              container.invoiceRepository.list(innerTxCtx, query),
            ),
          );
      `,
      errors: [{ messageId: 'nestedTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedViaHelper = (container, ctx, input) =>
          container.db.readWriteTransaction(ctx, (outerTxCtx) => {
            const inner = () =>
              container.db.readOnlyTransaction(outerTxCtx, (innerTxCtx) =>
                container.invoiceRepository.list(innerTxCtx, input),
              );
            return inner();
          });
      `,
      errors: [{ messageId: 'nestedTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const indirectTx = (container, ctx, input) =>
          container.db.readWriteTransaction.call(container.db, ctx, (txCtx) =>
            container.invoiceRepository.insert(txCtx, input),
          );
      `,
      errors: [{ messageId: 'indirectTransactionCall' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const destructuredAliasTx = (container, ctx, input) => {
          const { readOnlyTransaction: roTx } = container.db;
          return roTx(ctx, (txCtx) => container.invoiceRepository.insert(txCtx, input));
        };
      `,
      errors: [{ messageId: 'writeInReadOnlyTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const repoAliases = (container, ctx, input) => {
          const invoices = container.invoiceRepository;
          const items = container.itemRepository;
          return invoices.insert(ctx, input).andThen((inv) => items.insert(ctx, { invoiceId: inv.id }));
        };
      `,
      errors: [{ messageId: 'multiWriteWithoutTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const destructuredLock = (container, ctx, id) => {
          const { lockById } = container.invoiceRepository;
          return lockById(ctx, id);
        };
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const indirectLock = (container, ctx, id) =>
          container.invoiceRepository.lockById.call(container.invoiceRepository, ctx, id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedCallbackMultiWrite = (container, ctx, input) => {
          const saveItem = (inv) => container.itemRepository.insert(ctx, { invoiceId: inv.id });
          return container.invoiceRepository.insert(ctx, input).andThen(saveItem);
        };
      `,
      errors: [{ messageId: 'multiWriteWithoutTransaction' }],
    },
    {
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.tsx',
      code: `
        export const lockInTsx = (container, ctx, id) =>
          container.invoiceRepository.lockById(ctx, id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.mts',
      code: `
        export const lockInMts = (container, ctx, id) =>
          container.invoiceRepository.lockById(ctx, id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedDestructuredRoTx = (container, ctx, input) => {
          const {
            db: { readOnlyTransaction: roTx },
          } = container;
          return roTx(ctx, (txCtx) => container.invoiceRepository.insert(txCtx, input));
        };
      `,
      errors: [{ messageId: 'writeInReadOnlyTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const paramDestructuredRoTx = (
          { db: { readOnlyTransaction: roTx }, invoiceRepository },
          ctx,
          input,
        ) => roTx(ctx, (txCtx) => invoiceRepository.insert(txCtx, input));
      `,
      errors: [{ messageId: 'writeInReadOnlyTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const outerHelperWriteInRoTx = (container, ctx, input) => {
          const save = (txCtx) => container.invoiceRepository.insert(txCtx, input);
          return container.db.readOnlyTransaction(ctx, (txCtx) => save(txCtx));
        };
      `,
      errors: [{ messageId: 'writeInReadOnlyTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const outerHelperNestedTx = (container, ctx, input) => {
          const inner = (c) =>
            container.db.readOnlyTransaction(c, (innerTxCtx) =>
              container.invoiceRepository.list(innerTxCtx, input),
            );
          return container.db.readWriteTransaction(ctx, (outerTxCtx) => inner(outerTxCtx));
        };
      `,
      errors: [{ messageId: 'nestedTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const reverseAliasOuterCtx = (container, ctx, input) => {
          const activeCtx = ctx;
          return container.db.readWriteTransaction(activeCtx, (txCtx) =>
            container.invoiceRepository.insert(ctx, input),
          );
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const memberAliasOuterCtx = (container, deps, input) => {
          const savedCtx = deps.ctx;
          return container.db.readWriteTransaction(deps.ctx, (txCtx) =>
            container.invoiceRepository.insert(savedCtx, input),
          );
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const destructuredMemberOuterCtx = (container, deps, input) => {
          const { ctx } = deps;
          return container.db.readWriteTransaction(deps.ctx, (txCtx) =>
            container.invoiceRepository.insert(ctx, input),
          );
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const sharedCallbackOuterCtx = (container, useA, ctxA, ctxB, input) => {
          const runInTx = (txCtx) => container.invoiceRepository.insert(ctxA, input);
          return useA
            ? container.db.readWriteTransaction(ctxA, runInTx)
            : container.db.readWriteTransaction(ctxB, runInTx);
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const zeroArgNamedCallbackWithHelper = (container, ctx, otherCtx, input) => {
          const save = (c) => container.invoiceRepository.insert(c, input);
          const runInTx = () => save(otherCtx);
          return container.db.readWriteTransaction(ctx, runInTx);
        };
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const conditionalMissingTxParam = (container, flag, ctx, otherCtx, input) =>
          container.db.readWriteTransaction(
            ctx,
            flag
              ? (txCtx) => container.invoiceRepository.insert(txCtx, input)
              : () => container.invoiceRepository.insert(otherCtx, input),
          );
      `,
      errors: [{ messageId: 'outerContextUsedInTransaction' }],
    },
  ],
});
