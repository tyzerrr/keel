import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noDynamicEnvLookupRule } from './no-dynamic-env-lookup.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/cli/src/runner.ts';

const DYNAMIC_ENV = [{ messageId: 'noDynamicEnvLookup' }] as const;

describe('no-dynamic-env-lookup のメッセージ', () => {
  it('Object.hasOwn と z.enum([...]) の 2 つの直し方を案内する', () => {
    const message = noDynamicEnvLookupRule.meta.messages.noDynamicEnvLookup;
    expect(message).toContain('Object.hasOwn');
    expect(message).toContain('z.enum([...])');
  });
});

ruleTester.run('no-dynamic-env-lookup', noDynamicEnvLookupRule, {
  valid: [
    ...newBypassSnippets({
      target: 'config',
      prelude: "const config: Readonly<Record<string, string>> = { HOME: '/tmp' };",
      use: (x) => `export const read = (key: string) => ${x}[key];`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    {
      name: 'リテラルのキーでの読み取りと静的分割代入',
      filename,
      code: [
        "export const a = [process.env.HOME, process.env['HOME'], process.env['HOME' as const], process.env['HOME' satisfies string], process.env?.HOME, process.env?.['HOME']];",
        "const { HOME, ['PATH']: path } = process.env;",
        "export const b = (env: NodeJS.ProcessEnv) => [env.HOME, env['HOME'], env?.['PATH'], HOME, path];",
      ].join('\n'),
    },
    {
      name: 'node:process から import した env へのリテラルキー参照',
      filename,
      code: "import { env } from 'node:process'; export const home = [env.HOME, env['HOME']];",
    },
    {
      name: '環境変数の値（文字列）に対する動的インデックス参照',
      filename,
      code: 'export const chars = (env: NodeJS.ProcessEnv, i: number) => [process.env.PATH?.[i], env.HOME?.[i]];',
    },
    {
      name: 'Object.entries / Object.keys / Object.values での列挙',
      filename,
      code: 'export const list = (env: NodeJS.ProcessEnv) => [Object.entries(process.env), Object.keys(process.env), Object.entries(env), Object.keys(env), Object.values(env)];',
    },
    {
      name: 'if (Object.hasOwn(env, key)) の中での読み取り',
      filename,
      code: [
        'export const readA = (key: string) => { if (Object.hasOwn(process.env, key)) { return process.env[key]; } return undefined; };',
        'export const readB = (env: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(env, key)) { return env[key]; } return undefined; };',
        'export const readC = (ready: boolean, env: NodeJS.ProcessEnv, key: string) => { if (ready && Object.hasOwn(env, key)) { return env[key]; } return undefined; };',
        'export const readD = (params: { readonly sourceEnv: NodeJS.ProcessEnv; readonly key: string }) => { if (Object.hasOwn(params.sourceEnv, params.key)) { return params.sourceEnv[params.key]; } return undefined; };',
      ].join('\n'),
    },
    {
      name: '三項演算子と && の右側での Object.hasOwn ガード',
      filename,
      code: [
        'export const readA = (env: NodeJS.ProcessEnv, key: string) => (Object.hasOwn(env, key) ? env[key] : undefined);',
        'export const readB = (ready: boolean, env: NodeJS.ProcessEnv, key: string) => (ready && Object.hasOwn(env, key) ? env[key] : undefined);',
        'export const readC = (env: NodeJS.ProcessEnv, key: string) => (!Object.hasOwn(env, key) ? undefined : env[key]);',
        'export const readD = (env: NodeJS.ProcessEnv, key: string) => (Object.hasOwn(env, key) && env[key]);',
        "export const readE = (ready: boolean, env: NodeJS.ProcessEnv, key: string) => (ready && Object.hasOwn(env, key) && (env[key] ?? ''));",
        'export const readF = (env: NodeJS.ProcessEnv, key: string) => (globalThis.Object.hasOwn(env, key) ? env[key] : undefined);',
      ].join('\n'),
    },
    {
      name: '早期リターンと else 節での Object.hasOwn ガード',
      filename,
      code: [
        'export const buildChildEnv = (params: { readonly sourceEnv: NodeJS.ProcessEnv }, keys: readonly string[]) => keys.flatMap((key) => { if (!Object.hasOwn(params.sourceEnv, key)) { return []; } const value = params.sourceEnv[key]; return typeof value === "string" ? [[key, value]] : []; });',
        'export const readOr = (disabled: boolean, env: NodeJS.ProcessEnv, key: string) => { if (!Object.hasOwn(env, key) || disabled) { return undefined; } return env[key]; };',
        'export const readElse = (env: NodeJS.ProcessEnv, key: string) => { if (!Object.hasOwn(env, key)) { return undefined; } else { return env[key]; } };',
        'export const readStrictBool = (env: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(env, key) === false) { return undefined; } return env[key]; };',
        'export const readDestructure = (env: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(env, key)) { const { [key]: value } = env; return value; } return undefined; };',
      ].join('\n'),
    },
    {
      name: '環境変数への単純な書き込みと delete は読み取りではない',
      filename,
      code: "export const restore = (key: 'CI' | 'FORCE_COLOR', value: string | undefined): void => { if (value === undefined) { delete process.env[key]; return; } process.env[key] = value; };",
    },
    {
      name: 'ローカルにシャドーイングされた process とローカル定義の ProcessEnv 型',
      filename,
      code: [
        'export const readShadow = (process: { readonly env: Readonly<Record<string, string>> }, key: string) => process.env[key];',
        "type ProcessEnv = { readonly PORT: string }; export const readLocal = (env: ProcessEnv, key: 'PORT') => env[key];",
      ].join('\n'),
    },
    {
      name: '実体のローカル値 const process でシャドーイングされた場合（内側スコープに同名 type があってもグローバル扱いしない）',
      filename,
      code: [
        "const process = { env: { HOME: '/tmp' } as Record<string, string> };",
        'export const readDirect = (key: string) => process.env[key];',
        'export const readInnerType = (key: string) => { type process = number; return process.env[key]; };',
      ].join('\n'),
    },
    {
      name: 'ローカル値 const process の typeof process.env 型引数',
      filename,
      code: "const process = { env: { A: 'x' } }; export const read = (env: typeof process.env, key: 'A') => env[key];",
    },
    {
      name: '自己参照する変数でも停止する',
      filename,
      code: 'let env = env; export const read = (key: string) => env[key];',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'process.env',
      use: (x) => `export const read = (key: string) => ${x}[key];`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container'],
      errors: DYNAMIC_ENV,
    }),
    ...newBypassCases({
      target: 'globalThis.process.env',
      use: (x) => `export const read = (key: string) => ${x}?.[key];`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: DYNAMIC_ENV,
    }),
    ...newBypassCases({
      target: 'env',
      prelude: 'declare const env: NodeJS.ProcessEnv;',
      use: (x) => `export const read = (key: string) => ${x}[key];`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: DYNAMIC_ENV,
    }),
    ...[
      "import process from 'node:process'; export const read = (key: string) => process.env[key];",
      "import * as proc from 'node:process'; export const read = (key: string) => proc.env[key];",
      "import { env } from 'node:process'; export const read = (key: string) => env[key];",
      "import { env as appEnv } from 'process'; export const read = (key: string) => appEnv[key];",
      "const { env } = require('node:process'); export const read = (key: string) => env[key];",
      'export const read = (sourceEnv: NodeJS.ProcessEnv, key: string) => sourceEnv[key];',
      'export const read = (sourceEnv: Readonly<NodeJS.ProcessEnv>, key: string) => sourceEnv[key];',
      'export const read = (sourceEnv: NodeJS.ProcessEnv | undefined, key: string) => sourceEnv?.[key];',
      'export const read = (key: string, sourceEnv?: NodeJS.ProcessEnv) => sourceEnv?.[key];',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => { if (key in env) { return env[key]; } return undefined; };',
      'export const read = (sourceEnv: NodeJS.ProcessEnv = {}, key: string) => sourceEnv[key];',
      'export const read = (params: { readonly sourceEnv: NodeJS.ProcessEnv }, key: string) => params.sourceEnv[key];',
      'export const read = ({ sourceEnv }: { readonly sourceEnv: NodeJS.ProcessEnv }, key: string) => sourceEnv[key];',
      'export const read = ({ sourceEnv }: { readonly sourceEnv: NodeJS.ProcessEnv } = { sourceEnv: {} }, key: string) => sourceEnv[key];',
      "import type { ProcessEnv } from 'node:process'; export const read = (env: ProcessEnv, key: string) => env[key];",
      "import type { ProcessEnv as Env } from 'node:process'; export const read = (env: Env, key: string) => env[key];",
      "import type { ProcessEnv } from 'process'; export const read = (params: { readonly env: ProcessEnv }, key: string) => params.env[key];",
      "import type * as nodeProcess from 'node:process'; export const read = (env: nodeProcess.ProcessEnv, key: string) => env[key];",
      'const env: NodeJS.ProcessEnv = raw; export const read = (key: string) => env[key];',
      'const { env }: { readonly env: NodeJS.ProcessEnv } = raw; export const read = (key: string) => env[key];',
      'export const read = (raw: unknown, key: string) => (raw as NodeJS.ProcessEnv)[key];',
      'export const read = (raw: NodeJS.ProcessEnv, key: string) => (raw satisfies NodeJS.ProcessEnv)[key];',
      'export const read = (env: typeof process.env, key: string) => env[key];',
      "import process from 'node:process'; export const read = (env: typeof process.env, key: string) => env[key]; read(process.env, 'A');",
      "import * as process from 'node:process'; export const read = (env: typeof process.env, key: string) => env[key]; read(process.env, 'A');",
      "import { env } from 'node:process'; export const read = (source: typeof env, key: string) => source[key]; read(env, 'A');",
      'type Env = NodeJS.ProcessEnv; export const read = (env: Env, key: string) => env[key];',
      'type RunnerParams = { readonly sourceEnv: NodeJS.ProcessEnv }; export const read = (params: RunnerParams, key: string) => params.sourceEnv[key];',
      'interface RunnerParams { readonly sourceEnv: NodeJS.ProcessEnv } export const read = (params: RunnerParams, key: string) => params.sourceEnv[key];',
      'const copy = { ...process.env }; export const read = (key: string) => copy[key];',
      'const getEnv = (): NodeJS.ProcessEnv => process.env; export const read = (key: string) => getEnv()[key];',
      'export const read = (key: string) => process.env[`PREFIX_${key}`];',
      'export const read = () => process.env[`HOME`];',
      "const key = 'HOME'; export const read = () => process.env[key];",
      "export const read = (key: string) => process.env[key as 'HOME'];",
      'export const read = (key: string) => { const { [key]: value } = process.env; return value; };',
      "export const append = (key: string) => { process.env[key] += 'x'; };",
      "export const fill = (key: string) => { process.env[key] ??= 'x'; };",
      'export const read = (env: NodeJS.ProcessEnv, key: string, otherKey: string) => { if (Object.hasOwn(env, otherKey)) { return env[key]; } return undefined; };',
      'export const read = (env: NodeJS.ProcessEnv, otherEnv: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(otherEnv, key)) { return env[key]; } return undefined; };',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => (Object.hasOwn(env, key) ? undefined : env[key]);',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => (Object.hasOwn(env, key) || env[key]);',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => (!Object.hasOwn(env, key) && env[key]);',
      'export const read = (ready: boolean, env: NodeJS.ProcessEnv, key: string) => { if (ready || Object.hasOwn(env, key)) { return env[key]; } return undefined; };',
      'export const read = (other: boolean, env: NodeJS.ProcessEnv, key: string) => { if (!Object.hasOwn(env, key) && other) { return undefined; } return env[key]; };',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(env, key)) { return undefined; } return env[key]; };',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => { if (!Object.hasOwn(env, key)) { log(); } return env[key]; };',
      'export const read = (env: NodeJS.ProcessEnv, getKey: () => string) => { if (Object.hasOwn(env, getKey())) { return env[getKey()]; } return undefined; };',
      "export const read = (env: NodeJS.ProcessEnv, raw: string) => { let k = raw; if (Object.hasOwn(env, k)) { k = 'toString'; return env[k]; } return undefined; };",
      'export const read = (Object: { readonly hasOwn: (a: unknown, b: string) => boolean }, env: NodeJS.ProcessEnv, key: string) => (Object.hasOwn(env, key) ? env[key] : undefined);',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => ((fake ?? Object).hasOwn(env, key) ? env[key] : undefined);',
      'export const read = (env: NodeJS.ProcessEnv, key: string) => { if (Object.hasOwn(env, key)) { return () => env[key]; } return undefined; };',
      "import type { process } from './types'; export const read = (key: string) => process.env[key];",
      "import { type process } from './types'; export const read = (key: string) => process.env[key];",
      'declare const process: { readonly env: Record<string, string> }; export const read = (key: string) => process.env[key];',
      'type process = { readonly env: Record<string, string> }; export const read = (key: string) => { return process.env[key]; };',
      "import type { process } from './types'; export const read = (env: typeof process.env, key: string) => env[key];",
      'declare const process: { readonly env: Record<string, string> }; export const read = (env: typeof process.env, key: string) => env[key];',
      'declare namespace NodeJS { interface ProcessEnv { readonly CUSTOM?: string } } export const read = (env: NodeJS.ProcessEnv, key: string) => env[key];',
    ].map((code) => ({ name: code, filename, code, errors: DYNAMIC_ENV })),
    {
      name: 'テストファイルも対象',
      filename: '/repo/packages/cli/src/runner.test.ts',
      code: 'export const read = (key: string) => process.env[key];',
      errors: DYNAMIC_ENV,
    },
  ],
});
