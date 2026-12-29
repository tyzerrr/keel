import { resolve } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import type { ApiError } from './api-error.type.ts';
import { apiGet } from './api-request.ts';
import type { ApiPathParamName, StaticApiPath } from './api-request.type.ts';

const COMPILE_TIMEOUT_MS = 60_000;

const ClientSchema = z.object({ id: z.string(), companyName: z.string() }).strict().readonly();
type Client = z.infer<typeof ClientSchema>;

const CLIENT: Client = { id: 'c-1', companyName: '株式会社サンプル' };

const stubFetch = (respond: () => Promise<Response>) => {
  const fetchMock = vi.fn<typeof fetch>(respond);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const stubJson = (body: unknown, status = 200) =>
  stubFetch(async () => new Response(JSON.stringify(body), { status }));

const readSentUrl = (fetchMock: ReturnType<typeof stubFetch>): string =>
  String(fetchMock.mock.lastCall?.[0]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiGet', () => {
  it('GET を同一オリジンの Cookie 付きで送り、検証した応答を返す', async () => {
    const fetchMock = stubJson(CLIENT);

    const result = await apiGet({
      path: '/api/clients/{id}',
      params: { id: 'c-1' },
      schema: ClientSchema,
    });

    expectTypeOf(result._unsafeUnwrap()).toEqualTypeOf<Client>();
    expect(result._unsafeUnwrap()).toEqual(CLIENT);
    expect(fetchMock.mock.calls).toEqual([
      ['/api/clients/c-1', { method: 'GET', credentials: 'same-origin' }],
    ]);
  });

  it('クエリは値のあるものだけを渡した順に付け、配列は同じ名前で繰り返す', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({
      path: '/api/clients',
      query: {
        page: 1,
        q: '検索 & 語',
        archived: false,
        sort: undefined,
        tag: ['a', 'b'],
        none: [],
      },
      schema: ClientSchema,
    });

    expect(readSentUrl(fetchMock)).toBe(
      '/api/clients?page=1&q=%E6%A4%9C%E7%B4%A2+%26+%E8%AA%9E&archived=false&tag=a&tag=b',
    );
  });

  it('値のあるクエリが 1 つもなければ ? を付けない', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({ path: '/api/me', query: { q: undefined }, schema: ClientSchema });

    expect(readSentUrl(fetchMock)).toBe('/api/me');
  });

  it('パスパラメータを区切り文字ごとにエンコードして、書かれた位置へ入れる', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({
      path: '/api/clients/{clientId}/files/{name}.csv',
      params: { name: '$&/請求?#', clientId: 7 },
      schema: ClientSchema,
    });

    expect(readSentUrl(fetchMock)).toBe(
      '/api/clients/7/files/%24%26%2F%E8%AB%8B%E6%B1%82%3F%23.csv',
    );
  });

  it.each([
    ['空文字', ''],
    ['1 つ上の階層', '..'],
    ['同じ階層', '.'],
    ['エンコードできない文字', '\ud800'],
  ])('別のパスへ届くパラメータ（%s）は送信せずに失敗にする', async (_label, id) => {
    const fetchMock = stubJson(CLIENT);

    const result = await apiGet({
      path: '/api/clients/{id}',
      params: { id },
      schema: ClientSchema,
    });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'NetworkError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['/api/clients/{}', '/api/clients/{a{b}', '/api/clients/{id', '/api/clients/id}'])(
    '型を迂回して渡されたかっこの崩れたパス（%s）は、送信できないパラメータと同じ失敗にする',
    async (path) => {
      const fetchMock = stubJson(CLIENT);
      const params = { '': 'c-1', b: 'c-1' };

      const result = await apiGet({
        path: z.custom<'/api/clients/{b}'>().parse(path),
        params,
        schema: ClientSchema,
      });
      const unsendable = await apiGet({
        path: '/api/clients/{id}',
        params: { id: '' },
        schema: ClientSchema,
      });

      expect(result._unsafeUnwrapErr()).toEqual(unsendable._unsafeUnwrapErr());
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('スキーマに合わない応答を UnexpectedResponse にする', async () => {
    stubJson({ id: 'c-1' });

    const result = await apiGet({ path: '/api/me', schema: ClientSchema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it('API のエラー応答を、項目別エラーを含む ApiError にする', async () => {
    const error = {
      code: 'INVALID_ARGUMENT',
      message: '入力内容に誤りがあります',
      fieldErrors: [{ field: 'q', message: '200 文字以内で入力してください' }],
      retryable: false,
    };
    stubJson({ error }, 400);

    const result = await apiGet({ path: '/api/clients', schema: ClientSchema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'ApiError', status: 400, ...error });
  });

  it('通信できなければ NetworkError にする', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));

    const result = await apiGet({ path: '/api/me', schema: ClientSchema });

    expectTypeOf(result._unsafeUnwrapErr()).toEqualTypeOf<ApiError>();
    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'NetworkError' });
  });
});

describe('パスの型', () => {
  it('{名前} をすべて取り出す', () => {
    expectTypeOf<ApiPathParamName<'/api/clients'>>().toBeNever();
    expectTypeOf<ApiPathParamName<'/api/clients/{clientId}/files/{name}.csv'>>().toEqualTypeOf<
      'clientId' | 'name'
    >();
  });

  it('静的に決まらないパスと、クエリやかっこの崩れを含むパスを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/clients/{id}'>>().toEqualTypeOf<'/api/clients/{id}'>();
    expectTypeOf<StaticApiPath<string>>().toBeNever();
    expectTypeOf<StaticApiPath<`/api/clients/${string}`>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients?page=1'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients#top'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{id'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/id}'>>().toBeNever();
  });

  it('空の名前と、予約文字や / を含む名前のプレースホルダを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/clients/{}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a{b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a{b}/{b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a?b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a#b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a/b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{id}/files/{}'>>().toBeNever();
  });

  it('複数のパスのユニオンを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b?page=1'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | `/api/b/${string}`>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b/{id'>>().toBeNever();
  });
});

const packageRoot = resolve(import.meta.dirname, '..');
const snippetDirectory = `${packageRoot}/api-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const PRELUDE = `
import { apiGet } from '@keel/ui';
import { z } from 'zod';
const ClientSchema = z.object({ id: z.string().brand<'ClientId'>() }).strict().readonly();
type Client = z.infer<typeof ClientSchema>;
declare const id: Client['id'];
declare const text: string;
declare const query: { readonly page: number; readonly q: string | undefined };
`;

const VALID: Readonly<Record<string, string>> = {
  'パラメータのない GET': "apiGet({ path: '/api/clients', schema: ClientSchema });",
  'Newtype のパラメータとクエリを渡す GET':
    "apiGet({ path: '/api/clients/{id}', params: { id }, query, schema: ClientSchema });",
};

const NOT_ASSIGNABLE = 2322;
const NOT_ASSIGNABLE_ARGUMENT = 2345;
const UNKNOWN_PROPERTY = 2353;

const MISUSES: readonly (readonly [string, string, number, string])[] = [
  [
    'GET に更新系のメソッドを渡す',
    "apiGet({ path: '/api/clients', schema: ClientSchema, method: 'POST' });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'GET に本文を渡す',
    "apiGet({ path: '/api/clients', schema: ClientSchema, body: { id } });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'パスパラメータを渡し忘れる',
    "apiGet({ path: '/api/clients/{id}', schema: ClientSchema });",
    NOT_ASSIGNABLE_ARGUMENT,
    "'params' is missing",
  ],
  [
    'パスパラメータの名前を間違える',
    "apiGet({ path: '/api/clients/{id}', params: { clientId: id }, schema: ClientSchema });",
    UNKNOWN_PROPERTY,
    "'clientId'",
  ],
  [
    'パスにないパラメータを足す',
    "apiGet({ path: '/api/clients/{id}', params: { id, page: 1 }, schema: ClientSchema });",
    UNKNOWN_PROPERTY,
    "'page'",
  ],
  [
    'パラメータのないパスに params を渡す',
    "apiGet({ path: '/api/clients', params: { id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'テンプレート文字列でパスを組み立てる',
    'apiGet({ path: `/api/clients/${id}`, schema: ClientSchema });',
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'クエリをパスに直接書く',
    "apiGet({ path: '/api/clients?page=1', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式で 2 つのパスから選ぶ',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でクエリをパスに書く',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b?page=1', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でテンプレート文字列を使う',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : `/api/b/${id}`, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でかっこを閉じ忘れる',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b/{id', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前を書かない',
    "apiGet({ path: '/api/clients/{}', params: { '': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に { を入れる',
    "apiGet({ path: '/api/clients/{a{b}', params: { 'a{b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に ? を入れる',
    "apiGet({ path: '/api/clients/{a?b}', params: { 'a?b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に / を入れる',
    "apiGet({ path: '/api/clients/{a/b}', params: { 'a/b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '/api/ の外へ送る',
    "apiGet({ path: '//example.com/clients', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'string 型の変数をパスに渡す',
    'apiGet({ path: text, schema: ClientSchema });',
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'オブジェクトをクエリに渡す',
    "apiGet({ path: '/api/clients', query: { createdAfter: new Date(0) }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'Date'",
  ],
  [
    '応答のスキーマを省略する',
    "apiGet({ path: '/api/clients' });",
    NOT_ASSIGNABLE_ARGUMENT,
    "'schema' is missing",
  ],
];

const readBuildConfig = (): ts.ParsedCommandLine => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    `${packageRoot}/tsconfig.build.json`,
    { emitDeclarationOnly: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  if (parsed === undefined) {
    throw new Error('tsconfig.build.json を読めませんでした');
  }
  return parsed;
};

const emitDeclarations = ({
  fileNames,
  options,
}: ts.ParsedCommandLine): ReadonlyMap<string, string> => {
  const declarations = new Map<string, string>();
  ts.createProgram(fileNames, options).emit(undefined, (fileName, text) => {
    declarations.set(fileName, text);
  });
  return declarations;
};

const listDiagnostics = (
  virtualFiles: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
): readonly ts.Diagnostic[] => {
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram(
    [...virtualFiles.keys()].filter((fileName) => fileName.startsWith(snippetDirectory)),
    options,
    {
      ...host,
      fileExists: (fileName) => virtualFiles.has(fileName) || host.fileExists(fileName),
      readFile: (fileName) => virtualFiles.get(fileName) ?? host.readFile(fileName),
      directoryExists: undefined,
      getSourceFile: (fileName, languageVersion) => {
        const text = virtualFiles.get(fileName);
        return text === undefined
          ? host.getSourceFile(fileName, languageVersion)
          : ts.createSourceFile(fileName, text, languageVersion);
      },
    },
  );
  return ts.getPreEmitDiagnostics(program);
};

describe('公開した型定義（.d.ts）を使う側での、API 呼び出しの誤用', () => {
  const messages = new Map<string, readonly string[]>();

  beforeAll(() => {
    const config = readBuildConfig();
    const snippets = [
      ...Object.entries(VALID),
      ...MISUSES.map(([name, code]): readonly [string, string] => [name, code]),
    ];
    const diagnostics = listDiagnostics(
      new Map([
        ...emitDeclarations(config),
        ...snippets.map(([, code], index): readonly [string, string] => [
          snippetPath(`case-${index}`),
          `${PRELUDE}${code}\n`,
        ]),
      ]),
      { ...config.options, rootDir: packageRoot, noEmit: true, emitDeclarationOnly: false },
    );
    for (const [index, [name]] of snippets.entries()) {
      messages.set(
        name,
        diagnostics
          .filter(
            ({ file }) => file === undefined || file.fileName === snippetPath(`case-${index}`),
          )
          .map(
            ({ code, messageText }) =>
              `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`,
          ),
      );
    }
  }, COMPILE_TIMEOUT_MS);

  it.each(Object.keys(VALID))('正しい使い方はコンパイルできる: %s', (name) => {
    expect(messages.get(name)).toEqual([]);
  });

  it.each(MISUSES)('コンパイルエラーになる: %s', (name, _code, errorCode, expected) => {
    expect(messages.get(name)).toEqual([expect.stringMatching(`^TS${errorCode}: `)]);
    expect(messages.get(name)?.[0]).toContain(expected);
  });
});
