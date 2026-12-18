import { PageNumberSchema } from '@keel/runtime/pagination';
import { Button } from './button.js';
import type { TableProps } from './table.type.js';

export const Table = <
  TRow,
  TColumnKey extends string = string,
  TRowKey extends string = string,
>({
  testId,
  columns,
  rows,
  getRowKey,
  pagination,
  onPageChange,
  emptyMessage = 'データがありません',
}: TableProps<TRow, TColumnKey, TRowKey>) => {
  const displayTotalPages = pagination.totalPages === 0 ? 1 : pagination.totalPages;
  const previousTargetPage = Math.min(pagination.page - 1, displayTotalPages);

  const handlePageMove = (nextPageValue: number) => {
    const parsed = PageNumberSchema.safeParse(nextPageValue);
    if (parsed.success) {
      onPageChange(parsed.data);
    }
  };

  return (
    <div className="keel-table-wrap" data-testid={testId}>
      <table className="keel-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key}>{column.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="keel-table__empty">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={getRowKey(row)} data-testid={`${testId}.row`}>
                {columns.map((column) => (
                  <td key={column.key}>{column.render(row)}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="keel-pagination">
        <span data-testid={`${testId}.summary`}>
          全 {pagination.total} 件（{pagination.page} / {displayTotalPages} ページ）
        </span>
        <div className="keel-pagination__actions">
          <Button
            testId={`${testId}.prev-page`}
            variant="secondary"
            disabled={pagination.page <= 1}
            onClick={() => handlePageMove(previousTargetPage)}
          >
            前へ
          </Button>
          <Button
            testId={`${testId}.next-page`}
            variant="secondary"
            disabled={pagination.page >= displayTotalPages}
            onClick={() => handlePageMove(pagination.page + 1)}
          >
            次へ
          </Button>
        </div>
      </div>
    </div>
  );
};
