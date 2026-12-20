import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireKeelEnvGuardRule } from './require-keel-env-guard.js';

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

ruleTester.run('require-keel-env-guard', requireKeelEnvGuardRule, {
  valid: [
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
