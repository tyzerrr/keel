import { integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Result } from 'neverthrow';
import type { TenantId } from './auth-context.type.js';
import type { InvalidArgumentError } from './errors.type.js';
import {
  type KeelBaseColumnBuilders,
  RecordIdSchema,
  RecordVersionSchema,
  type RecordId,
  type RecordVersion,
} from './table.type.js';
import { validate } from './validate.js';

export const parseRecordId = (value: string): Result<RecordId, InvalidArgumentError> =>
  validate(RecordIdSchema, value);

export const parseRecordVersion = (value: number): Result<RecordVersion, InvalidArgumentError> =>
  validate(RecordVersionSchema, value);

export const keelBaseColumns = (): KeelBaseColumnBuilders => ({
  id: uuid('id').defaultRandom().primaryKey().$type<RecordId>(),
  tenantId: text('tenant_id').notNull().$type<TenantId>(),
  version: integer('version').notNull().default(1).$type<RecordVersion>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});
