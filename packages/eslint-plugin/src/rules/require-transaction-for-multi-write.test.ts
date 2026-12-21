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
          container.withTransaction((txContainer) =>
            txContainer.clientRepository.list(ctx, query).andThen((items) =>
              txContainer.clientRepository.count(ctx, query).map((total) => ({ items, total })),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createInvoice = (container, ctx, input) =>
          container.withTransaction((tx) =>
            tx.invoiceRepository.insert(ctx, input).andThen((invoice) =>
              tx.itemRepository.insert(ctx, { invoiceId: invoice.id }),
            ),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const updateWithLock = (container, ctx, id, input) =>
          container.withTransaction((tx) =>
            tx.invoiceRepo.lockById(id).andThen(() =>
              tx.invoiceRepo.update(id, input),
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
          container.withTransaction((container) =>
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
          container.withTransaction((tx: typeof container) => {
            const pick = (row: { readonly container: string }) => row.container;
            const accept = (cb: (container: unknown) => unknown) => cb(pick({ container: 'x' }));
            return accept(() => tx.invoiceRepository.insert(ctx, input));
          });
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const usingKeelTx = (db, ctx, input, invoices) =>
          withKeelTransaction(db, (tx) => {
            const invoiceRepo = createScopedRepo(tx, ctx, invoices);
            return invoiceRepo.insert(input);
          });
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedContainerValid = (deps, input) =>
          deps.container.withTransaction((tx) =>
            tx.invoiceRepo.insert(deps.ctx, input),
          );
      `,
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const namedTxCallback = (container, id) => {
          const runInTx = (tx) => tx.invoiceRepo.lockById(id);
          return container.withTransaction(runInTx);
        };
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
          container.invoiceRepo['update'](id, input).andThen(() =>
            container.auditRepo.create(ctx, { id }),
          );
      `,
      errors: [{ messageId: 'multiWriteWithoutTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const lockWithoutTx = (container, id) =>
          container.invoiceRepository.lockById(id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const createInvoice = (container, ctx, input) =>
          container.withTransaction((tx) =>
            tx.invoiceRepository.insert(ctx, input).andThen((invoice) =>
              container.itemRepository.insert(ctx, { invoiceId: invoice.id }),
            ),
          );
      `,
      errors: [{ messageId: 'outerContainerUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const badKeelTx = (db, container, ctx, input) =>
          withKeelTransaction(db, (tx) =>
            container.invoiceRepository.insert(ctx, input),
          );
      `,
      errors: [{ messageId: 'outerContainerUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const badKeelDb = (db, ctx, invoices, input) =>
          withKeelTransaction(db, (tx) =>
            createScopedRepo(db, ctx, invoices).insert(input),
          );
      `,
      errors: [{ messageId: 'outerContainerUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const destructuredOuter = (container, ctx, input) => {
          const { invoiceRepository } = container;
          return container.withTransaction((tx) => invoiceRepository.insert(ctx, input));
        };
      `,
      errors: [{ messageId: 'outerContainerUsedInTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const nestedOuterContainer = (deps, ctx, input) =>
          deps.container.withTransaction((tx) =>
            deps.container.itemRepository.insert(ctx, input),
          );
      `,
      errors: [{ messageId: 'outerContainerUsedInTransaction' }],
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
        export const destructuredLock = (container, id) => {
          const { lockById } = container.invoiceRepository;
          return lockById(id);
        };
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: INTERACTOR_FILE,
      code: `
        export const indirectLock = (container, id) =>
          container.invoiceRepository.lockById.call(container.invoiceRepository, id);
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
        export const lockInTsx = (container, id) =>
          container.invoiceRepository.lockById(id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
    {
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.mts',
      code: `
        export const lockInMts = (container, id) =>
          container.invoiceRepository.lockById(id);
      `,
      errors: [{ messageId: 'lockOutsideTransaction' }],
    },
  ],
});
