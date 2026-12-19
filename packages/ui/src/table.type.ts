import type { PageNumber, PaginationMeta } from '@keel/runtime/pagination';
import type { ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type TableColumn<TRow, TColumnKey extends string = string> = {
  readonly key: TColumnKey;
  readonly header: ReactNode;
  readonly render: (row: TRow) => ReactNode;
};

export type NonEmptyTableColumns<TRow, TColumnKey extends string = string> = readonly [
  TableColumn<TRow, TColumnKey>,
  ...TableColumn<TRow, TColumnKey>[],
];

export type TableProps<
  TTestId extends string,
  TRow,
  TColumnKey extends string = string,
  TRowKey extends string = string,
> = TestIdProps<TTestId> & {
  readonly columns: NonEmptyTableColumns<TRow, TColumnKey>;
  readonly rows: readonly TRow[];
  readonly getRowKey: (row: TRow) => TRowKey;
  readonly pagination: PaginationMeta;
  readonly onPageChange: (page: PageNumber) => void;
  readonly emptyMessage?: ReactNode;
};
