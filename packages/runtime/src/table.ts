import { isNull } from 'drizzle-orm';
import {
  type ExtraConfigColumn,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Result } from 'neverthrow';
import type { TenantId } from './auth-context.type.ts';
import type { InvalidArgumentError } from './errors.type.ts';
import type {
  IdempotencyKey,
  IdempotencyRecordStatus,
  IdempotencyRequestHash,
  IdempotencyResponseBody,
  IdempotencyScope,
  IdempotencyStatusCode,
} from './idempotency.type.ts';
import type { RecordId as TableRecordId } from './record-id.type.ts';
import {
  type KeelBaseColumnBuilders,
  type KeelIdempotencyColumnBuilders,
  type KeelTable,
  type KeelTableBaseColumnBuilders,
  type KeelTableDefinition,
  type KeelTableDomainColumns,
  type KeelTableExtraConfig,
  type KeelTableReservedColumns,
  type KeelTableReservedSqlColumns,
  type KeelTableSelfRefColumns,
  type OptionalTenantRefColumnBuilder,
  type OptionalTenantSelfRefColumnBuilder,
  type TenantRefColumnBuilder,
  RecordIdSchema,
  RecordVersionSchema,
  type RecordId,
  type RecordVersion,
} from './table.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export const parseRecordId = (value: string): Result<RecordId, InvalidArgumentError> =>
  validateZodSchema(RecordIdSchema, value);

export const parseRecordVersion = (value: number): Result<RecordVersion, InvalidArgumentError> =>
  validateZodSchema(RecordVersionSchema, value);

export const escapeLikePattern = (pattern: string): string =>
  pattern.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');

export const keelBaseColumns = <TName extends string>(
  _tableName: TName,
): KeelBaseColumnBuilders<TName> => ({
  id: uuid('id').defaultRandom().primaryKey().$type<TableRecordId<TName>>(),
  tenantId: text('tenant_id').notNull().$type<TenantId>(),
  version: integer('version').notNull().default(1).$type<RecordVersion>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const keelIdempotencyColumns = (): KeelIdempotencyColumnBuilders => ({
  idempotencyScope: text('idempotency_scope').notNull().$type<IdempotencyScope>(),
  idempotencyKey: text('idempotency_key').notNull().$type<IdempotencyKey>(),
  requestHash: text('request_hash').notNull().$type<IdempotencyRequestHash>(),
  status: text('status').notNull().$type<IdempotencyRecordStatus>(),
  responseStatus: integer('response_status').$type<IdempotencyStatusCode>(),
  responseBody: text('response_body').$type<IdempotencyResponseBody>(),
});

const newKeelTableBaseColumns = <TName extends string>(
  tableName: TName,
): KeelTableBaseColumnBuilders<TName> => ({
  ...keelBaseColumns(tableName),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

const tenantRefTargets = new WeakMap<object, KeelTable | string>();

export const tenantRef = <TTarget extends KeelTable, TColumnName extends string>(
  target: TTarget,
  columnName: TColumnName,
): TenantRefColumnBuilder<TTarget, TColumnName> => {
  const builder = uuid(columnName).notNull().$type<TTarget['id']['_']['data']>();
  tenantRefTargets.set(builder, target);
  return builder;
};

export const optionalTenantRef = <TTarget extends KeelTable, TColumnName extends string>(
  target: TTarget,
  columnName: TColumnName,
): OptionalTenantRefColumnBuilder<TTarget, TColumnName> => {
  const builder = uuid(columnName).$type<TTarget['id']['_']['data']>();
  tenantRefTargets.set(builder, target);
  return builder;
};

export const optionalTenantSelfRef = <TName extends string, TColumnName extends string>(
  tableName: TName,
  columnName: TColumnName,
): OptionalTenantSelfRefColumnBuilder<TName, TColumnName> => {
  const builder = uuid(columnName).$type<TableRecordId<TName>>();
  tenantRefTargets.set(builder, tableName);
  return builder;
};

export const keelTable = <TName extends string, TColumns extends KeelTableDomainColumns>(
  name: TName,
  columns: TColumns &
    KeelTableReservedColumns &
    KeelTableReservedSqlColumns<TColumns> &
    KeelTableSelfRefColumns<TName, TColumns>,
  extra?: KeelTableExtraConfig<TName, TColumns>,
): KeelTableDefinition<TName, TColumns> => {
  const domainColumns: TColumns = columns;
  return pgTable(name, { ...domainColumns, ...newKeelTableBaseColumns(name) }, (self) => {
    const columnsByKey: Readonly<Record<string, ExtraConfigColumn>> = self;
    const tenantRefConstraints = Object.entries(columnsByKey).flatMap(([key, column]) => {
      const builder = domainColumns[key];
      const target = builder === undefined ? undefined : tenantRefTargets.get(builder);
      if (target === undefined) {
        return [];
      }
      const { tenantId, id } = typeof target === 'string' ? self : target;
      return [
        foreignKey({
          name: `${name}_${column.name}_tenant_fk`,
          columns: [self.tenantId, column],
          foreignColumns: [tenantId, id],
        }),
        index(`${name}_${column.name}_tenant_idx`).on(self.tenantId, column),
      ];
    });
    return [
      unique(`${name}_tenant_id_id_unique`).on(self.tenantId, self.id),
      ...tenantRefConstraints,
      ...(extra?.(self) ?? []),
    ];
  });
};

export const keelIdempotencyTable = <TName extends string>(
  name: TName,
): KeelTableDefinition<TName, KeelIdempotencyColumnBuilders> =>
  keelTable(name, keelIdempotencyColumns(), (self) => [
    uniqueIndex(`${name}_active_unique_idx`)
      .on(self.tenantId, self.idempotencyScope, self.idempotencyKey)
      .where(isNull(self.deletedAt)),
  ]);
