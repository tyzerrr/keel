import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import * as archiveModule from './archive.ts';
import * as rootModule from './index.ts';

const COMPILE_TIMEOUT_MS = 60_000;

describe('アーカイブの口の公開範囲', () => {
  it('@keel/runtime/archive の値の export は createScopedArchiveReader だけである', () => {
    expect(Object.keys(archiveModule)).toEqual(['createScopedArchiveReader']);
  });

  it('ルートの @keel/runtime からは出さない', () => {
    expect(Object.keys(rootModule).filter((name) => /archive/i.test(name))).toEqual([]);
  });
});

const packageRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const snippetDirectory = `${packageRoot}/archive-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const PRELUDE = `
import { type AuthContext, buildPaginatedResponse, createScopedReader, createScopedRepo, type KeelReadOnlyDatabase, keelTable, type PaginationQuery, type RoTxContext, type RwTxContext, type ScopedReader, type ScopedRecordId, type ScopedRepoRow, type TotalCount } from '@keel/runtime';
import { createScopedArchiveReader, type ScopedArchiveRow } from '@keel/runtime/archive';
import { text } from 'drizzle-orm/pg-core';
const clientsTable = keelTable('clients', { companyName: text('company_name').notNull() });
type Row = ScopedRepoRow<typeof clientsTable>;
type Entry = ScopedArchiveRow<typeof clientsTable>;
type Reader = ScopedReader<ScopedRecordId<typeof clientsTable>, Row>;
declare const hydrate: (row: Row) => string;
declare const nameOnly: (row: { readonly companyName: string }) => string;
declare const ro: RoTxContext;
declare const rw: RwTxContext;
declare const readOnlyDb: KeelReadOnlyDatabase;
declare const auth: AuthContext;
declare const entry: Entry;
declare const entries: readonly Entry[];
declare const pagination: PaginationQuery;
declare const total: TotalCount;
`;

const VALID: Readonly<Record<string, string>> = {
  'kind で分けて DTO に変換し、ページの応答を組み立てる': `
    const toDto = (item: Entry) => item.kind === 'active'
      ? { id: item.row.id, companyName: item.row.companyName, isDeleted: false }
      : { id: item.deletedRow.id, companyName: item.deletedRow.companyName, isDeleted: true };
    createScopedArchiveReader(ro, clientsTable)
      .findPageWithDeleted({ pagination })
      .map((page) => buildPaginatedResponse({ items: page.map(toDto), total, query: pagination }));`,
  有効と分かった行を通常の行の関数に渡す: "if (entry.kind === 'active') { hydrate(entry.row); }",
  一部の項目だけを受け取る関数に渡す:
    "nameOnly(entry.kind === 'active' ? entry.row : entry.deletedRow);",
  '`{ ...deletedRow, deletedAt }` と組み直して通常の行の関数に渡す':
    "if (entry.kind === 'deleted') { hydrate({ ...entry.deletedRow, deletedAt: entry.deletedAt }); }",
  読み書きトランザクションで開く: 'createScopedArchiveReader(rw, clientsTable).countWithDeleted();',
};

const NOT_ASSIGNABLE_ARGUMENT = 2345;
const NOT_ASSIGNABLE = 2322;
const NO_PROPERTY = 2339;

const MISUSES: readonly (readonly [string, string, number, string])[] = [
  ['共用体の要素を通常の行の関数に渡す', 'hydrate(entry);', NOT_ASSIGNABLE_ARGUMENT, 'companyName'],
  ['kind を見ずに .row を読む', 'entries.map((item) => item.row);', NO_PROPERTY, "Property 'row'"],
  [
    'deletedRow を通常の行の関数に渡す',
    "if (entry.kind === 'deleted') { hydrate(entry.deletedRow); }",
    NOT_ASSIGNABLE_ARGUMENT,
    'deletedAt',
  ],
  [
    '共用体の配列を通常の行の配列に代入する',
    'const rows: readonly Row[] = entries;',
    NOT_ASSIGNABLE,
    'readonly',
  ],
  [
    'ScopedReader として渡す',
    'const reader: Reader = createScopedArchiveReader(ro, clientsTable);',
    2739,
    'findById, findPage, findAllBounded, count',
  ],
  [
    "Pick<ScopedReader, 'count'> として渡す",
    "const counter: Pick<Reader, 'count'> = createScopedArchiveReader(ro, clientsTable);",
    2741,
    "'count'",
  ],
  [
    '書き込みの口から削除済みを読む',
    'createScopedRepo(rw, clientsTable).findPageWithDeleted;',
    NO_PROPERTY,
    "'findPageWithDeleted'",
  ],
  [
    '通常の読む口から削除済みを読む',
    'createScopedReader(ro, clientsTable).findByIdWithDeleted;',
    NO_PROPERTY,
    "'findByIdWithDeleted'",
  ],
  [
    'アーカイブの口で論理削除する',
    'createScopedArchiveReader(rw, clientsTable).softDelete;',
    NO_PROPERTY,
    "'softDelete'",
  ],
  [
    'ページの指定なしで読む',
    'createScopedArchiveReader(ro, clientsTable).findPageWithDeleted({});',
    NOT_ASSIGNABLE_ARGUMENT,
    "'pagination'",
  ],
  [
    'tx の代わりに読み取り専用のデータベースを渡す',
    'createScopedArchiveReader(readOnlyDb, clientsTable);',
    NOT_ASSIGNABLE_ARGUMENT,
    "'RoTxContext'",
  ],
  [
    'tx の代わりに認証の文脈を渡す',
    'createScopedArchiveReader(auth, clientsTable);',
    NOT_ASSIGNABLE_ARGUMENT,
    "'RoTxContext'",
  ],
  [
    'tx の代わりに空のオブジェクトを渡す',
    'createScopedArchiveReader({}, clientsTable);',
    NOT_ASSIGNABLE_ARGUMENT,
    "'RoTxContext'",
  ],
  [
    'tx の代わりに tenantId だけを持つオブジェクトを渡す',
    'createScopedArchiveReader({ tenantId: auth.tenantId }, clientsTable);',
    NOT_ASSIGNABLE_ARGUMENT,
    "'RoTxContext'",
  ],
  [
    'ルートのモジュールから import する',
    "import { createScopedArchiveReader as fromRoot } from '@keel/runtime'; fromRoot;",
    2724,
    "'createScopedArchiveReader'",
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
  ts.createProgram(fileNames, options).emit(undefined, (fileName, declaration) => {
    declarations.set(fileName, declaration);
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
        const source = virtualFiles.get(fileName);
        return source === undefined
          ? host.getSourceFile(fileName, languageVersion)
          : ts.createSourceFile(fileName, source, languageVersion);
      },
    },
  );
  return ts.getPreEmitDiagnostics(program);
};

describe('公開した型定義（.d.ts）を使う側での、アーカイブの口の誤用', () => {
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
        ...snippets.map(([name, code]): readonly [string, string] => [
          snippetPath(name),
          `${PRELUDE}${code}\n`,
        ]),
      ]),
      { ...config.options, rootDir: packageRoot, noEmit: true, emitDeclarationOnly: false },
    );
    for (const name of snippets.map(([snippet]) => snippet)) {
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

  it.each(Object.keys(VALID))('正しい使い方はコンパイルできる: %s', (name) => {
    expect(messages.get(name)).toEqual([]);
  });

  it.each(MISUSES)('コンパイルエラーになる: %s', (name, _code, errorCode, expected) => {
    expect(messages.get(name)).toEqual([expect.stringMatching(`^TS${errorCode}: `)]);
    expect(messages.get(name)?.[0]).toContain(expected);
  });
});
