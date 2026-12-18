import { PaginationMetaSchema, type PaginationMeta } from '@keel/runtime/pagination';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Table } from './table.js';
import type { TableColumn } from './table.type.js';

afterEach(cleanup);

type InvoiceRow = {
  readonly id: string;
  readonly number: string;
  readonly amount: number;
};

const columns: readonly TableColumn<InvoiceRow, 'number' | 'amount'>[] = [
  { key: 'number', header: '請求番号', render: (row) => row.number },
  { key: 'amount', header: '金額', render: (row) => `${row.amount}円` },
];

const rows: readonly InvoiceRow[] = [
  { id: 'inv-1', number: 'INV-001', amount: 11000 },
  { id: 'inv-2', number: 'INV-002', amount: 22000 },
];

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

    expect(screen.getByTestId('invoice.table')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '請求番号' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '金額' })).toBeTruthy();
    expect(screen.getAllByTestId('invoice.table.row')).toHaveLength(2);
    expect(screen.getByText('INV-001')).toBeTruthy();
    expect(screen.getByText('22000円')).toBeTruthy();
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
    expect(screen.getByText('請求書はまだありません')).toBeTruthy();
    expect(screen.getByTestId('invoice.table.summary').textContent).toBe(
      '全 0 件（1 / 1 ページ）',
    );
    expect(screen.getByTestId('invoice.table.prev-page').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('invoice.table.next-page').hasAttribute('disabled')).toBe(true);
  });
});
