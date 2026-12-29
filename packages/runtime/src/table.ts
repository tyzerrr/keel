import { integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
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
import {
  type KeelBaseColumnBuilders,
  type KeelIdempotencyColumnBuilders,
  type KeelTableBaseColumnBuilders,
  type KeelTableDefinition,
  type KeelTableDomainColumns,
  type KeelTableExtraConfig,
  type KeelTableReservedColumns,
  type KeelTableReservedSqlColumns,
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

export const keelBaseColumns = (): KeelBaseColumnBuilders => ({
  id: uuid('id').defaultRandom().primaryKey().$type<RecordId>(),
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

const newKeelTableBaseColumns = (): KeelTableBaseColumnBuilders => ({
  ...keelBaseColumns(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const keelTable = <TName extends string, TColumns extends KeelTableDomainColumns>(
  name: TName,
  columns: TColumns & KeelTableReservedColumns & KeelTableReservedSqlColumns<TColumns>,
  extra?: KeelTableExtraConfig<TColumns>,
): KeelTableDefinition<TName, TColumns> => {
  const domainColumns: TColumns = columns;
  return pgTable(name, { ...domainColumns, ...newKeelTableBaseColumns() }, (self) => [
    unique(`${name}_tenant_id_id_unique`).on(self.tenantId, self.id),
    ...(extra?.(self) ?? []),
  ]);
};
