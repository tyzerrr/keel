import type { ScopedArchiveReader, ScopedArchiveRow } from './archive.type.ts';
import { newScopedReader } from './scoped-repo.ts';
import type { ScopedRepoRow, ScopedTableIdGuard } from './scoped-repo.type.ts';
import type { KeelTable } from './table.type.ts';
import type { RoTxContext } from './tx-context.type.ts';

export type { ScopedArchiveReader, ScopedArchiveRow } from './archive.type.ts';

const newArchiveRow = <TTable extends KeelTable>(
  row: ScopedRepoRow<TTable>,
): ScopedArchiveRow<TTable> => {
  const { deletedAt, ...deletedRow } = row;
  return deletedAt instanceof Date
    ? { kind: 'deleted', deletedAt, deletedRow }
    : { kind: 'active', row };
};

export const createScopedArchiveReader = <TTable extends KeelTable>(
  tx: RoTxContext,
  table: TTable & ScopedTableIdGuard<TTable>,
): ScopedArchiveReader<TTable> => {
  const reader = newScopedReader<TTable>(tx, table, 'withDeleted');
  return {
    findByIdWithDeleted: (id) => reader.findById(id).map((row) => newArchiveRow<TTable>(row)),
    findPageWithDeleted: (options) =>
      reader.findPage(options).map((rows) => rows.map((row) => newArchiveRow<TTable>(row))),
    countWithDeleted: reader.count,
  };
};
