import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

const COMPILE_TIMEOUT_MS = 60_000;

const packageRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const snippetDirectory = `${packageRoot}/tx-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const FIXTURE = `
import {
  createScopedReader,
  createScopedRepo,
  keelTable,
  type AuthContext,
  type KeelDatabase,
  type RoTxContext,
  type RwTxContext,
} from '@keel/runtime';
import type { RecordId } from '@keel/runtime/record-id';
import { text } from 'drizzle-orm/pg-core';

export type Role = 'admin' | 'viewer';
export type Ctx = AuthContext<Role>;

export const clientsTable = keelTable('clients', {
  companyName: text('company_name').notNull(),
});
export const input = { companyName: 'A' };

export const repository = {
  findById: (tx: RoTxContext<Role>, id: RecordId<'clients'>) => createScopedReader(tx, clientsTable).findById(id),
  create: (tx: RwTxContext<Role>, values: typeof input) => createScopedRepo(tx, clientsTable).insert(values),
  lock: (tx: RwTxContext<Role>, id: RecordId<'clients'>) => createScopedRepo(tx, clientsTable).lockById(id),
};
export type Container = { readonly db: KeelDatabase; readonly repository: typeof repository };

export const getClient = (c: Container, ctx: Ctx, id: RecordId<'clients'>) =>
  c.db.readOnlyTransaction(ctx, (tx) => c.repository.findById(tx, id));
`;

const PRELUDE = `
import { createKeelDatabase, createScopedReader, createScopedRepo, type AuthClaims, type RoTxContext, type RwTxContext } from '@keel/runtime';
import type { RecordId } from '@keel/runtime/record-id';
import { drizzle } from 'drizzle-orm/pglite';
import { okAsync } from 'neverthrow';
import { clientsTable, getClient, input, type Container, type Ctx, type Role } from './fixture.ts';
declare const c: Container;
declare const ctx: Ctx;
declare const id: RecordId<'clients'>;
declare const ro: RoTxContext<Role>;
declare const rw: RwTxContext<Role>;
`;

const VALID: Readonly<Record<string, string>> = {
  読み取り専用トランザクション内の読み取り: 'getClient(c, ctx, id);',
  読み書きトランザクション内のロックと書き込みと読み取り: `
    c.db.readWriteTransaction(ctx, (tx) =>
      c.repository.lock(tx, id)
        .andThen(() => c.repository.create(tx, input))
        .andThen(() => c.repository.findById(tx, id)));`,
  複製した読み書きコンテキストでの書き込み:
    'c.db.readWriteTransaction(ctx, (tx) => c.repository.create({ ...tx }, input));',
  認証情報だけを読む関数への受け渡し: 'const claims: AuthClaims = rw;',
  時計を渡したデータベースの作成: 'createKeelDatabase(drizzle.mock(), { now: () => new Date(0) });',
};

const NOT_ASSIGNABLE = 2345;

const MISUSES: readonly (readonly [string, string, number, string])[] = [
  [
    'トランザクション外の読み取り',
    'c.repository.findById(ctx, id);',
    NOT_ASSIGNABLE,
    "'RoTxContext<Role>'",
  ],
  [
    'トランザクション外の書き込み',
    'c.repository.create(ctx, input);',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    'トランザクション外の lockById',
    'c.repository.lock(ctx, id);',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    '読み取り専用トランザクション内の書き込み',
    'c.db.readOnlyTransaction(ctx, (tx) => c.repository.create(tx, input));',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    '読み取り専用トランザクション内の lockById',
    'c.db.readOnlyTransaction(ctx, (tx) => c.repository.lock(tx, id));',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    'コールバック内で外側の ctx を使う読み取り',
    'c.db.readOnlyTransaction(ctx, () => c.repository.findById(ctx, id));',
    NOT_ASSIGNABLE,
    "'RoTxContext<Role>'",
  ],
  [
    'コールバック内で外側の ctx を使う書き込み',
    'c.db.readWriteTransaction(ctx, (tx) => c.repository.create(tx, input).andThen(() => c.repository.create(ctx, input)));',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    'トランザクションの直接のネスト',
    'c.db.readWriteTransaction(ctx, (tx) => c.db.readOnlyTransaction(tx, () => okAsync(1)));',
    NOT_ASSIGNABLE,
    "'AuthContext<Role>'",
  ],
  [
    '自分でトランザクションを張るユースケースを内側から呼ぶネスト',
    'c.db.readWriteTransaction(ctx, (tx) => getClient(c, tx, id));',
    NOT_ASSIGNABLE,
    "'Ctx'",
  ],
  [
    '複製した tx でのネスト',
    'c.db.readWriteTransaction(ctx, (tx) => c.db.readWriteTransaction({ ...tx }, () => okAsync(1)));',
    NOT_ASSIGNABLE,
    "'AuthContext<Role>'",
  ],
  [
    'フィールドから組み立て直した ctx での書き込み',
    'c.db.readWriteTransaction(ctx, (tx) => c.repository.create({ tenantId: tx.tenantId, userId: tx.userId, role: tx.role }, input));',
    NOT_ASSIGNABLE,
    "'RwTxContext<Role>'",
  ],
  [
    '文字列キーで捏造した tx での書き込み',
    'c.repository.create({ ...ctx, tx: {} }, input);',
    2353,
    "'RwTxContext<Role>'",
  ],
  [
    '読み取り用リポジトリでの書き込み',
    'createScopedReader(ro, clientsTable).insert(input);',
    2339,
    "'insert' does not exist",
  ],
  [
    '読み取り専用コンテキストからの書き込み用リポジトリの作成',
    'createScopedRepo(ro, clientsTable);',
    NOT_ASSIGNABLE,
    "'RwTxContext",
  ],
  [
    'now を省略したデータベースの作成',
    'createKeelDatabase(drizzle.mock());',
    2554,
    'Expected 2 arguments, but got 1',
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

describe('公開した型定義（.d.ts）を使う側での、トランザクションの誤用', () => {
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
        [snippetPath('fixture'), FIXTURE],
        ...snippets.map(([name, code]): readonly [string, string] => [
          snippetPath(name),
          `${PRELUDE}${code}\n`,
        ]),
      ]),
      { ...config.options, rootDir: packageRoot, noEmit: true, emitDeclarationOnly: false },
    );
    for (const name of ['fixture', ...snippets.map(([snippet]) => snippet)]) {
      messages.set(
        name,
        diagnostics
          .filter(({ file }) => file === undefined || file.fileName === snippetPath(name))
          .map(
            ({ code, messageText }) =>
              `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`,
          ),
      );
    }
  }, COMPILE_TIMEOUT_MS);

  it.each(['fixture', ...Object.keys(VALID)])('正しい使い方はコンパイルできる: %s', (name) => {
    expect(messages.get(name)).toEqual([]);
  });

  it.each(MISUSES)('コンパイルエラーになる: %s', (name, _code, errorCode, expected) => {
    expect(messages.get(name)).toEqual([expect.stringMatching(`^TS${errorCode}: `)]);
    expect(messages.get(name)?.[0]).toContain(expected);
  });
});
