import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireKeelEnvGuardRule } from './require-keel-env-guard.ts';

const ruleTester = newRuleTester();

const QA_MAIN_FILE = '/repo/apps/api/src/qa-main.ts';
const BASE_IMPORT = "import { parseAllowedKeelEnv } from '@keel/runtime';";

ruleTester.run('require-keel-env-guard', requireKeelEnvGuardRule, {
  valid: [
    ...newBypassSnippets({
      target: "parseAllowedKeelEnv(process.env, ['qa'])",
      prelude: BASE_IMPORT,
      use: (expression) => `export const env = ${expression};`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    {
      name: 'as const を付けた許可環境配列と globalThis / global の process.env は許可される',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "export const envA = parseAllowedKeelEnv(globalThis.process.env, ['local', 'qa'] as const);",
        "export const envB = parseAllowedKeelEnv(global.process.env.KEEL_ENV, ['qa' as const]);",
        "let envC; envC = parseAllowedKeelEnv(process.env, ['qa']);",
      ].join('\n'),
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv(process.env, ['local', 'qa', 'fuzz']);",
      ].join('\n'),
    },
    {
      filename: '/repo/apps/api/src/__qa/main.ts',
      code: [
        "import { parseAllowedKeelEnv as guardEnv } from '@keel/runtime';",
        "const ALLOWED = ['local', 'qa'];",
        'export const env = guardEnv(process.env, ALLOWED);',
      ].join('\n'),
    },
    {
      filename: '/repo/apps/api/src/__qa/main.mts',
      code: [
        "import { env as processEnv } from 'node:process';",
        "import * as runtime from '@keel/runtime';",
        "export const env = runtime.parseAllowedKeelEnv(processEnv, ['qa']);",
      ].join('\n'),
    },
    {
      filename: '/repo/apps/api/src/qa-main.tsx',
      code: [
        "import process from 'node:process';",
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "type KeelEnvValue = 'local' | 'qa';",
        "export const env = parseAllowedKeelEnv(process.env, ['local' satisfies KeelEnvValue]);",
      ].join('\n'),
    },
    {
      filename: '/repo/apps/api/src/main.ts',
      code: 'export const start = () => 1;',
    },
    {
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'export const seed = () => 1;',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: "parseAllowedKeelEnv(process.env, ['qa'])",
      prelude: BASE_IMPORT,
      use: (expression) => `${expression};`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper'],
      errors: [{ messageId: 'discardedResult' }],
    }),
    ...newBypassCases({
      target: 'parseAllowedKeelEnv',
      args: "process.env, ['qa']",
      prelude: BASE_IMPORT,
      use: (call) => `export const env = ${call};`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['satisfiesExpression'],
      errors: [{ messageId: 'missingGuard' }],
    }),
    ...newBypassCases({
      target: 'process.env',
      prelude: BASE_IMPORT,
      use: (expression) => `export const env = parseAllowedKeelEnv(${expression}, ['qa']);`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      except: ['satisfiesExpression', 'bracketKey', 'templateKey'],
      errors: [{ messageId: 'invalidEnvArg' }],
    }),
    ...newBypassCases({
      target: "['local', 'qa']",
      prelude: BASE_IMPORT,
      use: (expression) => `export const env = parseAllowedKeelEnv(process.env, ${expression});`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      except: ['satisfiesExpression', 'constAlias', 'chainedAlias'],
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    }),
    ...newBypassCases({
      target: 'parseAllowedKeelEnv',
      args: "process.env, ['production']",
      prelude: [BASE_IMPORT, "export const label = parseAllowedKeelEnv(process.env, ['qa']);"].join(
        '\n',
      ),
      use: (call) => `export const env = ${call};`,
      filename: QA_MAIN_FILE,
      covers: ['wrapper'],
      errors: [{ messageId: 'forbiddenEnv', data: { env: 'production' } }],
    }),
    {
      name: '有効なガードがあっても ?. 付き呼び出しで production を許可すると forbiddenEnv になる',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "export const label = parseAllowedKeelEnv(process.env, ['qa']);",
        "export const env = parseAllowedKeelEnv?.(process.env, ['production']);",
      ].join('\n'),
      errors: [{ messageId: 'forbiddenEnv', data: { env: 'production' } }],
    },
    {
      name: '有効なガードがあっても名前空間 import の ?. 付き呼び出しで production を許可すると forbiddenEnv になる',
      filename: QA_MAIN_FILE,
      code: [
        "import * as runtime from '@keel/runtime';",
        "export const label = runtime.parseAllowedKeelEnv(process.env, ['qa']);",
        "export const env = runtime?.parseAllowedKeelEnv(process.env, ['production']);",
      ].join('\n'),
      errors: [{ messageId: 'forbiddenEnv', data: { env: 'production' } }],
    },
    {
      name: '有効なガードがあってもラッパー付き名前空間 import の呼び出しで production / staging を許可すると forbiddenEnv になる',
      filename: QA_MAIN_FILE,
      code: [
        "import * as runtime from '@keel/runtime';",
        "export const label = runtime.parseAllowedKeelEnv(process.env, ['qa']);",
        "export const envA = (runtime as unknown).parseAllowedKeelEnv(process.env, ['production']);",
        "export const envB = (runtime?.parseAllowedKeelEnv)(process.env, ['staging']);",
      ].join('\n'),
      errors: [
        { messageId: 'forbiddenEnv', data: { env: 'production' } },
        { messageId: 'forbiddenEnv', data: { env: 'staging' } },
      ],
    },
    {
      name: '有効なガードがあっても ?. 付き呼び出しの戻り値を破棄すると discardedResult になる',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "export const label = parseAllowedKeelEnv(process.env, ['qa']);",
        "parseAllowedKeelEnv?.(process.env, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'discardedResult' }],
    },
    {
      name: '有効なガードがあっても ?. 付き呼び出しに不正な env 引数を渡すと invalidEnvArg になる',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "export const label = parseAllowedKeelEnv(process.env, ['qa']);",
        "export const env = parseAllowedKeelEnv?.('qa', ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'invalidEnvArg' }],
    },
    {
      name: '有効なガードがあっても ?. 付き呼び出しに const 配列を渡すと dynamicAllowedEnvs になる',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "const ALLOWED = ['qa'];",
        "export const label = parseAllowedKeelEnv(process.env, ['qa']);",
        'export const env = parseAllowedKeelEnv?.(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      name: '名前空間 import の ?. 付き呼び出し単独は有効なガードとして認められず missingGuard になる',
      filename: QA_MAIN_FILE,
      code: [
        "import * as runtime from '@keel/runtime';",
        "export const env = runtime?.parseAllowedKeelEnv(process.env, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'missingGuard' }],
    },
    {
      name: 'ブラウザ由来のグローバルや分岐を含むグローバル経由の process.env は許可されない',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "export const envA = parseAllowedKeelEnv(window.process.env, ['qa']);",
        "export const envB = parseAllowedKeelEnv(self.process.env, ['qa']);",
        "export const envC = parseAllowedKeelEnv((fake ?? globalThis).process.env, ['qa']);",
      ].join('\n'),
      errors: [
        { messageId: 'invalidEnvArg' },
        { messageId: 'invalidEnvArg' },
        { messageId: 'invalidEnvArg' },
      ],
    },
    {
      name: '型表明で包んだ許可環境配列や要素は許可されない',
      filename: QA_MAIN_FILE,
      code: [
        BASE_IMPORT,
        "const ALLOWED = ['qa'];",
        'export const envA = parseAllowedKeelEnv(process.env, ALLOWED as unknown);',
        "export const envB = parseAllowedKeelEnv(process.env, ['qa' as unknown]);",
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }, { messageId: 'dynamicAllowedEnvs' }],
    },
    {
      name: '.jsx の QA エントリポイントでもガード欠落を検出する',
      filename: '/repo/apps/api/src/__qa/main.jsx',
      code: 'export const run = () => 1;',
      errors: [{ messageId: 'missingGuard' }],
    },
    {
      filename: '/repo/apps/api/src/__qa/main.ts',
      code: [
        "import { createDatabaseClient } from '../adapter/infrastructure/db/client.js';",
        'export const run = () => createDatabaseClient();',
      ].join('\n'),
      errors: [{ messageId: 'missingGuard' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.tsx',
      code: 'export const run = () => 1;',
      errors: [{ messageId: 'missingGuard' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "const parseAllowedKeelEnv = (_e: unknown, _a: readonly string[]) => 'qa';",
        "export const env = parseAllowedKeelEnv(process.env, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'missingGuard' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv('qa', ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'invalidEnvArg' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv({ ...process.env, KEEL_ENV: 'qa' }, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'invalidEnvArg' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv(process.env.KEEL_ENV.KEEL_ENV, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'invalidEnvArg' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const args = [process.env, ['production']];",
        "export const env = parseAllowedKeelEnv(...args, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'invalidEnvArg' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv(process.env, ['local', 'staging']);",
      ].join('\n'),
      errors: [{ messageId: 'forbiddenEnv', data: { env: 'staging' } }],
    },
    {
      filename: '/repo/apps/api/src/__qa/main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const env = parseAllowedKeelEnv(process.env, ['production']);",
      ].join('\n'),
      errors: [{ messageId: 'forbiddenEnv', data: { env: 'production' } }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const ALLOWED = ['qa'];",
        'const alias = ALLOWED;',
        "alias.push('production');",
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const ALLOWED = ['qa'];",
        "Object.assign(ALLOWED, ['production']);",
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const ALLOWED = ['qa'];",
        'export { ALLOWED };',
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const ALLOWED = ['qa'];",
        "(ALLOWED satisfies string[]).push('production');",
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const [, ALLOWED = ['production']]: readonly [string, (readonly ('qa' | 'production')[])?] = ['qa'];",
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "export const ALLOWED = ['qa'];",
        'export const env = parseAllowedKeelEnv(process.env, ALLOWED);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        'export const env = parseAllowedKeelEnv(process.env, []);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        'declare const envs: readonly string[];',
        'export const env = parseAllowedKeelEnv(process.env, envs);',
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "const extra = ['qa'];",
        "export const env = parseAllowedKeelEnv(process.env, ['local', ...extra]);",
      ].join('\n'),
      errors: [{ messageId: 'dynamicAllowedEnvs' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "parseAllowedKeelEnv(process.env, ['local', 'qa']);",
      ].join('\n'),
      errors: [{ messageId: 'discardedResult' }],
    },
    {
      filename: '/repo/apps/api/src/__qa/main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "void parseAllowedKeelEnv(process.env, ['qa']);",
      ].join('\n'),
      errors: [{ messageId: 'discardedResult' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "(0, parseAllowedKeelEnv(process.env, ['qa']));",
      ].join('\n'),
      errors: [{ messageId: 'discardedResult' }],
    },
    {
      filename: '/repo/apps/api/src/qa-main.ts',
      code: [
        "import { parseAllowedKeelEnv } from '@keel/runtime';",
        "void (0, parseAllowedKeelEnv(process.env, ['qa']));",
      ].join('\n'),
      errors: [{ messageId: 'discardedResult' }],
    },
  ],
});
