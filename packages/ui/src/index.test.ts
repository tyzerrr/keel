import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type {
  ApiError,
  AppMutationState,
  CheckboxChange,
  CheckboxProps,
  ConfirmDialogProps,
  ConfirmDialogVariant,
  FieldGroupErrorContent,
  FieldGroupLabel,
  FieldGroupProps,
  FileInputProps,
  FileInputRejection,
  KeelQueryClientOptions,
  KeelQueryRetryLimit,
  KeelRouteStaticData,
  KeelRouteStaticDataForSchema,
  MaxFileBytes,
  NetworkApiError,
  NonEmptyTableColumns,
  RadioGroupProps,
  RadioOption,
  TableColumn,
  TableProps,
} from './index.ts';
import * as uiPublicApi from './index.ts';

describe('@keel/ui public API', () => {
  it('公開ランタイムシンボルのみをエクスポートし内部スキーマを含まない', () => {
    expect(Object.keys(uiPublicApi).sort()).toEqual([
      'Button',
      'Checkbox',
      'ConfirmDialog',
      'DateTime',
      'FieldGroup',
      'FileInput',
      'MAX_KEEL_QUERY_RETRIES',
      'Modal',
      'RadioGroup',
      'Select',
      'Table',
      'TextArea',
      'TextField',
      'ToastProvider',
      'apiGet',
      'apiMutation',
      'createKeelQueryClient',
      'defineQueryKeys',
      'newFieldErrorMap',
      'newNetworkError',
      'parseApiError',
      'parseApiResponse',
      'parseIsoDateTime',
      'parseIsoDateTimeFromDate',
      'parseKeelQueryRetryLimit',
      'parseMaxFileBytes',
      'queryParams',
      'shouldRetryKeelQuery',
      'useAppMutation',
      'useToast',
    ]);
  });

  it('利用側が判別・注釈に使う公開型をエクスポートする', () => {
    expectTypeOf<NetworkApiError>().toExtend<ApiError>();
    expectTypeOf<
      Extract<AppMutationState<number>, { kind: 'success' }>['data']
    >().toEqualTypeOf<number>();
    expectTypeOf<{ readonly maxRetries: KeelQueryRetryLimit }>().toExtend<KeelQueryClientOptions>();
    expectTypeOf<{ readonly maxRetries: number }>().not.toExtend<KeelQueryClientOptions>();
    const RoleSchema = z.enum(['admin', 'member']);
    expectTypeOf<KeelRouteStaticDataForSchema<typeof RoleSchema>>().toEqualTypeOf<
      KeelRouteStaticData<'admin' | 'member'>
    >();
    expectTypeOf<NonEmptyTableColumns<{ readonly id: string }, 'id'>>().toEqualTypeOf<
      TableProps<'users-table', { readonly id: string }, 'id'>['columns']
    >();
    expectTypeOf<readonly TableColumn<{ readonly id: string }, 'id'>[]>().not.toExtend<
      NonEmptyTableColumns<{ readonly id: string }, 'id'>
    >();
    expectTypeOf<
      NonNullable<CheckboxProps<'invoice.agree'>['onCheckedChange']>
    >().parameters.toEqualTypeOf<[CheckboxChange]>();
    expectTypeOf<readonly RadioOption<'a' | 'b'>[]>().toEqualTypeOf<
      RadioGroupProps<'invoice.payment', 'a' | 'b'>['options']
    >();
    expectTypeOf<MaxFileBytes | undefined>().toEqualTypeOf<
      FileInputProps<'invoice.attachment'>['maxBytes']
    >();
    expectTypeOf<
      Extract<FileInputRejection, { kind: 'FileTooLarge' }>['maxBytes']
    >().toEqualTypeOf<MaxFileBytes>();
    expectTypeOf<ConfirmDialogVariant | undefined>().toEqualTypeOf<
      ConfirmDialogProps<'invoice.delete-confirm'>['confirmVariant']
    >();
    expectTypeOf<FieldGroupLabel>().toEqualTypeOf<
      FieldGroupProps<'invoices.form-lines'>['label']
    >();
    expectTypeOf<FieldGroupErrorContent | undefined>().toEqualTypeOf<
      FieldGroupProps<'invoices.form-lines'>['error']
    >();
  });
});
