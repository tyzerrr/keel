import type {
  $Type,
  BuildColumns,
  BuildExtraConfigColumns,
  ColumnBaseConfig,
  ColumnDataType,
  HasDefault,
  IsPrimaryKey,
  NotNull,
} from 'drizzle-orm';
import type {
  PgColumn,
  PgColumnBuilderBase,
  PgIntegerBuilderInitial,
  PgTable,
  PgTableExtraConfigValue,
  PgTableWithColumns,
  PgTextBuilderInitial,
  PgTimestampBuilderInitial,
  PgUUIDBuilderInitial,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { TenantId } from './auth-context.type.ts';
import type {
  IdempotencyKey,
  IdempotencyRecordStatus,
  IdempotencyRequestHash,
  IdempotencyResponseBody,
  IdempotencyScope,
  IdempotencyStatusCode,
} from './idempotency.type.ts';
import type { AnyTableRecordId, RecordId, RecordVersion } from './record-id.type.ts';

export { RecordVersionSchema, type RecordVersion } from './record-id.type.ts';

export type TypedPgColumn<
  TData,
  TNotNull extends boolean,
  TDataType extends ColumnDataType,
  TColumnType extends string,
  TExtra extends object = object,
> = PgColumn<
  ColumnBaseConfig<TDataType, TColumnType> & {
    readonly data: TData;
    readonly notNull: TNotNull;
  } & TExtra
>;

type PrimaryKeyWithDefault = {
  readonly hasDefault: true;
  readonly isPrimaryKey: true;
};

export type KeelTableColumns = {
  readonly id: TypedPgColumn<AnyTableRecordId, true, 'string', 'PgUUID', PrimaryKeyWithDefault>;
  readonly tenantId: TypedPgColumn<TenantId, true, 'string', 'PgText'>;
  readonly version: TypedPgColumn<RecordVersion, true, 'number', 'PgInteger'>;
  readonly createdAt: TypedPgColumn<Date, true, 'date', 'PgTimestamp'>;
  readonly updatedAt: TypedPgColumn<Date, true, 'date', 'PgTimestamp'>;
  readonly deletedAt: TypedPgColumn<Date, false, 'date', 'PgTimestamp'>;
};

export type KeelTable = PgTable & KeelTableColumns;

type NonEmptyTextEnum = [string, ...string[]];

export type KeelBaseColumnBuilders<TName extends string> = {
  readonly id: $Type<
    IsPrimaryKey<NotNull<HasDefault<PgUUIDBuilderInitial<'id'>>>>,
    RecordId<TName>
  >;
  readonly tenantId: $Type<NotNull<PgTextBuilderInitial<'tenant_id', NonEmptyTextEnum>>, TenantId>;
  readonly version: $Type<HasDefault<NotNull<PgIntegerBuilderInitial<'version'>>>, RecordVersion>;
  readonly createdAt: HasDefault<NotNull<PgTimestampBuilderInitial<'created_at'>>>;
  readonly updatedAt: HasDefault<NotNull<PgTimestampBuilderInitial<'updated_at'>>>;
  readonly deletedAt: PgTimestampBuilderInitial<'deleted_at'>;
};

export type KeelTableBaseColumnBuilders<TName extends string> = Omit<
  KeelBaseColumnBuilders<TName>,
  'createdAt' | 'updatedAt'
> & {
  readonly createdAt: NotNull<PgTimestampBuilderInitial<'created_at'>>;
  readonly updatedAt: NotNull<PgTimestampBuilderInitial<'updated_at'>>;
};

export type KeelTableDomainColumns = Readonly<Record<string, PgColumnBuilderBase>>;

export type KeelTableReservedColumns = {
  readonly [K in keyof KeelTableColumns]?: never;
};

type KeelTableReservedSqlName =
  KeelTableBaseColumnBuilders<string>[keyof KeelTableBaseColumnBuilders<string>]['_']['name'];

type ResolvedSqlName<TKey, TSqlName extends string> = TSqlName extends '' ? TKey : TSqlName;

type ReservedSqlNameIn<TSqlName> = string extends TSqlName
  ? 'リテラルに決まらない名前'
  : Extract<KeelTableReservedSqlName, TSqlName>;

type RejectReservedSqlName<TConflict extends string> = [TConflict] extends [never]
  ? unknown
  : `keelTable の基本カラムと重なる SQL のカラム名は使えません: ${TConflict}`;

export type KeelTableReservedSqlColumns<TColumns extends KeelTableDomainColumns> = {
  readonly [K in keyof TColumns]: RejectReservedSqlName<
    ReservedSqlNameIn<ResolvedSqlName<K, TColumns[K]['_']['name']>>
  >;
};

export type KeelTableExtraConfig<TName extends string, TColumns extends KeelTableDomainColumns> = (
  table: BuildExtraConfigColumns<string, TColumns & KeelTableBaseColumnBuilders<TName>, 'pg'>,
) => readonly PgTableExtraConfigValue[];

export type KeelTableDefinition<
  TName extends string,
  TColumns extends KeelTableDomainColumns,
> = PgTableWithColumns<{
  name: TName;
  schema: undefined;
  columns: BuildColumns<TName, TColumns & KeelTableBaseColumnBuilders<TName>, 'pg'>;
  dialect: 'pg';
}>;

declare const KEEL_TENANT_REF: unique symbol;

export type KeelTenantRefBrand = {
  readonly [KEEL_TENANT_REF]?: true;
  readonly $type?: never;
};

type ColumnDataOf<TConfig> = TConfig extends { readonly $type: infer TData }
  ? TData
  : TConfig extends { readonly data: infer TData }
    ? TData
    : never;

type RecordIdIn<TData> = Extract<TData, z.BRAND<'TableRecordId'>>;

export type KeelTableRecordIdColumnGuard<TColumns extends KeelTableDomainColumns> = {
  readonly [K in keyof TColumns]: typeof KEEL_TENANT_REF extends keyof TColumns[K]
    ? unknown
    : [RecordIdIn<ColumnDataOf<TColumns[K]['_']>>] extends [never]
      ? unknown
      : `RecordId 型の参照カラムには uuid(...).$type<RecordId<...>>() ではなく tenantRef / optionalTenantRef / optionalTenantSelfRef を使ってください: ${K & string}`;
};

export type TenantRefColumnBuilder<TTarget extends KeelTable, TColumnName extends string> = Pick<
  $Type<NotNull<PgUUIDBuilderInitial<TColumnName>>, TTarget['id']['_']['data']>,
  '_'
> &
  KeelTenantRefBrand;

export type OptionalTenantRefColumnBuilder<
  TTarget extends KeelTable,
  TColumnName extends string,
> = Pick<$Type<PgUUIDBuilderInitial<TColumnName>, TTarget['id']['_']['data']>, '_'> &
  KeelTenantRefBrand;

export type OptionalTenantSelfRefColumnBuilder<
  TName extends string,
  TColumnName extends string,
> = Pick<$Type<PgUUIDBuilderInitial<TColumnName>, RecordId<TName>>, '_'> &
  KeelTenantRefBrand & {
    readonly keelSelfRefTable?: TName;
  };

export type KeelTableSelfRefColumns<
  TName extends string,
  TColumns extends KeelTableDomainColumns,
> = {
  readonly [K in keyof TColumns]: 'keelSelfRefTable' extends keyof TColumns[K]
    ? { readonly keelSelfRefTable?: TName }
    : unknown;
};

export type KeelIdempotencyTableColumns = {
  readonly idempotencyScope: TypedPgColumn<IdempotencyScope, true, 'string', 'PgText'>;
  readonly idempotencyKey: TypedPgColumn<IdempotencyKey, true, 'string', 'PgText'>;
  readonly requestHash: TypedPgColumn<IdempotencyRequestHash, true, 'string', 'PgText'>;
  readonly status: TypedPgColumn<IdempotencyRecordStatus, true, 'string', 'PgText'>;
  readonly responseStatus: TypedPgColumn<IdempotencyStatusCode, false, 'number', 'PgInteger'>;
  readonly responseBody: TypedPgColumn<IdempotencyResponseBody, false, 'string', 'PgText'>;
};

export type KeelIdempotencyTable = KeelTable & KeelIdempotencyTableColumns;

export type KeelIdempotencyColumnBuilders = {
  readonly idempotencyScope: $Type<
    NotNull<PgTextBuilderInitial<'idempotency_scope', NonEmptyTextEnum>>,
    IdempotencyScope
  >;
  readonly idempotencyKey: $Type<
    NotNull<PgTextBuilderInitial<'idempotency_key', NonEmptyTextEnum>>,
    IdempotencyKey
  >;
  readonly requestHash: $Type<
    NotNull<PgTextBuilderInitial<'request_hash', NonEmptyTextEnum>>,
    IdempotencyRequestHash
  >;
  readonly status: $Type<
    NotNull<PgTextBuilderInitial<'status', NonEmptyTextEnum>>,
    IdempotencyRecordStatus
  >;
  readonly responseStatus: $Type<PgIntegerBuilderInitial<'response_status'>, IdempotencyStatusCode>;
  readonly responseBody: $Type<
    PgTextBuilderInitial<'response_body', NonEmptyTextEnum>,
    IdempotencyResponseBody
  >;
};
