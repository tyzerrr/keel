import type { SQL } from 'drizzle-orm';
import type { ResultAsync } from 'neverthrow';
import type {
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  UnavailableError,
} from './errors.type.ts';
import type { TotalCount } from './pagination.type.ts';
import type { FindPageOptions, ScopedRecordId, ScopedRepoRow } from './scoped-repo.type.ts';
import type { KeelTable } from './table.type.ts';

export type ScopedArchiveRow<TTable extends KeelTable> =
  | { readonly kind: 'active'; readonly row: ScopedRepoRow<TTable> }
  | {
      readonly kind: 'deleted';
      readonly deletedAt: Date;
      readonly deletedRow: Omit<ScopedRepoRow<TTable>, 'deletedAt'>;
    };

export type ScopedArchiveReader<TTable extends KeelTable> = {
  readonly findByIdWithDeleted: (
    id: ScopedRecordId<TTable>,
  ) => ResultAsync<ScopedArchiveRow<TTable>, NotFoundError | UnavailableError | InternalError>;
  readonly findPageWithDeleted: (
    options: FindPageOptions,
  ) => ResultAsync<
    readonly ScopedArchiveRow<TTable>[],
    InvalidArgumentError | UnavailableError | InternalError
  >;
  readonly countWithDeleted: (
    where?: SQL,
  ) => ResultAsync<TotalCount, InvalidArgumentError | UnavailableError | InternalError>;
};
