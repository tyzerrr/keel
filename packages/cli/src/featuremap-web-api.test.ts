import { newInvalidArgumentError } from '@keel/runtime';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { newTsProject } from './featuremap-ast.ts';
import { extractImportedApiCalls, isFeatureApiFile } from './featuremap-web-api.ts';
import type { FeatureApiCallsResult } from './featuremap-web-api.type.ts';

const API_FILE = '/apps/web/src/features/clients/api.ts';
const VIEW_FILE = '/apps/web/src/features/clients/components/ClientsList.tsx';

const API_IMPORT = "import { apiGet, apiMutation } from '@keel/ui';";
const VIEW_IMPORT = "import { target } from '../api.ts';";

const extract = (
  files: Readonly<Record<string, string>>,
  entry: string = VIEW_FILE,
): FeatureApiCallsResult => {
  const project = newTsProject();
  Object.entries(files).forEach(([path, content]) => {
    project.createSourceFile(path, content);
  });
  return extractImportedApiCalls({
    sourceFile: project.getSourceFileOrThrow(entry),
    filePath: entry,
    resolveApiFile: (declaration) => {
      const sourceFile = declaration.getModuleSpecifierSourceFile();
      return ok(
        declaration.isTypeOnly() || sourceFile === undefined
          ? undefined
          : { sourceFile, filePath: sourceFile.getFilePath() },
      );
    },
  });
};

const extractFunction = (init: string): FeatureApiCallsResult =>
  extract({
    [API_FILE]: `${API_IMPORT} export const target = ${init};`,
    [VIEW_FILE]: VIEW_IMPORT,
  });

const messageOf = (result: FeatureApiCallsResult): string => result._unsafeUnwrapErr().message;

describe('isFeatureApiFile', () => {
  it.each([
    ['apps/web/src/features/clients/api.ts', true],
    ['/repo/apps/web/src/features/clients/api.tsx', true],
    ['apps/web/src/features/clients/components/api.ts', false],
    ['apps/web/src/features/clients/api.test.ts', false],
    ['apps/web/src/shared/api.ts', false],
    ['apps/api/src/features/clients/api.ts', false],
  ])('%s が機能の API 関数のファイルかを %s と判定する', (filePath, expected) => {
    expect(isFeatureApiFile(filePath)).toBe(expected);
  });
});

describe('extractImportedApiCalls', () => {
  it('名前つきで import した関数の呼び出しだけを、kind をつけて返す', () => {
    const calls = extract({
      [API_FILE]: `
import { apiGet, apiMutation } from '@keel/ui';
export type Query = { q: string };
export const listClients = ({ q }: Query): Loaded => apiGet({ path: '/api/clients', query: { ...q }, schema });
export const updateClient = (body: Input): Request => (apiMutation({ 'method': 'PUT', "path": '/api/clients/{id}', params, body, schema }));
export const getClient = (id: string): Loaded => apiGet({ path: '/api/clients/{id}', params: { id }, schema });
`,
      [VIEW_FILE]:
        "import { listClients as list, type Query, updateClient } from '../api.ts'; import type { getClient } from '../api.ts';",
    })._unsafeUnwrap();

    expect(calls).toEqual([
      { method: 'GET', path: '/api/clients', kind: 'query' },
      { method: 'PUT', path: '/api/clients/{id}', kind: 'mutation' },
    ]);
  });

  it('type を付けずに import した型と、API 関数ではないモジュールの import は無視する', () => {
    const calls = extract({
      [API_FILE]: 'export type Query = { q: string }; export interface Input { name: string }',
      '/apps/web/src/features/clients/model.ts': 'export const target = 1;',
      [VIEW_FILE]:
        "import { Query, Input } from '../api.ts'; import { target } from '../model.ts'; import { Button } from '@keel/ui'; import '../api.ts';",
    })._unsafeUnwrap();

    expect(calls).toEqual([]);
  });

  it.each([
    ['type を export', 'export type target = ReturnType<typeof target>;'],
    ['type を export しない', 'type target = { readonly ok: boolean };'],
    ['interface を export', 'export interface target { readonly ok: boolean }'],
  ])('API 関数と同名の型があっても（%s）、呼び出しを読み飛ばさない', (_name, type) => {
    const calls = extract({
      [API_FILE]: `${API_IMPORT} ${type} export const target = () => apiGet({ path: '/api/clients', schema });`,
      [VIEW_FILE]: VIEW_IMPORT,
    })._unsafeUnwrap();

    expect(calls).toEqual([{ method: 'GET', path: '/api/clients', kind: 'query' }]);
  });

  it.each([
    ['export type target = number; export const target = 1;'],
    ['export type target = number; const target = 1; export { target };'],
    ['export type target = number; const other = 1; export { other as target };'],
    ["export type target = number; const other = 1; export { other as 'target' };"],
    ['export type target = number; export function target() { return 1; }'],
    ['export interface target { readonly ok: boolean } export class target {}'],
    ['type target = number; export const other = 1;'],
  ])(
    '読める形ではない値と同名の型・export していない型 %s は、読み飛ばさずエラーにする',
    (content) => {
      const result = extract({ [API_FILE]: content, [VIEW_FILE]: VIEW_IMPORT });

      expect(messageOf(result)).toContain('そのまま返す関数');
    },
  );

  it.each([
    ['type target = number; export { target };'],
    ['type target = number; export type { target };'],
    ['interface target { readonly ok: boolean } export { target };'],
  ])('後から export した型 %s も、型として無視する', (content) => {
    const calls = extract({ [API_FILE]: content, [VIEW_FILE]: VIEW_IMPORT })._unsafeUnwrap();

    expect(calls).toEqual([]);
  });

  it.each([
    ["const ui = await import('@keel/ui'); ui.apiGet({ path: '/api/clients', schema });"],
    ["const load = async () => (await import(('@keel/ui'))).apiGet({ path: '/api/clients' });"],
    ["const load = async () => (await import(`@keel/ui`)).apiGet({ path: '/api/clients' });"],
  ])(
    '@keel/ui を動的に import する %s は、画面でも API 関数のファイルでもエラーにする',
    (content) => {
      for (const file of [VIEW_FILE, API_FILE]) {
        const message = messageOf(extract({ [file]: content }, file));

        expect(message).toContain(file);
        expect(message).toContain('動的に import せず');
      }
    },
  );

  it('@keel/ui 以外の動的 import と、型としての import は問題にしない', () => {
    const view =
      "const page = import('../page.ts'); const other = import(name); type Ui = typeof import('@keel/ui');";

    expect(extract({ [VIEW_FILE]: view })._unsafeUnwrap()).toEqual([]);
  });

  it('type を付けて import した関数は、呼び出しに数えない', () => {
    const calls = extract({
      [API_FILE]: `${API_IMPORT} export const target = () => apiGet({ path: '/api/clients', schema }); export const other = 1;`,
      [VIEW_FILE]: "import { type other, type target } from '../api.ts';",
    })._unsafeUnwrap();

    expect(calls).toEqual([]);
  });

  it('API 関数のファイル自身は、読める形なら呼び出しを返さない', () => {
    const files = {
      [API_FILE]: `${API_IMPORT} type Get = typeof apiGet; const box = { apiGet: 1 }; export const target = () => apiGet({ path: '/api/clients', schema }); export const size = box.apiGet;`,
    };

    expect(extract(files, API_FILE)._unsafeUnwrap()).toEqual([]);
  });

  it.each([
    ["apiFetch('/clients')"],
    ["() => apiFetch('/clients')"],
    ["function () { return apiGet({ path: '/api/clients', schema }); }"],
    ["() => { return apiGet({ path: '/api/clients', schema }); }"],
    ["async () => apiGet({ path: '/api/clients', schema })"],
    ["() => apiGet({ path: '/api/clients', schema }).map(toRows)"],
    ["() => apiGet?.({ path: '/api/clients', schema })"],
    ["() => apiGet.call(null, { path: '/api/clients', schema })"],
    ['10'],
  ])('呼び出し 1 つを返す関数ではない API 関数 %s はエラーにする', (init) => {
    const message = messageOf(extractFunction(init));

    expect(message).toContain(API_FILE);
    expect(message).toContain('target');
    expect(message).toContain('そのまま返す関数');
  });

  it.each([
    ['() => apiGet()'],
    ['() => apiGet(request)'],
    ["() => apiGet({ path: '/api/clients' }, extra)"],
    ["() => apiGet({ path: '/api/clients', schema } as const)"],
    ["() => apiGet({ ...base, path: '/api/clients' })"],
    ["() => apiGet({ ['path']: '/api/clients' })"],
  ])('引数がその場のオブジェクトリテラルではない %s はエラーにする', (init) => {
    expect(messageOf(extractFunction(init))).toContain('オブジェクトリテラルを直接渡してください');
  });

  it.each([
    ['() => apiGet({ schema })'],
    ['() => apiGet({ path, schema })'],
    ['() => apiGet({ path: PATH, schema })'],
    ['() => apiGet({ path: `/api/clients`, schema })'],
    ["() => apiGet({ path: q ? '/api/clients' : '/api/home', schema })"],
    ["() => apiGet({ path: '/api/clients', path: '/api/home', schema })"],
    ["() => apiMutation({ path: '/api/clients', schema })"],
    ["() => apiMutation({ method, path: '/api/clients', schema })"],
    ["() => apiMutation({ method: id ? 'PUT' : 'POST', path: '/api/clients', schema })"],
  ])('path か method が文字列リテラルではない %s はエラーにする', (init) => {
    expect(messageOf(extractFunction(init))).toContain('文字列リテラルにしてください');
  });

  it('HTTP メソッドではない method はエラーにする', () => {
    const message = messageOf(
      extractFunction("() => apiMutation({ method: 'SAVE', path: '/api/clients', schema })"),
    );

    expect(message).toContain(API_FILE);
  });

  it('export していない関数と let の関数を import するとエラーにする', () => {
    const files = (declaration: string) => ({
      [API_FILE]: `${API_IMPORT} ${declaration} target = () => apiGet({ path: '/api/clients', schema });`,
      [VIEW_FILE]: VIEW_IMPORT,
    });

    expect(messageOf(extract(files('const')))).toContain('そのまま返す関数');
    expect(messageOf(extract(files('export let')))).toContain('そのまま返す関数');
  });

  it('@keel/ui 以外の apiGet を呼ぶ API 関数はエラーにする', () => {
    const result = extract({
      [API_FILE]:
        "import { apiGet } from './local.ts'; export const target = () => apiGet({ path: '/api/clients' });",
      [VIEW_FILE]: VIEW_IMPORT,
    });

    expect(messageOf(result)).toContain('そのまま返す関数');
  });

  it.each([
    ["import * as api from '../api.ts';"],
    ["import api from '../api.ts';"],
    ["export { target } from '../api.ts';"],
    ["export * from '../api.ts';"],
    ["import * as ui from '@keel/ui';"],
    ["import { apiGet as get } from '@keel/ui';"],
    ["export { apiGet } from '@keel/ui';"],
    ["export * from '@keel/ui';"],
    ["import { apiGet } from '@keel/ui'; const load = () => apiGet({ path: '/api/clients' });"],
    ["import { apiMutation } from '@keel/ui'; const send = apiMutation;"],
    ["import { apiMutation } from '@keel/ui'; const box = { apiMutation };"],
  ])('どの API を呼ぶかを追えない %s は、そのファイルのエラーにする', (view) => {
    const result = extract({
      [API_FILE]: `${API_IMPORT} export const target = () => apiGet({ path: '/api/clients', schema });`,
      [VIEW_FILE]: view,
    });

    expect(messageOf(result)).toContain(VIEW_FILE);
  });

  it.each([
    ["const load = () => apiGet({ path: '/api/clients', schema });"],
    ['const get = apiGet;'],
    [
      "export const target = () => apiGet({ path: '/api/clients', query: apiGet({ path: '/api/a' }) });",
    ],
  ])('API 関数のファイルの中でも、読める形の外の呼び出し %s はエラーにする', (content) => {
    const result = extract({ [API_FILE]: `${API_IMPORT} ${content}` }, API_FILE);

    expect(messageOf(result)).toContain('そのまま返す関数の中だけで呼んでください');
  });

  it('import 先を解決できないエラーを、そのまま返す', () => {
    const project = newTsProject();
    const error = newInvalidArgumentError('解決できません');
    const result = extractImportedApiCalls({
      sourceFile: project.createSourceFile(VIEW_FILE, VIEW_IMPORT),
      filePath: VIEW_FILE,
      resolveApiFile: () => err(error),
    });

    expect(result._unsafeUnwrapErr()).toBe(error);
  });
});
