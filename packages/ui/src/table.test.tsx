import { PaginationMetaSchema, type PaginationMeta } from '@keel/runtime/pagination';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Table } from './table.tsx';
import type { NonEmptyTableColumns, TableProps } from './table.type.ts';

afterEach(cleanup);

type InvoiceRow = {
  readonly id: string;
  readonly number: string;
  readonly amount: number;
};

const columns: NonEmptyTableColumns<InvoiceRow, 'number' | 'amount'> = [
  { key: 'number', header: '請求番号', render: (row) => row.number },
  { key: 'amount', header: '金額', render: (row) => `${row.amount}円` },
];

const firstRow: InvoiceRow = { id: 'inv-1', number: 'INV-001', amount: 11000 };
const secondRow: InvoiceRow = { id: 'inv-2', number: 'INV-002', amount: 22000 };
const rows: readonly InvoiceRow[] = [firstRow, secondRow];

const makePagination = (params: {
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
}): PaginationMeta => PaginationMetaSchema.parse(params);

describe('Table', () => {
  it('ヘッダー・行データ・ページネーション要約を描画する', () => {
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 1, limit: 20, total: 45, totalPages: 3 })}
        onPageChange={vi.fn()}
      />,
    );

    const table = screen.getByTestId('invoice.table');
    expect(table.tagName).toBe('DIV');
    expect(table.querySelector('table')).not.toBeNull();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '請求番号',
      '金額',
    ]);
    const renderedRows = screen.getAllByTestId('invoice.table.row');
    expect(renderedRows).toHaveLength(2);
    expect(
      renderedRows.map((row) =>
        Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['INV-001', '11000円'],
      ['INV-002', '22000円'],
    ]);
    expect(screen.getByTestId('invoice.table.summary').textContent).toBe(
      '全 45 件（1 / 3 ページ）',
    );
  });

  it('1ページ目では前へを無効化し次へクリックで2ページ目を通知する', async () => {
    const user = userEvent.setup();
    const handlePageChange = vi.fn();
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 1, limit: 20, total: 45, totalPages: 3 })}
        onPageChange={handlePageChange}
      />,
    );

    const prevButton = screen.getByTestId('invoice.table.prev-page');
    const nextButton = screen.getByTestId('invoice.table.next-page');

    expect(prevButton.hasAttribute('disabled')).toBe(true);
    expect(nextButton.hasAttribute('disabled')).toBe(false);

    await user.click(nextButton);
    expect(handlePageChange).toHaveBeenCalledTimes(1);
    expect(handlePageChange).toHaveBeenCalledWith(2);
  });

  it('最終ページでは次へを無効化し前へクリックで前のページを通知する', async () => {
    const user = userEvent.setup();
    const handlePageChange = vi.fn();
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 3, limit: 20, total: 45, totalPages: 3 })}
        onPageChange={handlePageChange}
      />,
    );

    const prevButton = screen.getByTestId('invoice.table.prev-page');
    const nextButton = screen.getByTestId('invoice.table.next-page');

    expect(prevButton.hasAttribute('disabled')).toBe(false);
    expect(nextButton.hasAttribute('disabled')).toBe(true);

    await user.click(prevButton);
    expect(handlePageChange).toHaveBeenCalledTimes(1);
    expect(handlePageChange).toHaveBeenCalledWith(2);
  });

  it('行が0件のとき空メッセージを表示し前後ページボタンを両方無効化する', () => {
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[]}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 1, limit: 20, total: 0, totalPages: 0 })}
        onPageChange={vi.fn()}
        emptyMessage="請求書はまだありません"
      />,
    );

    expect(screen.queryAllByTestId('invoice.table.row')).toHaveLength(0);
    const emptyCell = screen.getByText('請求書はまだありません');
    expect(emptyCell.tagName).toBe('TD');
    expect(emptyCell.getAttribute('colspan')).toBe('2');
    expect(screen.getByTestId('invoice.table.summary').textContent).toBe('全 0 件（1 / 1 ページ）');
    expect(screen.getByTestId('invoice.table.prev-page').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('invoice.table.next-page').hasAttribute('disabled')).toBe(true);
  });

  it('中間ページでは前へ・次への両方が有効になる', () => {
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 2, limit: 20, total: 45, totalPages: 3 })}
        onPageChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('invoice.table.prev-page').hasAttribute('disabled')).toBe(false);
    expect(screen.getByTestId('invoice.table.next-page').hasAttribute('disabled')).toBe(false);
  });

  it('emptyMessage を省略したとき既定の空メッセージを表示する', () => {
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[]}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 1, limit: 20, total: 0, totalPages: 0 })}
        onPageChange={vi.fn()}
      />,
    );

    const emptyCell = screen.getByText('データがありません');
    expect(emptyCell.tagName).toBe('TD');
    expect(emptyCell.textContent).toBe('データがありません');
  });

  it('行の順序が入れ替わっても getRowKey に基づき同じ tr 要素を再利用する', () => {
    const pagination = makePagination({ page: 1, limit: 20, total: 2, totalPages: 1 });
    const { rerender } = render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[firstRow, secondRow]}
        getRowKey={(row) => row.id}
        pagination={pagination}
        onPageChange={vi.fn()}
      />,
    );
    const [initialFirstTr] = screen.getAllByTestId('invoice.table.row');

    rerender(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[secondRow, firstRow]}
        getRowKey={(row) => row.id}
        pagination={pagination}
        onPageChange={vi.fn()}
      />,
    );

    const reorderedRows = screen.getAllByTestId('invoice.table.row');
    expect(reorderedRows[1]).toBe(initialFirstTr);
    expect(reorderedRows[1]?.textContent).toContain('INV-001');
  });

  it('総件数が減って現在ページが総ページ数を超えたとき前へで最終ページを通知する', async () => {
    const user = userEvent.setup();
    const handlePageChange = vi.fn();
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[]}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 5, limit: 20, total: 25, totalPages: 2 })}
        onPageChange={handlePageChange}
      />,
    );

    expect(screen.getByTestId('invoice.table.next-page').hasAttribute('disabled')).toBe(true);
    await user.click(screen.getByTestId('invoice.table.prev-page'));
    expect(handlePageChange).toHaveBeenCalledTimes(1);
    expect(handlePageChange).toHaveBeenCalledWith(2);
  });

  it('総件数が0件になり現在ページが範囲外のとき前へで1ページ目を通知する', async () => {
    const user = userEvent.setup();
    const handlePageChange = vi.fn();
    render(
      <Table
        testId="invoice.table"
        columns={columns}
        rows={[]}
        getRowKey={(row) => row.id}
        pagination={makePagination({ page: 3, limit: 20, total: 0, totalPages: 0 })}
        onPageChange={handlePageChange}
      />,
    );

    await user.click(screen.getByTestId('invoice.table.prev-page'));
    expect(handlePageChange).toHaveBeenCalledWith(1);
  });

  it('列定義に空配列を渡せない', () => {
    expectTypeOf<readonly []>().not.toExtend<NonEmptyTableColumns<InvoiceRow>>();
    expectTypeOf<typeof columns>().toExtend<
      NonEmptyTableColumns<InvoiceRow, 'number' | 'amount'>
    >();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<TableProps<'invoice..table', InvoiceRow>['testId']>().toBeNever();
    expectTypeOf<TableProps<'invoice.table.', InvoiceRow>['testId']>().toBeNever();
    expectTypeOf<TableProps<'invoice.Table', InvoiceRow>['testId']>().toBeNever();
    expectTypeOf<TableProps<string, InvoiceRow>['testId']>().toBeNever();
  });

  it('Table の props は型引数の testId に対応する TableProps になる', () => {
    expectTypeOf(Table<'invoice.table', InvoiceRow, 'number' | 'amount', string>)
      .parameter(0)
      .toEqualTypeOf<TableProps<'invoice.table', InvoiceRow, 'number' | 'amount', string>>();
  });
});
