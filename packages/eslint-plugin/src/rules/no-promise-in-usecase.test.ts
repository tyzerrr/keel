import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noPromiseInUsecaseRule } from './no-promise-in-usecase.ts';

const ruleTester = newRuleTester();

const domainFile = '/repo/apps/api/src/domain/invoice.ts';
const usecaseFile = '/repo/apps/api/src/usecase/interactors/create-invoice.ts';
const usecaseInterfaceFile = '/repo/apps/api/src/usecase/interfaces/invoice-repository.type.ts';

ruleTester.run('no-promise-in-usecase', noPromiseInUsecaseRule, {
  valid: [
    ...newBypassSnippets({
      target: 'registry.Promise',
      use: (x) => `export const run = () => ${x}.resolve(1);`,
      filename: usecaseFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: 'グローバルオブジェクトと同名のローカル変数の Promise プロパティは許可される',
      filename: usecaseFile,
      code: 'export const run = (window: Registry, self: Registry) => { const { Promise: P } = self; return [window.Promise, P]; };',
    },
    {
      name: 'usecase で ResultAsync<T, E> を返す関数やアロー関数は許可される',
      filename: usecaseFile,
      code: "import type { ResultAsync } from 'neverthrow'; export function execute(id: string): ResultAsync<Invoice, AppError> { return repo.findById(id); } export const list = (): ResultAsync<readonly Invoice[], AppError> => repo.findPage(query);",
    },
    {
      name: 'usecase のインターフェース定義で ResultAsync<T, E> を返す関数型・メソッドシグネチャは許可される',
      filename: usecaseInterfaceFile,
      code: "import type { ResultAsync } from 'neverthrow'; export type InvoiceRepository = { readonly findById: (id: string) => ResultAsync<Invoice, AppError>; findPage(query: PaginationQuery): ResultAsync<readonly Invoice[], AppError>; };",
    },
    {
      name: 'domain の同期関数と Result<T, E> は許可される',
      filename: domainFile,
      code: "import type { Result } from 'neverthrow'; export const calculateTotal = (price: number): Result<number, DomainError> => ok(price);",
    },
    {
      name: 'apps/api/src/adapter/infrastructure/** では async や Promise が許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/invoice-repository.ts',
      code: 'export async function fetchInvoice(id: string): Promise<string> { return id; } export const run = async (): Promise<void> => {};',
    },
    {
      name: 'apps/api/src/adapter/presentation/** では async や Promise が許可される',
      filename: '/repo/apps/api/src/adapter/presentation/invoice-route.ts',
      code: 'export const handler = async (): Promise<Response> => new Response();',
    },
    {
      name: 'usecase 配下のテストファイル (*.test.ts / *.spec.ts) では async や Promise が許可される',
      filename: '/repo/apps/api/src/usecase/interactors/create-invoice.test.ts',
      code: 'export async function runTest(): Promise<void> {} const helper = async () => Promise.resolve(1);',
    },
    {
      name: 'domain 配下の spec ファイルでも async や Promise が許可される',
      filename: '/repo/apps/api/src/domain/invoice.spec.ts',
      code: 'export const runSpec = async (): Promise<number> => 1;',
    },
    {
      name: 'apps/web 配下や packages 配下は対象外',
      filename: '/repo/apps/web/src/usecase/invoice.ts',
      code: 'export async function load(): Promise<void> {}',
    },
    {
      name: 'Awaited<Promise<T>> のように Promise をアンラップした型は再帰的な入れ子やユニオンを含めて許可される',
      filename: domainFile,
      code: 'export type Unwrap = () => Awaited<Promise<string>>; export type NestedUnwrap = Awaited<Promise<PromiseLike<string>> | null>; export type ConditionalUnwrap<T> = Awaited<T extends true ? globalThis.Promise<number> : PromiseLike<boolean>>;',
    },
    {
      name: '型空間でシャドウイングされた Promise / PromiseLike 型エイリアスやジェネリック型パラメータは許可される',
      filename: domainFile,
      code: "import type { Result } from 'neverthrow'; type Promise<T> = Result<T, DomainError>; type PromiseLike<T> = { readonly value: T }; export const wrap = (v: string): Promise<string> => ok(v); export const box = (v: number): PromiseLike<number> => ({ value: v }); export const identity = <Promise>(x: Promise): Promise => x;",
    },
    {
      name: '値空間でローカル束縛された Promise 変数や無関係なオブジェクトの Promise プロパティは許可される',
      filename: usecaseFile,
      code: 'const Promise = { resolve: (v: number) => v }; export const a = Promise.resolve(1); export const b = (other: { readonly Promise: number }) => other.Promise; export const c = (other: { readonly Promise: number }) => { const { Promise: P } = other; return P; };',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'Promise',
      use: (x) => `export const run = () => ${x}.resolve(1);`,
      filename: usecaseFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noPromiseValue' }],
    }),
    ...newBypassCases({
      target: 'globalThis.Promise',
      use: (x) => `export const run = () => ${x}.resolve(1);`,
      filename: usecaseFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noPromiseValue' }],
    }),
    ...newBypassCases({
      target: 'globalThis.global',
      use: (x) => `export const run = () => ${x}.Promise.resolve(1);`,
      filename: usecaseFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noPromiseValue' }],
    }),
    ...newBypassCases({
      target: 'globalThis',
      use: (x) => `const { Promise: P } = ${x}; export const run = () => P.resolve(1);`,
      filename: usecaseFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noPromiseValue' }],
    }),
    {
      name: 'window / self 経由の Promise と、入れ子や const のキーによる分割代入もエラーになる',
      filename: usecaseFile,
      code: "const KEY = 'Promise'; export const a = () => window.Promise.resolve(1); export const b = () => self.Promise.resolve(1); const { global: { Promise: P } } = globalThis; const { ['globalThis']: { Promise: Q } = fallback } = globalThis; const { [KEY]: R } = globalThis; const { window: { Promise: { resolve } } } = globalThis;",
      errors: [
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
      ],
    },
    {
      name: 'テストではない *.test.type.ts は対象になる',
      filename: '/repo/apps/api/src/domain/invoice.test.type.ts',
      code: 'export type Load = () => Promise<string>;',
      errors: [{ messageId: 'noPromiseReturnType', data: { name: 'Promise' } }],
    },
    {
      name: 'usecase の async 関数宣言はエラーになる',
      filename: usecaseFile,
      code: 'export async function execute() { return 1; }',
      errors: [{ messageId: 'noAsyncFunction' }],
    },
    {
      name: 'domain の async アロー関数・関数式・オブジェクトメソッドはエラーになる',
      filename: domainFile,
      code: 'export const a = async () => 1; export const b = async function () { return 2; }; export const svc = { async run() { return 3; } };',
      errors: [
        { messageId: 'noAsyncFunction' },
        { messageId: 'noAsyncFunction' },
        { messageId: 'noAsyncFunction' },
      ],
    },
    {
      name: 'async 関数かつ戻り値型 Promise<T> は両方エラーになる',
      filename: usecaseFile,
      code: 'export async function execute(): Promise<number> { return 1; }',
      errors: [
        { messageId: 'noAsyncFunction' },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: '同期関数でも戻り値型に Promise<T> や PromiseLike<T> を指定するとエラーになる',
      filename: usecaseFile,
      code: 'export function a(): Promise<string> { return fetchText(); } export const b = (): PromiseLike<number> => makeThenable(); export const c = function (): globalThis.Promise<void> { return runTask(); };',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: 'オブジェクトメソッドの戻り値型 Promise<T> はエラーになる',
      filename: usecaseFile,
      code: 'export const repo = { find(): Promise<string> { return load(); } };',
      errors: [{ messageId: 'noPromiseReturnType', data: { name: 'Promise' } }],
    },
    {
      name: 'TSFunctionType の戻り値型 Promise<T> / PromiseLike<T> はエラーになる',
      filename: usecaseInterfaceFile,
      code: 'export type Repo = { readonly find: (id: string) => Promise<string>; readonly exists: (id: string) => PromiseLike<boolean>; };',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
      ],
    },
    {
      name: 'TSMethodSignature や TSDeclareFunction の戻り値型 Promise<T> / PromiseLike<T> はエラーになる',
      filename: usecaseInterfaceFile,
      code: 'export interface Repo { find(id: string): Promise<string>; ping(): PromiseLike<void>; } export declare function load(): Promise<number>;',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: 'ユニオン型・交差型に Promise<T> / PromiseLike<T> を含む戻り値型はエラーになる',
      filename: domainFile,
      code: 'export type A = () => string | Promise<string>; export type B = () => PromiseLike<number> & { readonly tag: string }; export function c(): null | (Promise<void> & { readonly ok: true }) { return null; }',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: 'TSCallSignatureDeclaration の戻り値型 Promise<T> もエラーになる',
      filename: usecaseInterfaceFile,
      code: 'export type Callable = { (id: string): Promise<string> };',
      errors: [{ messageId: 'noPromiseReturnType', data: { name: 'Promise' } }],
    },
    {
      name: 'クラスメソッドの async や戻り値型 Promise<T> もエラーになる',
      filename: usecaseFile,
      code: 'class Service { async run() { return 1; } fetch(): Promise<string> { return load(); } }',
      errors: [
        { messageId: 'noAsyncFunction' },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: '型エイリアス・ジェネリクス内包・配列・プロパティ・引数の Promise / PromiseLike 型参照もエラーになる',
      filename: usecaseInterfaceFile,
      code: 'type Alias = Promise<string>; export type Wrapped = Result<Promise<string>, AppError>; export type ReadonlyTask = Readonly<PromiseLike<number>>; export type List = readonly Promise<string>[]; export type Holder = { readonly task: Promise<string> }; export type Consumer = (p: Promise<string>) => void;',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: 'interface extends や多段 globalThis 修飾、値空間のみシャドウイング時の Promise 型参照もエラーになる',
      filename: usecaseFile,
      code: 'export interface Task extends PromiseLike<string> {} export interface GlobalTask extends globalThis.Promise<string> {} export const multi = (): globalThis.globalThis.Promise<void> => runTask(); export const shadowedValueOnly = (Promise: string): Promise<number> => load(Promise);',
      errors: [
        { messageId: 'noPromiseReturnType', data: { name: 'PromiseLike' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
        { messageId: 'noPromiseReturnType', data: { name: 'Promise' } },
      ],
    },
    {
      name: 'async や戻り値型注釈を省略した Promise.resolve / Promise.all / new Promise / ブラケット記法はエラーになる',
      filename: usecaseFile,
      code: "export const a = () => Promise.resolve(1); export const b = (tasks: readonly unknown[]) => Promise.all(tasks); export const c = () => new Promise((resolve) => resolve(1)); export const d = () => Promise['resolve'](1);",
      errors: [
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
      ],
    },
    {
      name: 'globalThis / global 経由の Promise アクセスや分割代入もエラーになる',
      filename: usecaseFile,
      code: "export const a = () => globalThis.Promise.resolve(1); export const b = (tasks: readonly unknown[]) => globalThis['Promise'].all(tasks); export const c = () => global.Promise.resolve(1); const g = globalThis; export const d = () => g.Promise.resolve(1); const { resolve } = Promise; const { Promise: P } = globalThis; export const e = { resolve, P };",
      errors: [
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
        { messageId: 'noPromiseValue' },
      ],
    },
  ],
});

const messageIds: readonly ('noAsyncFunction' | 'noPromiseReturnType' | 'noPromiseValue')[] = [
  'noAsyncFunction',
  'noPromiseReturnType',
  'noPromiseValue',
];

describe('no-promise-in-usecase のエラーメッセージ', () => {
  it.each(messageIds)(
    '%s は ResultAsync<T, E> と adapter/infrastructure でのラップを案内する',
    (messageId) => {
      const message = noPromiseInUsecaseRule.meta.messages[messageId];
      expect(message).toContain('ResultAsync<T, E>');
      expect(message).toContain('adapter/infrastructure');
    },
  );

  it('noPromiseValue は okAsync と ResultAsync.combine の代替 API も案内する', () => {
    const message = noPromiseInUsecaseRule.meta.messages.noPromiseValue;
    expect(message).toContain('okAsync');
    expect(message).toContain('ResultAsync.combine');
  });
});
