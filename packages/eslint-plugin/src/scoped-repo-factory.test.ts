import { noParallelQueriesInTransactionRule } from './rules/no-parallel-queries-in-transaction.ts';
import { noReexportGuardedApiRule } from './rules/no-reexport-guarded-api.ts';
import { SCOPED_REPO_FACTORIES } from './scoped-repo-factory.ts';
import { newRuleTester } from './testing/rule-tester.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts';

ruleTester.run('no-reexport-guarded-api と口の表', noReexportGuardedApiRule, {
  valid: [],
  invalid: SCOPED_REPO_FACTORIES.map(({ source, factory }) => ({
    name: `${source} の ${factory} の再 export を止める`,
    filename,
    code: `export { ${factory} as open } from '${source}';`,
    errors: [{ messageId: 'noReexportGuardedApi', data: { source, name: factory } }],
  })),
});

ruleTester.run('no-parallel-queries-in-transaction と口の表', noParallelQueriesInTransactionRule, {
  valid: [],
  invalid: SCOPED_REPO_FACTORIES.map(({ source, factory }) => ({
    name: `${source} の ${factory} を呼ぶ関数の中の並列クエリを止める`,
    filename,
    code: `import { ${factory} } from '${source}'; export const list = (tx) => { const r = ${factory}(tx, t); return Promise.all([r.a(), r.b()]); };`,
    errors: [{ messageId: 'parallelQueriesInTransaction' }],
  })),
});
