import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { parseReturnsResultRule } from './parse-returns-result.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/invoice.ts';

const resultImport = "import { type Result, type ResultAsync, ok, err } from 'neverthrow';\n";

ruleTester.run('parse-returns-result', parseReturnsResultRule, {
  valid: [
    ...newBypassSnippets({
      target: 'impl',
      prelude: `${resultImport}const impl = (v: string): Result<A, E> => validateZodSchema(A, v);`,
      use: (x) => `export const parseA = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'newRow(v)',
      prelude: resultImport,
      use: (x) => `export const newA = (v: string) => ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    {
      name: '関数型注釈のある変数を別名で公開しても、注釈の戻り値型で判定する',
      filename,
      code: `${resultImport}const other = (v: string) => validateZodSchema(A, v); const impl: (v: string) => Result<A, E> = other.bind(undefined); const wrapped: (v: string) => Result<A, E> = ((v) => other(v))!; export const parseA = impl; export { impl as parseB, wrapped as parseC };`,
    },
    {
      name: 'Result の中身を取り出した値や、Result を受け取る関数を返す newXxx は許可される',
      filename,
      code: `${resultImport}export const newA = (v: number) => ok(v).unwrapOr(1); export const newB = (v: number) => ok(v).match((n) => n, () => 0); export const newC = (r: Result<number, E>) => r.isOk();`,
    },
    {
      name: 'parseXxx が Result<T, E> を明示的に返すのは許可される',
      filename,
      code: `${resultImport}export const parseMoney = (value: number): Result<Money, InvalidArgumentError> => validateZodSchema(MoneySchema, value);`,
    },
    {
      name: 'parseXxx が ResultAsync<T, E> を明示的に返すのは許可される',
      filename,
      code: `${resultImport}export function parseRemote(value: string): ResultAsync<Remote, InvalidArgumentError> { return fetchRemote(value); }`,
    },
    {
      name: '別名 import した Result / ResultAsync も許可される',
      filename,
      code: "import type { Result as R, ResultAsync as RA } from 'neverthrow'; export const parseA = (v: string): R<A, E> => validateZodSchema(A, v); export const parseB = (v: string): RA<B, E> => fetchB(v);",
    },
    {
      name: '名前空間 import の neverthrow.Result / neverthrow.ResultAsync も許可される',
      filename,
      code: "import * as neverthrow from 'neverthrow'; export const parseA = (v: string): neverthrow.Result<A, E> => validateZodSchema(A, v); export const parseB = (v: string): neverthrow.ResultAsync<B, E> => fetchB(v);",
    },
    {
      name: '変数の関数型注釈で Result を返すと宣言していれば許可される',
      filename,
      code: `${resultImport}export const parseA: (v: string) => Result<A, E> = (v) => validateZodSchema(A, v);`,
    },
    {
      name: 'satisfies で包んだ parseXxx も Result 注釈があれば許可される',
      filename,
      code: `${resultImport}export const parseA = ((v: string): Result<A, E> => validateZodSchema(A, v)) satisfies Parser;`,
    },
    {
      name: 'export { fn as parseFoo } で公開する関数が Result を返すのは許可される',
      filename,
      code: `${resultImport}const impl = (v: string): Result<Foo, E> => validateZodSchema(Foo, v); function implB(v: string): Result<Bar, E> { return validateZodSchema(Bar, v); } export { impl as parseFoo, implB as parseBar };`,
    },
    {
      name: 'newXxx がプレーンな値を返すのは許可される',
      filename,
      code: "export const newNotFoundError = (message = '対象データが見つかりません'): NotFoundError => ({ kind: 'NotFound', message }); export function newRow(id: string) { return { id }; }",
    },
    {
      name: '注釈のない newXxx が Result 生成以外を返すのは許可される',
      filename: '/repo/packages/config/presets/eslint.config.mjs',
      code: 'export const newKeelEslintConfig = (extraIgnores = []) => defineConfig({ ignores: extraIgnores });',
    },
    {
      name: 'export されていない parseXxx / newXxx は対象外',
      filename,
      code: `${resultImport}const parseInternal = (v: string): string => v; const newInternal = (v: number) => ok(v); function parseLocal(v: string) { return v; }`,
    },
    {
      name: '別ファイルからの再 export は定義側で検査するため対象外',
      filename,
      code: "export { parseLegacy } from './legacy.js'; export { helper as newHelper } from './helper.js';",
    },
    {
      name: 'parse / new で始まっても次が大文字でない名前は対象外',
      filename,
      code: 'export const parser = (v: string): string => v; export const newline = () => ok(1); export const parse = (v: string) => v;',
    },
    {
      name: 'allow に parseApiError を指定すると Promise を返す公開 API を維持できる',
      filename: '/repo/packages/ui/src/api-error.ts',
      options: [{ allow: ['parseApiError'] }],
      code: 'export const parseApiError = (response: Response): Promise<ApiError> => readApiError(response);',
    },
    {
      name: 'neverthrow / @keel/runtime から import していないローカルの validateZodSchema / ok を返す newXxx は許可される',
      filename,
      code: 'const validateZodSchema = (s: string) => s.trim(); const ok = (v: number) => v; export const newLabel = (s: string) => validateZodSchema(s); export const newCount = () => ok(1);',
    },
    {
      name: '注釈のない helper を別名で公開しても変数の関数型注釈が Result なら parseXxx は許可される',
      filename,
      code: `${resultImport}const impl = (s: string) => validateZodSchema(S, s); export const parsePort: (s: string) => Result<number, string> = impl;`,
    },
    {
      name: '呼び出し結果で初期化しても変数の関数型注釈が Result なら parseXxx は許可される',
      filename,
      code: `${resultImport}const parsePort: (s: string) => Result<number, string> = getParser(); export { parsePort }; export const parseHost: (s: string) => Result<string, string> = getParser();`,
    },
    {
      name: '変数の関数型注釈がプレーンな値なら呼び出し結果で初期化した newXxx は許可される',
      filename,
      code: 'export const newPort: (s: string) => number = getBuilder();',
    },
    {
      name: 'Result を含まない Promise<T> を返す newXxx は許可される',
      filename,
      code: 'export const newTimer = (): Promise<number> => Promise.resolve(1);',
    },
    {
      name: 'ローカルで定義した Result / ResultAsync の静的メソッドを返す newXxx は、別名を経由しても許可される',
      filename,
      code: 'const Result = { fromThrowable: (fn: () => string) => fn }; const ResultAsync = { fromPromise: (p: Promise<number>) => p }; const f = Result.fromThrowable; const g = ResultAsync.fromPromise; export const newA = () => Result.fromThrowable(read); export const newB = () => f(read); export const newC = () => ResultAsync.fromPromise(load()); export const newD = () => g(load());',
    },
    {
      name: 'neverthrow 以外から import した Result / ResultAsync の静的メソッドを返す newXxx は、別名を経由しても許可される',
      filename,
      code: "import { Result, ResultAsync } from './other.ts'; const f = Result.fromThrowable; const g = ResultAsync.fromPromise; export const newA = () => Result.fromThrowable(read); export const newB = () => f(read); export const newC = () => ResultAsync.fromPromise(load()); export const newD = () => g(load());",
    },
    {
      name: '引数で受け取った Result の静的メソッドを返す newXxx は許可される',
      filename,
      code: 'export const newA = (Result: Factory) => Result.fromThrowable(read);',
    },
    {
      name: 'Result の関数型注釈がある let へ後から代入した関数は、注釈がなくても parseXxx として許可される',
      filename,
      code: `${resultImport}export let parseA: (v: string) => Result<A, E>; parseA = (v) => validateZodSchema(A, v);`,
    },
    {
      name: 'Result の関数型注釈がある let へ再代入した関数を別名で公開しても、parseXxx として許可される',
      filename,
      code: `${resultImport}let impl: (v: string) => Result<A, E> = (v) => validateZodSchema(A, v); impl = (v) => validateZodSchema(A, v); export const parseB = impl;`,
    },
    {
      name: '戻り値の型注釈があり、本体も Result 以外を返す newXxx は許可される',
      filename,
      code: `${resultImport}type Count = number; export const newA = (v: number): Count => ok(v).unwrapOr(1); export const newB: () => unknown = () => newRow('a');`,
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: `${resultImport}export const parseFixture = (v: string) => v; export const newFixture = () => ok(1);`,
    },
    {
      name: '型のみの export は対象外',
      filename,
      code: 'type Fn = (v: string) => string; export type { Fn as parseFoo }; export { type Fn as newFoo };',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'impl',
      prelude: 'const impl = (v: string) => v;',
      use: (x) => `export const parseA = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'parseMustReturnResult', data: { name: 'parseA' } }],
    }),
    ...newBypassCases({
      target: 'parsers.run',
      prelude: 'function run(v: string) { return v; } const parsers = { run };',
      use: (x) => `const local = ${x}; export { local as parseA };`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'parseMustReturnResult', data: { name: 'parseA' } }],
    }),
    ...newBypassCases({
      target: 'ok(1)',
      prelude: `${resultImport}export const newA = () => {`,
      use: (x) => `return ${x}; };`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    }),
    ...newBypassCases({
      target: 'nt.ok',
      args: '1',
      prelude: "import * as nt from 'neverthrow';",
      use: (call) => `export const newA = () => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    }),
    ...newBypassCases({
      target: 'ResultAsync.fromPromise',
      args: 'load(), newErr',
      prelude: "import { ResultAsync } from 'neverthrow';",
      use: (call) => `export const newA = () => ${call}.map(readId);`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    }),
    {
      name: '別名 import した Result の静的メソッドや、変数に入れた生成関数の結果を返す newXxx は禁止',
      filename,
      code: "import { Result as R } from 'neverthrow'; const read = R.fromThrowable(JSON.parse); export const newA = () => R.fromThrowable(load)(); export const newB = (v: string) => read(v);",
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
      ],
    },
    {
      name: '値として import した neverthrow の Result / ResultAsync の静的メソッドを返す newXxx は禁止',
      filename,
      code: "import { Result, ResultAsync } from 'neverthrow'; const f = Result.fromThrowable; export const newA = () => Result.fromThrowable(read)(); export const newB = () => f(read)(); export const newC = () => ResultAsync.fromPromise(load(), newErr);",
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newC' } },
      ],
    },
    {
      name: '同名の型だけを宣言していても、グローバルの Result の静的メソッドや ok を返す newXxx は禁止',
      filename,
      code: 'type Result = string; interface ok { readonly id: string } export const newA = () => Result.fromThrowable(read)(); export const newB = () => ok(1);',
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
      ],
    },
    {
      name: '戻り値を unknown と注釈しても、本体が Result を返す newXxx は禁止',
      filename,
      code: `${resultImport}export const newA = (): unknown => ok(1);`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    },
    {
      name: '変数の関数型注釈で戻り値を unknown にしても、本体が Result を返す newXxx は禁止',
      filename,
      code: `${resultImport}export const newB: () => unknown = () => ok(1);`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newB' } }],
    },
    {
      name: '戻り値を unknown と注釈した変数を別名で公開しても、本体が Result を返す newXxx は禁止',
      filename,
      code: `${resultImport}const hidden: () => unknown = () => ok(1); export const newC = hidden;`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newC' } }],
    },
    {
      name: 'ローカルの型別名で Result を隠しても、本体が Result を返す newXxx は禁止',
      filename,
      code: `${resultImport}type Outcome<T, E> = Result<T, E>; export const newD = (): Outcome<number, never> => ok(1);`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newD' } }],
    },
    {
      name: 'Result 以外の関数型注釈がある let へ代入した関数は、parseXxx として禁止',
      filename,
      code: 'export let parseA: (v: string) => unknown; parseA = (v) => validateZodSchema(A, v);',
      errors: [{ messageId: 'parseMustReturnResult', data: { name: 'parseA' } }],
    },
    {
      name: '途中の変数の関数型注釈で Result を隠しても、newXxx が指す関数が Result を返すなら禁止',
      filename,
      code: `${resultImport}const make = () => ok(1); const hidden: () => unknown = make; export const newA = hidden;`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    },
    {
      name: '同じ変数へ何度もチェーンを再代入した newXxx も、現実的な時間で判定して禁止する',
      filename,
      code: `${resultImport}export const newA = () => { let r = load(); ${'r = r.map(readId); '.repeat(30)} r = r ?? ok(1); return r; };`,
      errors: [{ messageId: 'newMustNotReturnResult', data: { name: 'newA' } }],
    },
    {
      name: '.test.js のような JavaScript のテストは対象になる',
      filename: '/repo/packages/cli/scripts/build.test.js',
      code: 'export const parseFixture = (v) => v;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: '戻り値の型注釈がない parseXxx は禁止',
      filename,
      code: 'export const parseMoney = (value: number) => validateZodSchema(MoneySchema, value);',
      errors: [{ messageId: 'parseMustReturnResult', data: { name: 'parseMoney' } }],
    },
    {
      name: 'Promise<T> を返す parseXxx は禁止',
      filename,
      code: 'export async function parseRemote(value: string): Promise<Remote> { return fetchRemote(value); }',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'Promise<Result<T, E>> を返す parseXxx も ResultAsync を使うべきなので禁止',
      filename,
      code: `${resultImport}export const parseRemote = async (value: string): Promise<Result<Remote, E>> => fetchRemote(value);`,
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'プレーンな T や T | undefined を返す parseXxx は禁止',
      filename,
      code: 'export const parseA = (v: string): A => v; export const parseB = (v: string): B | undefined => undefined;',
      errors: [{ messageId: 'parseMustReturnResult' }, { messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'Result とのユニオンを返す parseXxx は禁止',
      filename,
      code: `${resultImport}export const parseA = (v: string): Result<A, E> | undefined => undefined;`,
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'ローカルの型エイリアスで Result を偽装した parseXxx は禁止',
      filename,
      code: 'type Result<T, E> = T | E; export const parseA = (v: string): Result<A, E> => v;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'neverthrow 以外から import した Result は禁止',
      filename,
      code: "import type { Result } from './my-result.js'; import * as other from 'other-lib'; export const parseA = (v: string): Result<A, E> => v; export const parseB = (v: string): other.Result<B, E> => v;",
      errors: [{ messageId: 'parseMustReturnResult' }, { messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'export { fn as parseFoo } で公開する注釈のない関数は禁止',
      filename,
      code: 'const impl = (v: string) => v; function implB(v: string) { return v; } export { impl as parseFoo, implB as parseBar };',
      errors: [
        { messageId: 'parseMustReturnResult', data: { name: 'parseFoo' } },
        { messageId: 'parseMustReturnResult', data: { name: 'parseBar' } },
      ],
    },
    {
      name: '後から export { parseFoo } する注釈のない関数は禁止',
      filename,
      code: 'const parseFoo = (v: string) => v; export { parseFoo };',
      errors: [{ messageId: 'parseMustReturnResult', data: { name: 'parseFoo' } }],
    },
    {
      name: 'satisfies で包んだ注釈のない parseXxx も禁止',
      filename,
      code: 'export const parseA = ((v: string) => v) satisfies Parser;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: '関数を指す別名変数で公開する注釈のない parseXxx も禁止',
      filename,
      code: 'const impl = (v: string): string => v; export const parseA = impl;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'export function の宣言のみ (オーバーロード) でも Result 以外は禁止',
      filename,
      code: 'export function parseA(v: string): A; export function parseA(v: unknown): A { return v; }',
      errors: [{ messageId: 'parseMustReturnResult' }, { messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'allow に含まれない名前は allow 指定があっても禁止',
      filename: '/repo/packages/ui/src/api-error.ts',
      options: [{ allow: ['parseApiError'] }],
      code: 'export const parseApiErrorBody = (raw: unknown): ApiError => raw;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
    {
      name: 'newXxx が Result を返すと注釈するのは禁止',
      filename,
      code: `${resultImport}export const newMoney = (v: number): Result<Money, E> => validateZodSchema(MoneySchema, v); export function newRemote(v: string): ResultAsync<Remote, E> { return fetchRemote(v); }`,
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newMoney' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newRemote' } },
      ],
    },
    {
      name: 'newXxx が Result を含むユニオンを返すと注釈するのは禁止',
      filename,
      code: `${resultImport}export const newMoney = (v: number): Result<Money, E> | undefined => undefined;`,
      errors: [{ messageId: 'newMustNotReturnResult' }],
    },
    {
      name: 'newXxx が名前空間 neverthrow.Result を返すと注釈するのは禁止',
      filename,
      code: "import * as neverthrow from 'neverthrow'; export const newMoney = (v: number): neverthrow.Result<Money, E> => validateZodSchema(MoneySchema, v);",
      errors: [{ messageId: 'newMustNotReturnResult' }],
    },
    {
      name: '注釈のない newXxx が ok(...) / err(...) を直接返すのは禁止',
      filename,
      code: `${resultImport}export const newA = () => ok(1); export function newB(v: number) { if (v > 0) { return ok(v); } return err('negative'); }`,
      errors: [{ messageId: 'newMustNotReturnResult' }, { messageId: 'newMustNotReturnResult' }],
    },
    {
      name: '注釈のない newXxx が okAsync / errAsync / validateZodSchema を返すのは禁止',
      filename: '/repo/packages/runtime/src/factory.mjs',
      code: 'export const newA = () => okAsync(1); export const newB = () => errAsync(1); export const newC = (v) => validateZodSchema(CSchema, v);',
      errors: [
        { messageId: 'newMustNotReturnResult' },
        { messageId: 'newMustNotReturnResult' },
        { messageId: 'newMustNotReturnResult' },
      ],
    },
    {
      name: '注釈のない newXxx が Result.fromThrowable / ResultAsync.fromPromise / fromSafePromise を返すのは禁止',
      filename,
      code: 'export const newA = () => Result.fromThrowable(read)(); export const newB = (p: Promise<number>) => ResultAsync.fromPromise(p, newErr); export const newC = (p: Promise<number>) => ResultAsync.fromSafePromise(p);',
      errors: [
        { messageId: 'newMustNotReturnResult' },
        { messageId: 'newMustNotReturnResult' },
        { messageId: 'newMustNotReturnResult' },
      ],
    },
    {
      name: '注釈のない newXxx が Result のメソッドチェーンを返すのも禁止',
      filename,
      code: 'export const newA = (v: unknown) => validateZodSchema(ASchema, v).map((a) => a.id);',
      errors: [{ messageId: 'newMustNotReturnResult' }],
    },
    {
      name: 'export { fn as newFoo } で Result を返す関数を公開するのは禁止',
      filename,
      code: `${resultImport}const impl = () => ok(1); const implB = (): Result<number, E> => ok(1); export { impl as newFoo, implB as newBar };`,
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newFoo' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newBar' } },
      ],
    },
    {
      name: 'satisfies で包んだ newXxx が ok を返すのも禁止',
      filename,
      code: `${resultImport}export const newA = (() => ok(1)) satisfies Factory;`,
      errors: [{ messageId: 'newMustNotReturnResult' }],
    },
    {
      name: 'newXxx が Promise<Result<T, E>> を返すと注釈するのは禁止',
      filename,
      code: `${resultImport}export const newRemote = (v: string): Promise<Result<Remote, E>> => fetchRemote(v); export async function newLocal(v: string): Promise<Result<Local, E> | undefined> { return fetchLocal(v); }`,
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newRemote' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newLocal' } },
      ],
    },
    {
      name: '注釈のない newXxx が条件式で ok / err を返すのは禁止',
      filename,
      code: `${resultImport}export const newA = (v: number) => (v > 0 ? ok(v) : err('negative')); export const newB = (v: number) => (v > 0 ? v : err('negative'));`,
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
      ],
    },
    {
      name: '別名 import・名前空間 import した neverthrow の生成関数を返す newXxx は禁止',
      filename,
      code: "import { ok as succeed } from 'neverthrow'; import * as nt from 'neverthrow'; export const newA = () => succeed(1); export const newB = () => nt.ok(1); export const newC = () => nt['errAsync'](1);",
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newC' } },
      ],
    },
    {
      name: '@keel/runtime から import した validateZodSchema を返す newXxx は禁止',
      filename,
      code: "import { validateZodSchema as check } from '@keel/runtime'; import * as runtime from '@keel/runtime'; export const newA = (v: unknown) => check(S, v); export const newB = (v: unknown) => runtime.validateZodSchema(S, v);",
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
      ],
    },
    {
      name: 'require した neverthrow / @keel/runtime の生成関数を返す newXxx は禁止',
      filename,
      code: "const { ok: succeed } = require('neverthrow'); const runtime = require('@keel/runtime'); export const newA = () => succeed(1); export const newB = (v: unknown) => runtime['validateZodSchema'](S, v);",
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newA' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newB' } },
      ],
    },
    {
      name: '呼び出し結果で初期化した parseXxx の変数の関数型注釈が Result 以外なら禁止',
      filename,
      code: 'export const parsePort: (s: string) => number = getParser(); const parseHost: (s: string) => string = getParser(); export { parseHost };',
      errors: [
        { messageId: 'parseMustReturnResult', data: { name: 'parsePort' } },
        { messageId: 'parseMustReturnResult', data: { name: 'parseHost' } },
      ],
    },
    {
      name: '呼び出し結果や別名で初期化した newXxx の変数の関数型注釈が Result なら禁止',
      filename,
      code: `${resultImport}export const newPort: (s: string) => Result<number, string> = getBuilder(); const impl = (s: string) => s.length; const newHost: (s: string) => Result<number, string> = impl; export { newHost };`,
      errors: [
        { messageId: 'newMustNotReturnResult', data: { name: 'newPort' } },
        { messageId: 'newMustNotReturnResult', data: { name: 'newHost' } },
      ],
    },
    {
      name: 'テストに似た名前でも .test. / .spec. でないファイルは対象',
      filename: '/repo/packages/runtime/src/test-helpers.ts',
      code: 'export const parseFixture = (v: string) => v;',
      errors: [{ messageId: 'parseMustReturnResult' }],
    },
  ],
});

describe('parse-returns-result の allow オプション', () => {
  const verifyWithAllow = (allow: readonly string[]) =>
    new TSESLint.Linter({ configType: 'flat', cwd: '/repo' }).verify(
      'export const value = 1;',
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser },
        plugins: { keel: { rules: { 'parse-returns-result': parseReturnsResultRule } } },
        rules: { 'keel/parse-returns-result': ['error', { allow }] },
      },
      '/repo/packages/ui/src/api-error.ts',
    );

  it('承認済みの parseApiError は設定できる', () => {
    expect(verifyWithAllow(['parseApiError'])).toEqual([]);
  });

  it.each([[['*']], [['parse*']], [['parseFoo']], [['newFoo']], [['toHttpResponse']]])(
    '未承認の関数名やワイルドカード %j を allow に追加すると設定検証で拒否される',
    (allow) => {
      expect(() => verifyWithAllow(allow)).toThrow(/parse-returns-result/);
    },
  );
});
