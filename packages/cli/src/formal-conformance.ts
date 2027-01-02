import type { AppError, Money, TaxBreakdown } from '@keel/runtime';
import {
  addMoney,
  buildPaginatedResponse,
  calcTax,
  calcTotalWithTax,
  DEFAULT_TAX_RATE_PERCENT,
  getPaginationOffset,
  HTTP_ERROR_MAPPING,
  LineQuantitySchema,
  MAX_LINE_QUANTITY,
  MAX_PAGE_LIMIT,
  MAX_PAGE_NUMBER,
  MAX_UNIT_PRICE,
  moneyFromUnitPrice,
  multiplyMoney,
  newAbortedError,
  newAlreadyExistsError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newPermissionDeniedError,
  newStateConflictError,
  newUnauthenticatedError,
  newUnavailableError,
  parseMoney,
  parsePaginationQuery,
  parseTotalCount,
  sumMoney,
  toHttpResponse,
  UnitPriceSchema,
  validateZodSchema,
  yenOf,
} from '@keel/runtime';
import { Result } from 'neverthrow';
import { FeatureApiEndpointSchema } from './featuremap.type.ts';
import type {
  AddMoneyCase,
  CalcTaxCase,
  DecimalIntString,
  FormalAppErrorKind,
  FormalCategoryName,
  FormalCompareInput,
  FormalComparisonReport,
  FormalConformanceSuite,
  FormalConstants,
  FormalEvaluationOutput,
  FormalMismatch,
  FormalMutationCheckResult,
  FormalMutationId,
  FormalMutationReport,
  FormalNonNegInt,
  FormalPrngStep,
  FormalRoleString,
  FormalSerializedValue,
  FormalTaxBreakdownOutput,
  HttpErrorMappingResult,
  InvoiceLineInput,
  InvoiceTotalWithTaxCase,
  MultiplyMoneyCase,
  OpenApiAccessCase,
  OpenApiAccessInput,
  OpenApiAccessResult,
  PaginationCase,
  PaginationResult,
  QaCoverageInput,
  QaVerdictCase,
  QaVerdictCategoryInput,
  UnitPriceAndQuantityCase,
} from './formal-conformance.type.ts';
import {
  DecimalIntStringSchema,
  FormalNonNegIntSchema,
  FormalRoleStringSchema,
  FormalSerializedValueSchema,
} from './formal-conformance.type.ts';
import type { QaRunReport } from './qa.type.ts';
import { QaRunReportSchema } from './qa.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import type { QaReportVerdict } from './qa-report.type.ts';
import type { OpenApiDocument } from './verify.type.ts';
import { describeOpenApiAccessDrift } from './verify-openapi-access.ts';

const PRNG_INITIAL_SEED = 0x517cc1b7;
const MAX_SAFE_INT_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_INT_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const FIXED_SHA = '1111111111111111111111111111111111111111';
const FIXED_QA_SHA = '2222222222222222222222222222222222222222';
const FIXED_RUN_ID = 'qr_20261229_101500_ab12cd34';

const newDecimalIntString = (value: string): DecimalIntString =>
  DecimalIntStringSchema.parse(value);

const newNonNegInt = (value: number): FormalNonNegInt => FormalNonNegIntSchema.parse(value);

const newRoleString = (value: string): FormalRoleString => FormalRoleStringSchema.parse(value);

const newSerializedValue = (value: string): FormalSerializedValue =>
  FormalSerializedValueSchema.parse(value);

const newQaRunReport = (raw: unknown): QaRunReport => QaRunReportSchema.parse(raw);

const newFeatureApiEndpoint = (roles: readonly string[]) =>
  FeatureApiEndpointSchema.parse({
    method: 'GET',
    path: '/api/items',
    roles,
    feature: 'items',
  });

const nextPrng = (seed: number): FormalPrngStep => {
  const step1 = (seed ^ (seed << 13)) >>> 0;
  const step2 = (step1 ^ (step1 >>> 17)) >>> 0;
  const step3 = (step2 ^ (step2 << 5)) >>> 0;
  const safe = step3 === 0 ? 1 : step3;
  return {
    state: newNonNegInt(safe),
    value: newNonNegInt(safe),
  };
};

const collectPrngValues = (params: {
  readonly seed: number;
  readonly count: number;
}): readonly number[] =>
  Array.from({ length: params.count }).reduce<{
    readonly state: number;
    readonly values: readonly number[];
  }>(
    (acc) => {
      const next = nextPrng(acc.state);
      return {
        state: next.state,
        values: [...acc.values, next.value],
      };
    },
    { state: params.seed, values: [] },
  ).values;

const formatDecimalString = (params: {
  readonly digits: string;
  readonly scale: number;
}): string => {
  const value = BigInt(params.digits);
  const negative = value < 0n;
  const absText = (negative ? -value : value).toString();
  if (params.scale === 0) {
    return negative ? `-${absText}` : absText;
  }
  const padded = absText.padStart(params.scale + 1, '0');
  const splitAt = padded.length - params.scale;
  const whole = padded.slice(0, splitAt);
  const frac = padded.slice(splitAt);
  return `${negative ? '-' : ''}${whole}.${frac}`;
};

const isExactJsDecimal = (params: { readonly digits: string; readonly scale: number }): boolean => {
  const numeric = Number(formatDecimalString(params));
  if (!Number.isFinite(numeric)) {
    return false;
  }
  const [mantissa = '0', expText = '0'] = String(Math.abs(numeric)).split(/[eE]/);
  const [intPart = '0', fracPart = ''] = mantissa.split('.');
  const absDigits = BigInt(`${intPart}${fracPart}`);
  const signedDigits = numeric < 0 ? -absDigits : absDigits;
  const rawScale = fracPart.length - Number(expText);
  const normDigits = rawScale >= 0 ? signedDigits : signedDigits * 10n ** BigInt(-rawScale);
  const normScale = Math.max(rawScale, 0);
  const targetDigits = BigInt(params.digits);
  return targetDigits * 10n ** BigInt(normScale) === normDigits * 10n ** BigInt(params.scale);
};

const formatDecimalNumber = (params: { readonly digits: string; readonly scale: number }): number =>
  Number(formatDecimalString(params));

const isExactJsIntegerString = (raw: string): boolean => {
  const numeric = Number(raw);
  return Number.isFinite(numeric) && BigInt(numeric) === BigInt(raw);
};

const formatBigIntDecimal = (value: bigint): DecimalIntString =>
  newDecimalIntString(value.toString());

const formatNumberDecimal = (value: number): DecimalIntString => newDecimalIntString(String(value));

const formatMoneyResult = (result: Result<Money, unknown>): DecimalIntString | null =>
  result.match(
    (money) => newDecimalIntString(String(yenOf(money))),
    () => null,
  );

const formatBreakdownResult = (
  result: Result<TaxBreakdown, unknown>,
): FormalTaxBreakdownOutput | null =>
  result.match(
    (breakdown) => ({
      subtotal: newDecimalIntString(String(yenOf(breakdown.subtotal))),
      tax: newDecimalIntString(String(yenOf(breakdown.tax))),
      total: newDecimalIntString(String(yenOf(breakdown.total))),
    }),
    () => null,
  );

const buildParseMoneyCases = (seeds: readonly number[]): readonly DecimalIntString[] => {
  const maxLineProduct = BigInt(MAX_UNIT_PRICE) * BigInt(MAX_LINE_QUANTITY);
  const boundaries: readonly bigint[] = [
    0n,
    1n,
    -1n,
    10n,
    -10n,
    BigInt(MAX_UNIT_PRICE),
    -BigInt(MAX_UNIT_PRICE),
    maxLineProduct,
    -maxLineProduct,
    MAX_SAFE_INT_BIGINT - 1n,
    MIN_SAFE_INT_BIGINT + 1n,
    MAX_SAFE_INT_BIGINT,
    MIN_SAFE_INT_BIGINT,
    1n << 53n,
    -(1n << 53n),
    1n << 54n,
    -(1n << 54n),
    1n << 60n,
    -(1n << 60n),
  ];
  const generated = seeds.map((raw, index) => {
    const sign = index % 2 === 0 ? 1n : -1n;
    const mode = index % 4;
    if (mode === 0) {
      return sign * BigInt(raw % 1_000_000);
    }
    if (mode === 1) {
      return sign * (BigInt(raw) * 1_000_000n + BigInt(index));
    }
    if (mode === 2) {
      return sign * (MAX_SAFE_INT_BIGINT - BigInt(raw % 100_000));
    }
    return sign * ((1n << 53n) + BigInt((raw % 1024) * 2));
  });
  return [...boundaries, ...generated]
    .map(formatBigIntDecimal)
    .filter((item) => isExactJsIntegerString(item));
};

const buildUnitPriceAndQuantityCases = (
  seeds: readonly number[],
): readonly UnitPriceAndQuantityCase[] => {
  const unitBoundaries = [-1, 0, 1, MAX_UNIT_PRICE, MAX_UNIT_PRICE + 1];
  const qtyBoundaries = [-1, 0, 1, MAX_LINE_QUANTITY, MAX_LINE_QUANTITY + 1];
  const boundaryCases: readonly UnitPriceAndQuantityCase[] = unitBoundaries.flatMap((unitPrice) =>
    qtyBoundaries.map((lineQuantity) => ({
      unitPrice: formatNumberDecimal(unitPrice),
      lineQuantity: formatNumberDecimal(lineQuantity),
    })),
  );
  const generated: readonly UnitPriceAndQuantityCase[] = seeds.map((raw, index) => {
    const unitPrice =
      index % 7 === 0
        ? MAX_UNIT_PRICE + (raw % 50) + 1
        : index % 7 === 1
          ? -((raw % 50) + 1)
          : raw % (MAX_UNIT_PRICE + 1);
    const lineQuantity =
      index % 9 === 0
        ? MAX_LINE_QUANTITY + (raw % 20) + 1
        : index % 9 === 1
          ? 0
          : (raw % MAX_LINE_QUANTITY) + 1;
    return {
      unitPrice: formatNumberDecimal(unitPrice),
      lineQuantity: formatNumberDecimal(lineQuantity),
    };
  });
  return [...boundaryCases, ...generated];
};

const buildAddMoneyCases = (seeds: readonly number[]): readonly AddMoneyCase[] => {
  const boundaries: readonly (readonly [bigint, bigint])[] = [
    [0n, 0n],
    [0n, 1n],
    [1n, 0n],
    [0n, -1n],
    [-1n, 0n],
    [100n, -100n],
    [-100n, 100n],
    [MAX_SAFE_INT_BIGINT, 0n],
    [MAX_SAFE_INT_BIGINT - 1n, 1n],
    [MAX_SAFE_INT_BIGINT, 1n],
    [MAX_SAFE_INT_BIGINT, -1n],
    [MIN_SAFE_INT_BIGINT, 0n],
    [MIN_SAFE_INT_BIGINT + 1n, -1n],
    [MIN_SAFE_INT_BIGINT, -1n],
    [MIN_SAFE_INT_BIGINT, 1n],
    [MAX_SAFE_INT_BIGINT, MIN_SAFE_INT_BIGINT],
    [4503599627370495n, 4503599627370496n],
    [4503599627370496n, 4503599627370496n],
    [-4503599627370496n, -4503599627370496n],
    [1n << 53n, 0n],
    [0n, -(1n << 53n)],
  ];
  const boundaryCases: readonly AddMoneyCase[] = boundaries.map(([a, b]) => ({
    a: formatBigIntDecimal(a),
    b: formatBigIntDecimal(b),
  }));
  const generated: readonly AddMoneyCase[] = Array.from(
    { length: Math.floor(seeds.length / 2) },
    (_, index) => {
      const r1 = seeds[index * 2] ?? 1;
      const r2 = seeds[index * 2 + 1] ?? 1;
      const mode = index % 4;
      if (mode === 0) {
        const a = BigInt((r1 % 2_000_000) - 1_000_000);
        const b = BigInt((r2 % 2_000_000) - 1_000_000);
        return { a: formatBigIntDecimal(a), b: formatBigIntDecimal(b) };
      }
      if (mode === 1) {
        const a = MAX_SAFE_INT_BIGINT - BigInt(r1 % 1000);
        const b = BigInt((r2 % 2000) - 1000);
        return { a: formatBigIntDecimal(a), b: formatBigIntDecimal(b) };
      }
      if (mode === 2) {
        const a = MIN_SAFE_INT_BIGINT + BigInt(r1 % 1000);
        const b = BigInt((r2 % 2000) - 1000);
        return { a: formatBigIntDecimal(a), b: formatBigIntDecimal(b) };
      }
      const signA = r1 % 2 === 0 ? 1n : -1n;
      const signB = r2 % 2 === 0 ? 1n : -1n;
      const a = signA * (BigInt(r1) * 1_000_000n);
      const b = signB * (BigInt(r2) * 1_000_000n);
      return { a: formatBigIntDecimal(a), b: formatBigIntDecimal(b) };
    },
  );
  return [...boundaryCases, ...generated];
};

const buildMultiplyMoneyCases = (seeds: readonly number[]): readonly MultiplyMoneyCase[] => {
  const fixedRaw: readonly {
    readonly amount: bigint;
    readonly digits: bigint;
    readonly scale: number;
  }[] = [
    { amount: -15n, digits: 1n, scale: 1 },
    { amount: -19n, digits: 1n, scale: 1 },
    { amount: 15n, digits: -1n, scale: 1 },
    { amount: 19n, digits: -1n, scale: 1 },
    { amount: -15n, digits: -1n, scale: 1 },
    { amount: -99n, digits: 10n, scale: 2 },
    { amount: -1n, digits: 9n, scale: 1 },
    { amount: 0n, digits: 0n, scale: 0 },
    { amount: 0n, digits: -12345n, scale: 4 },
    { amount: 10000000n, digits: 1n, scale: 7 },
    { amount: -10000000n, digits: 1n, scale: 7 },
    { amount: 100000000n, digits: -35n, scale: 8 },
    { amount: -100000000n, digits: -35n, scale: 8 },
    { amount: 999999999n, digits: 125n, scale: 9 },
    { amount: -999999999n, digits: 125n, scale: 9 },
    { amount: MAX_SAFE_INT_BIGINT, digits: 1n, scale: 0 },
    { amount: MAX_SAFE_INT_BIGINT, digits: -1n, scale: 0 },
    { amount: MAX_SAFE_INT_BIGINT, digits: 2n, scale: 0 },
    { amount: MIN_SAFE_INT_BIGINT, digits: 2n, scale: 0 },
    { amount: MAX_SAFE_INT_BIGINT, digits: 1000001n, scale: 6 },
    { amount: MAX_SAFE_INT_BIGINT, digits: 999999n, scale: 6 },
    { amount: 1n << 53n, digits: 1n, scale: 0 },
    { amount: 123456n, digits: 825n, scale: 4 },
    { amount: -123456n, digits: 825n, scale: 4 },
    { amount: 99999999n, digits: 99999n, scale: 0 },
  ];
  const fixed: readonly MultiplyMoneyCase[] = fixedRaw.map((entry) => ({
    amount: formatBigIntDecimal(entry.amount),
    digits: formatBigIntDecimal(entry.digits),
    scale: newNonNegInt(entry.scale),
  }));
  const generated: readonly MultiplyMoneyCase[] = Array.from(
    { length: Math.floor(seeds.length / 2) },
    (_, index) => {
      const r1 = seeds[index * 2] ?? 1;
      const r2 = seeds[index * 2 + 1] ?? 1;
      const signAmount = r1 % 2 === 0 ? 1n : -1n;
      const signFactor = r2 % 2 === 0 ? 1n : -1n;
      const amount =
        index % 5 === 0
          ? signAmount * BigInt((r1 % 1000) + 1)
          : index % 5 === 1
            ? signAmount * BigInt((r1 % 100_000_000) + 1)
            : index % 5 === 2
              ? signAmount * (MAX_SAFE_INT_BIGINT - BigInt(r1 % 10000))
              : signAmount * (BigInt(r1 % 10_000_000) * 1000n);
      const scale = r2 % 9;
      const digits = signFactor * BigInt((r2 >>> 3) % 100_000);
      return {
        amount: formatBigIntDecimal(amount),
        digits: formatBigIntDecimal(digits),
        scale: newNonNegInt(scale),
      };
    },
  );
  return [...fixed, ...generated].filter(
    (entry) =>
      isExactJsIntegerString(entry.amount) &&
      isExactJsDecimal({ digits: entry.digits, scale: entry.scale }),
  );
};

const buildSumMoneyCases = (seeds: readonly number[]): readonly (readonly DecimalIntString[])[] => {
  const fixed: readonly (readonly bigint[])[] = [
    [],
    [0n],
    [1n],
    [-1n],
    [100n, 200n, 300n],
    [100n, -50n, -50n],
    [MAX_SAFE_INT_BIGINT - 1n, 5n, -10n],
    [MIN_SAFE_INT_BIGINT + 1n, -5n, 10n],
    [MAX_SAFE_INT_BIGINT, 0n, -MAX_SAFE_INT_BIGINT],
    [MAX_SAFE_INT_BIGINT, 1n, -1n],
    [MIN_SAFE_INT_BIGINT, -1n, 1n],
    [4503599627370495n, 4503599627370496n],
    [4503599627370496n, 4503599627370496n, -100n],
    [1n << 53n, 0n],
    [10n, -(1n << 53n)],
  ];
  const fixedCases: readonly (readonly DecimalIntString[])[] = fixed.map((list) =>
    list.map(formatBigIntDecimal),
  );
  const generated: readonly (readonly DecimalIntString[])[] = Array.from(
    { length: 220 },
    (_outer, index) => {
      const length = (seeds[index] ?? 1) % 7;
      return Array.from({ length }, (_inner, pos) => {
        const raw = seeds[(index * 7 + pos) % seeds.length] ?? 1;
        if (index % 11 === 0 && pos === 0) {
          return formatBigIntDecimal(MAX_SAFE_INT_BIGINT - BigInt(raw % 100));
        }
        const sign = raw % 2 === 0 ? 1n : -1n;
        return formatBigIntDecimal(sign * BigInt(raw % 500_000));
      });
    },
  );
  return [...fixedCases, ...generated];
};

const buildCalcTaxCases = (seeds: readonly number[]): readonly CalcTaxCase[] => {
  const fixedRaw: readonly {
    readonly subtotal: bigint;
    readonly rateDigits: bigint;
    readonly rateScale: number;
  }[] = [
    { subtotal: 99n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 100n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 1500n, rateDigits: 82n, rateScale: 1 },
    { subtotal: 1000n, rateDigits: 825n, rateScale: 2 },
    { subtotal: 1000n, rateDigits: 105n, rateScale: 1 },
    { subtotal: 1000n, rateDigits: 8n, rateScale: 0 },
    { subtotal: 1000n, rateDigits: 0n, rateScale: 0 },
    { subtotal: 1000n, rateDigits: 1n, rateScale: 2 },
    { subtotal: 0n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 0n, rateDigits: 0n, rateScale: 0 },
    { subtotal: -1n, rateDigits: 10n, rateScale: 0 },
    { subtotal: -1000n, rateDigits: 0n, rateScale: 0 },
    { subtotal: 1000n, rateDigits: -1n, rateScale: 0 },
    { subtotal: 1000n, rateDigits: -10n, rateScale: 1 },
    { subtotal: -100n, rateDigits: -10n, rateScale: 0 },
    { subtotal: MAX_SAFE_INT_BIGINT, rateDigits: 0n, rateScale: 0 },
    { subtotal: MAX_SAFE_INT_BIGINT, rateDigits: 10n, rateScale: 0 },
    { subtotal: MAX_SAFE_INT_BIGINT, rateDigits: 100n, rateScale: 0 },
    { subtotal: MAX_SAFE_INT_BIGINT, rateDigits: 101n, rateScale: 0 },
    { subtotal: 8188362958855446n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 8188362958855447n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 8188362958855448n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 1n << 53n, rateDigits: 10n, rateScale: 0 },
    { subtotal: 100000000n, rateDigits: 1n, rateScale: 7 },
  ].map(({ subtotal, rateDigits, rateScale }) => ({ subtotal, rateDigits, rateScale }));
  const fixed: readonly CalcTaxCase[] = fixedRaw.map((entry) => ({
    subtotal: formatBigIntDecimal(entry.subtotal),
    rateDigits: formatBigIntDecimal(entry.rateDigits),
    rateScale: newNonNegInt(entry.rateScale),
  }));
  const generated: readonly CalcTaxCase[] = Array.from(
    { length: Math.floor(seeds.length / 2) },
    (_, index) => {
      const r1 = seeds[index * 2] ?? 1;
      const r2 = seeds[index * 2 + 1] ?? 1;
      const subtotal =
        index % 10 === 0
          ? -BigInt((r1 % 10000) + 1)
          : index % 10 === 1
            ? MAX_SAFE_INT_BIGINT - BigInt(r1 % 1_000_000)
            : index % 10 === 2
              ? 8188362958855440n + BigInt(r1 % 30)
              : BigInt(r1 % 100_000_000);
      const rateScale = r2 % 5;
      const rateDigits = index % 13 === 0 ? -BigInt((r2 % 100) + 1) : BigInt((r2 >>> 3) % 2500);
      return {
        subtotal: formatBigIntDecimal(subtotal),
        rateDigits: formatBigIntDecimal(rateDigits),
        rateScale: newNonNegInt(rateScale),
      };
    },
  );
  return [...fixed, ...generated].filter(
    (entry) =>
      isExactJsIntegerString(entry.subtotal) &&
      isExactJsDecimal({ digits: entry.rateDigits, scale: entry.rateScale }),
  );
};

const newMaxInvoiceLine = (): InvoiceLineInput => ({
  unitPrice: formatNumberDecimal(MAX_UNIT_PRICE),
  quantity: formatNumberDecimal(MAX_LINE_QUANTITY),
});

const buildInvoiceTotalWithTaxCases = (
  seeds: readonly number[],
): readonly InvoiceTotalWithTaxCase[] => {
  const lines818: readonly InvoiceLineInput[] = Array.from({ length: 818 }, newMaxInvoiceLine);
  const lines819: readonly InvoiceLineInput[] = Array.from({ length: 819 }, newMaxInvoiceLine);
  const fixed: readonly InvoiceTotalWithTaxCase[] = [
    { lines: [], rateDigits: newNonNegInt(10), rateScale: newNonNegInt(0) },
    { lines: lines818, rateDigits: newNonNegInt(10), rateScale: newNonNegInt(0) },
    { lines: lines819, rateDigits: newNonNegInt(10), rateScale: newNonNegInt(0) },
    { lines: lines818, rateDigits: newNonNegInt(8), rateScale: newNonNegInt(0) },
    { lines: lines819, rateDigits: newNonNegInt(8), rateScale: newNonNegInt(0) },
    { lines: lines818, rateDigits: newNonNegInt(1000), rateScale: newNonNegInt(2) },
    {
      lines: [
        { unitPrice: formatNumberDecimal(1000), quantity: formatNumberDecimal(3) },
        { unitPrice: formatNumberDecimal(499), quantity: formatNumberDecimal(2) },
      ],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
    {
      lines: [{ unitPrice: formatNumberDecimal(0), quantity: formatNumberDecimal(1) }],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
    {
      lines: [{ unitPrice: formatNumberDecimal(-1), quantity: formatNumberDecimal(1) }],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
    {
      lines: [{ unitPrice: formatNumberDecimal(100), quantity: formatNumberDecimal(0) }],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
    {
      lines: [
        { unitPrice: formatNumberDecimal(MAX_UNIT_PRICE + 1), quantity: formatNumberDecimal(1) },
      ],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
    {
      lines: [
        {
          unitPrice: formatNumberDecimal(100),
          quantity: formatNumberDecimal(MAX_LINE_QUANTITY + 1),
        },
      ],
      rateDigits: newNonNegInt(10),
      rateScale: newNonNegInt(0),
    },
  ];
  const generated: readonly InvoiceTotalWithTaxCase[] = Array.from(
    { length: 160 },
    (_outer, index) => {
      const lineCount = ((seeds[index] ?? 1) % 6) + 1;
      const lines: readonly InvoiceLineInput[] = Array.from(
        { length: lineCount },
        (_inner, pos) => {
          const r1 = seeds[(index * 11 + pos * 2) % seeds.length] ?? 1;
          const r2 = seeds[(index * 11 + pos * 2 + 1) % seeds.length] ?? 1;
          return {
            unitPrice: formatNumberDecimal(r1 % (MAX_UNIT_PRICE + 1)),
            quantity: formatNumberDecimal((r2 % MAX_LINE_QUANTITY) + 1),
          };
        },
      );
      const rateSeed = seeds[(index * 13) % seeds.length] ?? 10;
      const rateScale = rateSeed % 4;
      const rateDigits = (rateSeed >>> 2) % 2000;
      return {
        lines,
        rateDigits: newNonNegInt(rateDigits),
        rateScale: newNonNegInt(rateScale),
      };
    },
  );
  return [...fixed, ...generated].filter((entry) =>
    isExactJsDecimal({ digits: String(entry.rateDigits), scale: entry.rateScale }),
  );
};

const buildQaVerdictCases = (): readonly QaVerdictCase[] => {
  const outcomes: readonly { readonly ok: boolean; readonly category: QaVerdictCategoryInput }[] = [
    { ok: true, category: 'ok' },
    { ok: false, category: 'check_failed' },
    { ok: false, category: 'usage_error' },
    { ok: false, category: 'infra_error' },
    { ok: false, category: 'app_setup_error' },
    { ok: false, category: 'lock_unavailable' },
    { ok: false, category: 'guard_violation' },
    { ok: false, category: 'interrupted' },
  ];
  const pendingCounts = [0, 1, 3];
  const evaluatedCoverages: readonly QaCoverageInput[] = [0, 1, 4].flatMap((total) =>
    [0, 1, 2].flatMap((untestedCount) =>
      [0, 1, 2].map(
        (unreadableCount): QaCoverageInput => ({
          status: 'evaluated',
          total: newNonNegInt(total),
          untestedCount: newNonNegInt(untestedCount),
          unreadableCount: newNonNegInt(unreadableCount),
        }),
      ),
    ),
  );
  const coverages: readonly QaCoverageInput[] = [{ status: 'unavailable' }, ...evaluatedCoverages];
  return outcomes.flatMap((outcome) =>
    pendingCounts.flatMap((pendingCount) =>
      coverages.map((coverage) => ({
        ok: outcome.ok,
        category: outcome.category,
        pendingCount: newNonNegInt(pendingCount),
        coverage,
      })),
    ),
  );
};

const buildOpenApiAccessCases = (): readonly OpenApiAccessCase[] => {
  const openApiInputs: readonly OpenApiAccessInput[] = [
    'public',
    [],
    [''].map(newRoleString),
    ['admin', ''].map(newRoleString),
    ['', 'viewer'].map(newRoleString),
    ['admin'].map(newRoleString),
    ['viewer'].map(newRoleString),
    ['accounting'].map(newRoleString),
    ['admin', 'admin'].map(newRoleString),
    ['admin', 'viewer'].map(newRoleString),
    ['viewer', 'admin'].map(newRoleString),
    ['viewer', 'admin', 'viewer'].map(newRoleString),
    ['admin', 'accounting', 'viewer'].map(newRoleString),
    ['viewer', 'accounting', 'admin', 'admin'].map(newRoleString),
    ['owner'].map(newRoleString),
    ['member', 'owner'].map(newRoleString),
    ['a', 'b', 'c'].map(newRoleString),
    ['c', 'b', 'a'].map(newRoleString),
  ];
  const featureMapRoleSets: readonly (readonly FormalRoleString[])[] = [
    [],
    ['admin'].map(newRoleString),
    ['viewer'].map(newRoleString),
    ['accounting'].map(newRoleString),
    ['admin', 'admin'].map(newRoleString),
    ['admin', 'viewer'].map(newRoleString),
    ['viewer', 'admin'].map(newRoleString),
    ['viewer', 'admin', 'viewer'].map(newRoleString),
    ['admin', 'accounting', 'viewer'].map(newRoleString),
    ['owner'].map(newRoleString),
    ['member', 'owner'].map(newRoleString),
    ['a', 'b', 'c'].map(newRoleString),
    ['a', 'b'].map(newRoleString),
    ['admin', 'owner'].map(newRoleString),
  ];
  return openApiInputs.flatMap((openApi) =>
    featureMapRoleSets.map((featureMapRoles) => ({
      openApi,
      featureMapRoles,
    })),
  );
};

const ALL_FORMAL_APP_ERROR_KINDS: readonly FormalAppErrorKind[] = [
  'InvalidArgument',
  'FailedPrecondition',
  'Unauthenticated',
  'PermissionDenied',
  'NotFound',
  'AlreadyExists',
  'StateConflict',
  'Aborted',
  'Internal',
  'Unavailable',
];

const ERROR_SENTINEL_MESSAGE = 'formal-sentinel-secret';

const buildPaginationCases = (seeds: readonly number[]): readonly PaginationCase[] => {
  const pageBoundaries: readonly bigint[] = [
    -1n,
    0n,
    1n,
    2n,
    3n,
    5n,
    BigInt(MAX_PAGE_NUMBER),
    BigInt(MAX_PAGE_NUMBER) + 1n,
  ];
  const limitBoundaries: readonly bigint[] = [
    -1n,
    0n,
    1n,
    3n,
    20n,
    BigInt(MAX_PAGE_LIMIT),
    BigInt(MAX_PAGE_LIMIT) + 1n,
  ];
  const totalBoundaries: readonly bigint[] = [
    -1n,
    0n,
    1n,
    20n,
    21n,
    100n,
    MAX_SAFE_INT_BIGINT,
    1n << 53n,
  ];
  const listLens: readonly number[] = [0, 1, 5, 25, 105];
  const boundaryCases: readonly PaginationCase[] = pageBoundaries.flatMap((page, pIdx) =>
    limitBoundaries.flatMap((limit, lIdx) =>
      totalBoundaries.map((total, tIdx) => ({
        page: formatBigIntDecimal(page),
        limit: formatBigIntDecimal(limit),
        total: formatBigIntDecimal(total),
        listLen: newNonNegInt(listLens[(pIdx + lIdx + tIdx) % listLens.length] ?? 0),
      })),
    ),
  );
  const generated: readonly PaginationCase[] = Array.from({ length: 1900 }, (_, index) => {
    const r1 = seeds[(index * 3) % seeds.length] ?? 1;
    const r2 = seeds[(index * 3 + 1) % seeds.length] ?? 1;
    const r3 = seeds[(index * 3 + 2) % seeds.length] ?? 1;
    const page: bigint =
      index % 17 === 0
        ? 0n
        : index % 17 === 1
          ? -BigInt((r1 % 10) + 1)
          : index % 17 === 2
            ? BigInt(MAX_PAGE_NUMBER) + BigInt((r1 % 50) + 1)
            : index % 17 === 3
              ? BigInt(MAX_PAGE_NUMBER) - BigInt(r1 % 50)
              : BigInt((r1 % 15) + 1);
    const limit: bigint =
      index % 19 === 0
        ? 0n
        : index % 19 === 1
          ? BigInt(MAX_PAGE_LIMIT) + BigInt((r2 % 20) + 1)
          : BigInt((r2 % MAX_PAGE_LIMIT) + 1);
    const total: bigint =
      index % 23 === 0
        ? -BigInt((r3 % 10) + 1)
        : index % 23 === 1
          ? 0n
          : index % 23 === 2
            ? MAX_SAFE_INT_BIGINT - BigInt(r3 % 500)
            : index % 23 === 3
              ? 1n << 53n
              : BigInt(r3 % 5000);
    const listLen = ((r1 ^ r2 ^ r3) >>> 0) % 121;
    return {
      page: formatBigIntDecimal(page),
      limit: formatBigIntDecimal(limit),
      total: formatBigIntDecimal(total),
      listLen: newNonNegInt(listLen),
    };
  });
  return [...boundaryCases, ...generated].filter(
    (entry) =>
      isExactJsIntegerString(entry.page) &&
      isExactJsIntegerString(entry.limit) &&
      isExactJsIntegerString(entry.total),
  );
};

const buildHttpErrorMappingCases = (): readonly FormalAppErrorKind[] => [
  ...ALL_FORMAL_APP_ERROR_KINDS,
];

export const buildFormalConformanceSuite = (): FormalConformanceSuite => {
  const prngValues = collectPrngValues({ seed: PRNG_INITIAL_SEED, count: 6000 });
  return {
    parseMoney: buildParseMoneyCases(prngValues.slice(0, 320)),
    unitPriceAndQuantity: buildUnitPriceAndQuantityCases(prngValues.slice(320, 620)),
    addMoney: buildAddMoneyCases(prngValues.slice(620, 1420)),
    multiplyMoney: buildMultiplyMoneyCases(prngValues.slice(1420, 2420)),
    sumMoney: buildSumMoneyCases(prngValues.slice(2420, 2820)),
    calcTax: buildCalcTaxCases(prngValues.slice(2820, 3620)),
    calcTotalWithTax: buildCalcTaxCases(prngValues.slice(3620, 4400)),
    invoiceTotalWithTax: buildInvoiceTotalWithTaxCases(prngValues.slice(100, 1100)),
    qaVerdict: buildQaVerdictCases(),
    openApiAccess: buildOpenApiAccessCases(),
    pagination: buildPaginationCases(prngValues.slice(4400, 6000)),
    httpErrorMapping: buildHttpErrorMappingCases(),
  };
};

const evaluateQaVerdictCase = (item: QaVerdictCase): QaReportVerdict => {
  const coverage =
    item.coverage.status === 'unavailable'
      ? {
          status: 'unavailable',
          reason: 'featuremap_unavailable',
          message: 'formal conformance',
        }
      : {
          status: 'evaluated',
          total: item.coverage.total,
          covered: [],
          mismatched: [],
          untested: Array.from({ length: item.coverage.untestedCount }, (_, index) => ({
            id: `unauthenticated:GET /api/items/${index + 1}`,
            featureIds: ['items.list'],
            apiFeature: 'items',
            method: 'GET',
            route: '/api/items',
            kind: 'unauthenticated',
            category: 'R',
            role: null,
            expect: { status: 401, code: 'UNAUTHENTICATED' },
          })),
          unreadable: Array.from({ length: item.coverage.unreadableCount }, (_, index) => ({
            caseKey: `e2e/qa/items.qa.spec.ts:${index + 1}:case`,
            testId: null,
            reason: 'invalid_json',
          })),
        };
  const pending = Array.from({ length: item.pendingCount }, (_, index) => `A${index + 1}`);
  const baseFields = {
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    runId: FIXED_RUN_ID,
    git: { sha: FIXED_SHA, dirty: false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [{ name: 'PREFLIGHT', ok: true, durationMs: 1 }],
    guard: {
      ok: item.category !== 'guard_violation',
      qaSha: FIXED_QA_SHA,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: item.ok,
      skipped: 0,
    },
    tests: {
      listed: 1,
      executed: 1,
      passed: item.ok ? 1 : 0,
      failed: item.ok ? 0 : 1,
      skipped: 0,
      failedIds: [],
      pending,
      titleWarnings: [],
      failures: [],
      cases: [],
    },
    coverage,
    teardown: { ok: true },
  };
  const report = newQaRunReport(
    item.ok
      ? {
          ...baseFields,
          ok: true,
          exitCode: 0,
          category: 'ok',
          error: null,
        }
      : {
          ...baseFields,
          ok: false,
          exitCode: item.category === 'guard_violation' ? 6 : 1,
          category: item.category,
          error: {
            phase: 'TEST',
            code: 'test_failed',
            message: 'formal conformance test failure',
          },
        },
  );
  return classifyQaReportVerdict(report);
};

const evaluateOpenApiAccessCase = (item: OpenApiAccessCase): OpenApiAccessResult => {
  const doc: OpenApiDocument = {
    paths: {
      '/api/items': {
        get: {
          'x-keel-access': item.openApi,
        },
      },
    },
  };
  const api = newFeatureApiEndpoint(item.featureMapRoles);
  const issues = describeOpenApiAccessDrift(doc, [api]);
  if (issues.length === 0) {
    return 'ok';
  }
  return issues.some((issue) => issue.includes('x-keel-access の値が不正'))
    ? 'invalidAccess'
    : 'roleMismatch';
};

const newAppErrorForKind = (kind: FormalAppErrorKind): AppError => {
  switch (kind) {
    case 'InvalidArgument':
      return newInvalidArgumentError(ERROR_SENTINEL_MESSAGE, []);
    case 'FailedPrecondition':
      return newFailedPreconditionError(ERROR_SENTINEL_MESSAGE);
    case 'Unauthenticated':
      return newUnauthenticatedError(ERROR_SENTINEL_MESSAGE);
    case 'PermissionDenied':
      return newPermissionDeniedError(ERROR_SENTINEL_MESSAGE);
    case 'NotFound':
      return newNotFoundError(ERROR_SENTINEL_MESSAGE);
    case 'AlreadyExists':
      return newAlreadyExistsError(ERROR_SENTINEL_MESSAGE);
    case 'StateConflict':
      return newStateConflictError(ERROR_SENTINEL_MESSAGE);
    case 'Aborted':
      return newAbortedError(ERROR_SENTINEL_MESSAGE);
    case 'Internal':
      return newInternalError(new Error(ERROR_SENTINEL_MESSAGE));
    case 'Unavailable':
      return newUnavailableError(ERROR_SENTINEL_MESSAGE);
  }
};

const evaluatePaginationCase = (item: PaginationCase): PaginationResult | null =>
  parsePaginationQuery({ page: Number(item.page), limit: Number(item.limit) }).match(
    (query) => {
      const offset = getPaginationOffset(query);
      const slice: readonly FormalNonNegInt[] =
        offset >= item.listLen
          ? []
          : Array.from({ length: item.listLen }, (_, index) => newNonNegInt(index)).slice(
              offset,
              offset + query.limit,
            );
      const totalPages = parseTotalCount(Number(item.total)).match(
        (total) =>
          formatNumberDecimal(
            buildPaginatedResponse({ items: slice, query, total }).pagination.totalPages,
          ),
        () => null,
      );
      return {
        page: formatNumberDecimal(query.page),
        limit: formatNumberDecimal(query.limit),
        offset: formatNumberDecimal(offset),
        totalPages,
        slice,
      };
    },
    () => null,
  );

const evaluateHttpErrorMappingCase = (kind: FormalAppErrorKind): HttpErrorMappingResult => {
  const mapped = HTTP_ERROR_MAPPING[kind];
  const response = toHttpResponse(newAppErrorForKind(kind));
  const matchesTable =
    response.status === mapped.status && response.body.error.retryable === mapped.retryable;
  return {
    status: newNonNegInt(matchesTable ? response.status : 0),
    retryable: response.body.error.retryable,
    masksMessage: !response.body.error.message.includes(ERROR_SENTINEL_MESSAGE),
  };
};

export const evaluateTypeScriptConformanceSuite = (
  suite: FormalConformanceSuite,
): FormalEvaluationOutput => {
  const constants: FormalConstants = {
    maxSafeYen: formatNumberDecimal(Number.MAX_SAFE_INTEGER),
    minSafeYen: formatNumberDecimal(Number.MIN_SAFE_INTEGER),
    maxUnitPrice: formatNumberDecimal(MAX_UNIT_PRICE),
    maxLineQuantity: formatNumberDecimal(MAX_LINE_QUANTITY),
    defaultTaxRatePercent: formatNumberDecimal(DEFAULT_TAX_RATE_PERCENT),
  };

  return {
    constants,
    parseMoney: suite.parseMoney.map((raw) => formatMoneyResult(parseMoney(Number(raw)))),
    unitPriceAndQuantity: suite.unitPriceAndQuantity.map((item) =>
      formatMoneyResult(
        validateZodSchema(UnitPriceSchema, Number(item.unitPrice)).andThen((unitPrice) =>
          validateZodSchema(LineQuantitySchema, Number(item.lineQuantity)).andThen((quantity) =>
            moneyFromUnitPrice(unitPrice).andThen((money) => multiplyMoney(money, quantity)),
          ),
        ),
      ),
    ),
    addMoney: suite.addMoney.map((item) =>
      formatMoneyResult(
        parseMoney(Number(item.a)).andThen((a) =>
          parseMoney(Number(item.b)).andThen((b) => addMoney(a, b)),
        ),
      ),
    ),
    multiplyMoney: suite.multiplyMoney.map((item) =>
      formatMoneyResult(
        parseMoney(Number(item.amount)).andThen((amount) =>
          multiplyMoney(amount, formatDecimalNumber({ digits: item.digits, scale: item.scale })),
        ),
      ),
    ),
    sumMoney: suite.sumMoney.map((items) =>
      formatMoneyResult(
        Result.combine(items.map((raw) => parseMoney(Number(raw)))).andThen((monies) =>
          sumMoney(monies),
        ),
      ),
    ),
    calcTax: suite.calcTax.map((item) =>
      formatMoneyResult(
        parseMoney(Number(item.subtotal)).andThen((subtotal) =>
          calcTax(
            subtotal,
            formatDecimalNumber({ digits: item.rateDigits, scale: item.rateScale }),
          ),
        ),
      ),
    ),
    calcTotalWithTax: suite.calcTotalWithTax.map((item) =>
      formatBreakdownResult(
        parseMoney(Number(item.subtotal)).andThen((subtotal) =>
          calcTotalWithTax(
            subtotal,
            formatDecimalNumber({ digits: item.rateDigits, scale: item.rateScale }),
          ),
        ),
      ),
    ),
    invoiceTotalWithTax: suite.invoiceTotalWithTax.map((item) =>
      formatBreakdownResult(
        Result.combine(
          item.lines.map((line) =>
            validateZodSchema(UnitPriceSchema, Number(line.unitPrice)).andThen((unitPrice) =>
              validateZodSchema(LineQuantitySchema, Number(line.quantity)).andThen((quantity) =>
                moneyFromUnitPrice(unitPrice).andThen((money) => multiplyMoney(money, quantity)),
              ),
            ),
          ),
        )
          .andThen((lineAmounts) => sumMoney(lineAmounts))
          .andThen((subtotal) =>
            calcTotalWithTax(
              subtotal,
              formatDecimalNumber({ digits: String(item.rateDigits), scale: item.rateScale }),
            ),
          ),
      ),
    ),
    qaVerdict: suite.qaVerdict.map(evaluateQaVerdictCase),
    openApiAccess: suite.openApiAccess.map(evaluateOpenApiAccessCase),
    pagination: suite.pagination.map(evaluatePaginationCase),
    httpErrorMapping: suite.httpErrorMapping.map(evaluateHttpErrorMappingCase),
  };
};

const compareSeries = (params: {
  readonly category: FormalCategoryName;
  readonly expected: readonly unknown[];
  readonly actual: readonly unknown[];
}): readonly FormalMismatch[] => {
  const maxLength = Math.max(params.expected.length, params.actual.length);
  return Array.from({ length: maxLength }, (_, index) => {
    const expectedJson = JSON.stringify(params.expected[index] ?? null);
    const actualJson = JSON.stringify(params.actual[index] ?? null);
    return expectedJson === actualJson
      ? null
      : {
          category: params.category,
          index: newNonNegInt(index),
          expected: newSerializedValue(expectedJson),
          actual: newSerializedValue(actualJson),
        };
  }).flatMap((item) => (item === null ? [] : [item]));
};

const constantValues = (constants: FormalConstants): readonly string[] => [
  constants.maxSafeYen,
  constants.minSafeYen,
  constants.maxUnitPrice,
  constants.maxLineQuantity,
  constants.defaultTaxRatePercent,
];

export const compareFormalConformanceOutputs = (
  input: FormalCompareInput,
): FormalComparisonReport => {
  const { leanOutput, tsOutput } = input;
  const mismatches: readonly FormalMismatch[] = [
    ...compareSeries({
      category: 'constants',
      expected: constantValues(leanOutput.constants),
      actual: constantValues(tsOutput.constants),
    }),
    ...compareSeries({
      category: 'parseMoney',
      expected: leanOutput.parseMoney,
      actual: tsOutput.parseMoney,
    }),
    ...compareSeries({
      category: 'unitPriceAndQuantity',
      expected: leanOutput.unitPriceAndQuantity,
      actual: tsOutput.unitPriceAndQuantity,
    }),
    ...compareSeries({
      category: 'addMoney',
      expected: leanOutput.addMoney,
      actual: tsOutput.addMoney,
    }),
    ...compareSeries({
      category: 'multiplyMoney',
      expected: leanOutput.multiplyMoney,
      actual: tsOutput.multiplyMoney,
    }),
    ...compareSeries({
      category: 'sumMoney',
      expected: leanOutput.sumMoney,
      actual: tsOutput.sumMoney,
    }),
    ...compareSeries({
      category: 'calcTax',
      expected: leanOutput.calcTax,
      actual: tsOutput.calcTax,
    }),
    ...compareSeries({
      category: 'calcTotalWithTax',
      expected: leanOutput.calcTotalWithTax,
      actual: tsOutput.calcTotalWithTax,
    }),
    ...compareSeries({
      category: 'invoiceTotalWithTax',
      expected: leanOutput.invoiceTotalWithTax,
      actual: tsOutput.invoiceTotalWithTax,
    }),
    ...compareSeries({
      category: 'qaVerdict',
      expected: leanOutput.qaVerdict,
      actual: tsOutput.qaVerdict,
    }),
    ...compareSeries({
      category: 'openApiAccess',
      expected: leanOutput.openApiAccess,
      actual: tsOutput.openApiAccess,
    }),
    ...compareSeries({
      category: 'pagination',
      expected: leanOutput.pagination,
      actual: tsOutput.pagination,
    }),
    ...compareSeries({
      category: 'httpErrorMapping',
      expected: leanOutput.httpErrorMapping,
      actual: tsOutput.httpErrorMapping,
    }),
  ];

  const totalCases =
    5 +
    leanOutput.parseMoney.length +
    leanOutput.unitPriceAndQuantity.length +
    leanOutput.addMoney.length +
    leanOutput.multiplyMoney.length +
    leanOutput.sumMoney.length +
    leanOutput.calcTax.length +
    leanOutput.calcTotalWithTax.length +
    leanOutput.invoiceTotalWithTax.length +
    leanOutput.qaVerdict.length +
    leanOutput.openApiAccess.length +
    leanOutput.pagination.length +
    leanOutput.httpErrorMapping.length;

  return {
    ok: mismatches.length === 0,
    totalCases: newNonNegInt(totalCases),
    mismatchCount: newNonNegInt(mismatches.length),
    mismatches,
  };
};

const replaceFirst = <T>(params: {
  readonly items: readonly T[];
  readonly predicate: (item: T) => boolean;
  readonly replacement: T;
}): readonly T[] => {
  const targetIndex = params.items.findIndex(params.predicate);
  if (targetIndex === -1) {
    return params.items;
  }
  return params.items.map((item, index) => (index === targetIndex ? params.replacement : item));
};

const evaluateSingleMutation = (params: {
  readonly id: FormalMutationId;
  readonly category: FormalCategoryName;
  readonly leanOutput: FormalEvaluationOutput;
  readonly mutatedOutput: FormalEvaluationOutput;
}): FormalMutationCheckResult => {
  const comparison = compareFormalConformanceOutputs({
    leanOutput: params.leanOutput,
    tsOutput: params.mutatedOutput,
  });
  const caught =
    !comparison.ok && comparison.mismatches.some((item) => item.category === params.category);
  return {
    id: params.id,
    category: params.category,
    caught,
    mismatchCount: comparison.mismatchCount,
  };
};

export const verifySelfCheckMutations = (
  leanOutput: FormalEvaluationOutput,
): FormalMutationReport => {
  const mutations: readonly FormalMutationCheckResult[] = [
    evaluateSingleMutation({
      id: 'constant_max_unit_price',
      category: 'constants',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        constants: {
          ...leanOutput.constants,
          maxUnitPrice: formatBigIntDecimal(BigInt(leanOutput.constants.maxUnitPrice) + 1n),
        },
      },
    }),
    evaluateSingleMutation({
      id: 'negative_trunc_floor',
      category: 'multiplyMoney',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        multiplyMoney: replaceFirst({
          items: leanOutput.multiplyMoney,
          predicate: (value) => value === '-1',
          replacement: newDecimalIntString('-2'),
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'tax_half_up_round',
      category: 'calcTax',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        calcTax: replaceFirst({
          items: leanOutput.calcTax,
          predicate: (value) => value === '9',
          replacement: newDecimalIntString('10'),
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'ignore_819_overflow',
      category: 'invoiceTotalWithTax',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        invoiceTotalWithTax: replaceFirst({
          items: leanOutput.invoiceTotalWithTax,
          predicate: (value) => value === null,
          replacement: {
            subtotal: newDecimalIntString('8189918018100819'),
            tax: newDecimalIntString('818991801810081'),
            total: newDecimalIntString('9008909819910900'),
          },
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'qa_pending_as_passed',
      category: 'qaVerdict',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        qaVerdict: replaceFirst({
          items: leanOutput.qaVerdict,
          predicate: (value) => value === 'passed_with_pending',
          replacement: 'passed',
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'openapi_empty_as_ok',
      category: 'openApiAccess',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        openApiAccess: replaceFirst({
          items: leanOutput.openApiAccess,
          predicate: (value) => value === 'invalidAccess',
          replacement: 'ok',
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'pagination_zero_total_one_page',
      category: 'pagination',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        pagination: replaceFirst({
          items: leanOutput.pagination,
          predicate: (value) => value !== null && value.totalPages === '0',
          replacement: {
            page: newDecimalIntString('1'),
            limit: newDecimalIntString('20'),
            offset: newDecimalIntString('0'),
            totalPages: newDecimalIntString('1'),
            slice: [],
          },
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'pagination_offset_off_by_one',
      category: 'pagination',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        pagination: replaceFirst({
          items: leanOutput.pagination,
          predicate: (value) => value !== null && value.offset === '0',
          replacement: {
            page: newDecimalIntString('1'),
            limit: newDecimalIntString('1'),
            offset: newDecimalIntString('1'),
            totalPages: newDecimalIntString('0'),
            slice: [],
          },
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'http_error_internal_retryable',
      category: 'httpErrorMapping',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        httpErrorMapping: replaceFirst({
          items: leanOutput.httpErrorMapping,
          predicate: (value) => value.status === 500 && !value.retryable && value.masksMessage,
          replacement: {
            status: newNonNegInt(500),
            retryable: true,
            masksMessage: true,
          },
        }),
      },
    }),
    evaluateSingleMutation({
      id: 'http_error_aborted_not_retryable',
      category: 'httpErrorMapping',
      leanOutput,
      mutatedOutput: {
        ...leanOutput,
        httpErrorMapping: replaceFirst({
          items: leanOutput.httpErrorMapping,
          predicate: (value) => value.status === 409 && value.retryable && !value.masksMessage,
          replacement: {
            status: newNonNegInt(409),
            retryable: false,
            masksMessage: false,
          },
        }),
      },
    }),
  ];

  const mutationsCaught = mutations.filter((item) => item.caught).length;
  return {
    ok: mutationsCaught === mutations.length,
    totalMutations: newNonNegInt(mutations.length),
    mutationsCaught: newNonNegInt(mutationsCaught),
    results: mutations,
  };
};
