import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

const COMPILE_TIMEOUT_MS = 60_000;

const packageRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const snippetDirectory = `${packageRoot}/keel-table-ref-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const PRELUDE = `
import {
  keelIdempotencyColumns,
  keelTable,
  optionalTenantRef,
  optionalTenantSelfRef,
  tenantRef,
  type AnyTableRecordId,
  type OptionalTenantRefColumnBuilder,
  type OptionalTenantSelfRefColumnBuilder,
  type RecordId,
  type TenantId,
  type TenantRefColumnBuilder,
  type UserId,
} from '@keel/runtime';
import { customType, integer, jsonb, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { z } from 'zod';
const ClientNameSchema = z.string().brand<'ClientName'>();
type ClientName = z.infer<typeof ClientNameSchema>;
type UntypedRecordId = string & z.BRAND<'RecordId'> & z.BRAND<'TableRecordId'>;
export const clients = keelTable('clients', { name: text('name').notNull().$type<ClientName>() });
export declare const flag: boolean;
`;

const VALID: Readonly<Record<string, string>> = {
  tenantRef: "export const t = keelTable('items', { clientId: tenantRef(clients, 'client_id') });",
  optionalTenantRef:
    "export const t = keelTable('items', { clientId: optionalTenantRef(clients, 'client_id') });",
  optionalTenantSelfRef:
    "export const t = keelTable('categories', { parentId: optionalTenantSelfRef('categories', 'parent_id') });",
  変数に取り出した参照カラムの定義: `
    export const columns = {
      clientId: tenantRef(clients, 'client_id'),
      ownerId: optionalTenantRef(clients, 'owner_id'),
      parentId: optionalTenantSelfRef('items', 'parent_id'),
    };
    export const t = keelTable('items', columns);
    export const clientId: RecordId<'clients'> = t.$inferSelect.clientId;
    export const ownerId: RecordId<'clients'> | null = t.$inferSelect.ownerId;
    export const parentId: RecordId<'items'> | null = t.$inferSelect.parentId;`,
  必須と任意の参照を条件で選ぶ定義:
    "export const t = keelTable('items', { clientId: flag ? tenantRef(clients, 'client_id') : optionalTenantRef(clients, 'client_id') });",
  RecordIdではないブランド文字列: `
    export const t = keelTable('items', {
      name: text('name').notNull().$type<ClientName>(),
      sourceTenant: text('source_tenant').notNull().$type<TenantId>(),
      createdBy: text('created_by').$type<UserId>(),
    });`,
  型を付けないuuid:
    "export const t = keelTable('items', { externalToken: uuid('external_token') });",
  一般のカラム: `
    export const t = keelTable('items', {
      status: text('status', { enum: ['open', 'closed'] }).notNull(),
      total: integer('total').notNull().default(0),
      payload: jsonb('payload').$type<{ readonly note: string }>(),
      raw: jsonb('raw'),
    });`,
  冪等キーのカラム: "export const t = keelTable('items', keelIdempotencyColumns());",
};

const REFERENCE_COLUMNS: Readonly<Record<string, string>> = {
  'NOT NULL の uuid': "uuid('client_id').notNull().$type<RecordId<'clients'>>()",
  'NULL を許す uuid': "uuid('client_id').$type<RecordId<'clients'>>()",
  '$type の後に notNull を付けた uuid': "uuid('client_id').$type<RecordId<'clients'>>().notNull()",
  'NOT NULL の text': "text('client_id').notNull().$type<RecordId<'clients'>>()",
  varchar: "varchar('client_id').$type<RecordId<'clients'>>()",
  '列名を省いた uuid': "uuid().$type<RecordId<'clients'>>()",
  'null を含む型': "uuid('client_id').$type<RecordId<'clients'> | null>()",
  '複数テーブルの ID のユニオン': "uuid('client_id').$type<RecordId<'clients' | 'invoices'>>()",
  'RecordId と別の型のユニオン': "text('client_id').$type<RecordId<'clients'> | 'none'>()",
  'RecordId<string>': "uuid('client_id').$type<RecordId<string>>()",
  AnyTableRecordId: "uuid('client_id').$type<AnyTableRecordId>()",
  'テーブル名を持たない RecordId': "uuid('client_id').$type<UntypedRecordId>()",
  'さらにブランドを重ねた RecordId':
    "uuid('client_id').$type<RecordId<'clients'> & z.BRAND<'Primary'>>()",
  'customType の data':
    "customType<{ data: RecordId<'clients'> }>({ dataType: () => 'uuid' })('client_id')",
  '定義中のテーブル自身の ID': "uuid('client_id').$type<RecordId<'items'>>()",
  '単一列の外部キーを付けた uuid':
    "uuid('client_id').$type<RecordId<'clients'>>().references(() => clients.id)",
  'tenantRef と素のカラムを条件で選ぶ定義':
    "flag ? tenantRef(clients, 'client_id') : uuid('client_id').notNull().$type<RecordId<'clients'>>()",
  素のカラムと別の型のカラムを条件で選ぶ定義:
    "flag ? uuid('client_id').$type<RecordId<'clients'>>() : text('client_id')",
};

const GUARD_MESSAGE =
  'RecordId 型の参照カラムには uuid(...).$type<RecordId<...>>() ではなく tenantRef / optionalTenantRef / optionalTenantSelfRef を使ってください: clientId';

const FORGED_BUILDERS: Readonly<Record<string, string>> = {
  'tenantRef の戻り値の型を注釈した素のカラム':
    "export const c: TenantRefColumnBuilder<typeof clients, 'client_id'> = uuid('client_id').notNull().$type<RecordId<'clients'>>();",
  'optionalTenantRef の戻り値の型を注釈した素のカラム':
    "export const c: OptionalTenantRefColumnBuilder<typeof clients, 'client_id'> = uuid('client_id').$type<RecordId<'clients'>>();",
  'optionalTenantSelfRef の戻り値の型を注釈した素のカラム':
    "export const c: OptionalTenantSelfRefColumnBuilder<'items', 'parent_id'> = uuid('parent_id').$type<RecordId<'items'>>();",
};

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
  return ts.getPreEmitDiagnostics(
    ts.createProgram(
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
    ),
  );
};

describe('公開した型定義（.d.ts）を使う側での、参照カラムの誤用', () => {
  const messages = new Map<string, readonly string[]>();

  beforeAll(() => {
    const config = readBuildConfig();
    const snippets = [
      ...Object.entries(VALID),
      ...Object.entries(REFERENCE_COLUMNS).map(([name, column]): readonly [string, string] => [
        name,
        `export const t = keelTable('items', { clientId: ${column} });`,
      ]),
      ...Object.entries(FORGED_BUILDERS),
    ];
    const diagnostics = listDiagnostics(
      new Map([
        ...emitDeclarations(config),
        ...snippets.map(([, code], index): readonly [string, string] => [
          snippetPath(`case-${index}`),
          `${PRELUDE}${code}\n`,
        ]),
      ]),
      {
        ...config.options,
        rootDir: packageRoot,
        declaration: true,
        noEmit: true,
        emitDeclarationOnly: false,
      },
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

  it.each(Object.keys(REFERENCE_COLUMNS))(
    'tenantRef 系を通らない RecordId 型のカラムは、代わりの書き方を示すコンパイルエラーになる: %s',
    (name) => {
      expect(messages.get(name)).toEqual([expect.stringContaining(GUARD_MESSAGE)]);
    },
  );

  it.each(Object.keys(FORGED_BUILDERS))(
    '参照カラムのビルダー型は、型注釈だけでは作れない: %s',
    (name) => {
      expect(messages.get(name)).toEqual([expect.stringMatching(/^TS2322: /)]);
    },
  );
});
