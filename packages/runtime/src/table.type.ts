import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';

const INVALID_RECORD_ID = 'レコード ID は UUID 形式で指定してください';
const INVALID_RECORD_VERSION = 'バージョンは1以上の整数で指定してください';

export const RecordIdSchema = z
  .string({ invalid_type_error: INVALID_RECORD_ID })
  .uuid(INVALID_RECORD_ID)
  .brand<'RecordId'>();

export type RecordId = z.infer<typeof RecordIdSchema>;

export const RecordVersionSchema = z
  .number({ invalid_type_error: INVALID_RECORD_VERSION })
  .int(INVALID_RECORD_VERSION)
  .min(1, INVALID_RECORD_VERSION)
  .safe(INVALID_RECORD_VERSION)
  .brand<'RecordVersion'>();

export type RecordVersion = z.infer<typeof RecordVersionSchema>;

export type KeelTableColumns = {
  readonly id: PgColumn;
  readonly tenantId: PgColumn;
  readonly version: PgColumn;
  readonly createdAt: PgColumn;
  readonly updatedAt: PgColumn;
  readonly deletedAt: PgColumn;
};

export type KeelTable = PgTable & KeelTableColumns;
