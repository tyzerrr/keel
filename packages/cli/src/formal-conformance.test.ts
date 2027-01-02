import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppError, AuthContext, IdempotencyStore } from '@keel/runtime';
import {
  authorize,
  createMemoryIdempotencyStore,
  hashIdempotencyPayload,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyFencingTokenSchema,
  IdempotencyKeySchema,
  IdempotencyLeaseDurationMsSchema,
  IdempotencyRequestHashSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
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
  parseRecordVersion,
  parseTenantId,
  parseUserId,
} from '@keel/runtime';
import { createKeelApp, keelMutationRoute, keelPublicRoute, keelRoute } from '@keel/runtime/http';
import { createFakeKeelDatabase } from '@keel/runtime/testing';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildFormalConformanceSuite,
  compareFormalConformanceOutputs,
  evaluateTypeScriptConformanceSuite,
  verifySelfCheckMutations,
} from './formal-conformance.ts';
import type {
  FormalAppErrorKind,
  FormalExtendedOracleResponse,
  FormalIdempotencyStepOutcome,
  FormalProtectedRouteGateResult,
  FormalScopedRepoRowResult,
} from './formal-conformance.type.ts';
import {
  FormalComparisonReportSchema,
  FormalConformanceSuiteSchema,
  FormalEvaluationOutputSchema,
  FormalExtendedOracleResponseSchema,
  FormalMutationReportSchema,
  FormalNonNegIntSchema,
} from './formal-conformance.type.ts';

const ORACLE_BIN_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../formal/.lake/build/bin/keel-formal-oracle',
);

const MAX_ORACLE_BUFFER_BYTES = 64 * 1024 * 1024;

const newNonNeg = (value: number) => FormalNonNegIntSchema.parse(value);

const runExtendedOracle = (
  extra: Readonly<Record<string, unknown>>,
): Extract<FormalExtendedOracleResponse, { readonly ok: true }> => {
  const emptyV1 = {
    parseMoney: [],
    unitPriceAndQuantity: [],
    addMoney: [],
    multiplyMoney: [],
    sumMoney: [],
    calcTax: [],
    calcTotalWithTax: [],
    invoiceTotalWithTax: [],
    qaVerdict: [],
    openApiAccess: [],
    pagination: [],
    httpErrorMapping: [],
    ...extra,
  };
  const stdout = execFileSync(ORACLE_BIN_PATH, [], {
    input: JSON.stringify(emptyV1),
    encoding: 'utf8',
    maxBuffer: MAX_ORACLE_BUFFER_BYTES,
  });
  const parsed = FormalExtendedOracleResponseSchema.parse(JSON.parse(stdout));
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed;
};

type TestIdempotencyStep =
  | {
      readonly op: 'acquire';
      readonly nowMs: string;
      readonly tenantId: number;
      readonly scope: string;
      readonly key: string;
      readonly requestHash: string;
    }
  | {
      readonly op: 'complete';
      readonly txTenantId: number;
      readonly tenantId: number;
      readonly scope: string;
      readonly key: string;
      readonly requestHash: string;
      readonly fencingToken: number;
      readonly status: number;
      readonly body: string;
    }
  | {
      readonly op: 'release';
      readonly tenantId: number;
      readonly scope: string;
      readonly key: string;
      readonly requestHash: string;
      readonly fencingToken: number;
    };

type TestIdempotencyTrace = {
  readonly leaseDurationMs: number;
  readonly steps: readonly TestIdempotencyStep[];
};

const makeAuth = <TRole extends string>(params: {
  readonly tenantId: number;
  readonly role: TRole;
}): AuthContext<TRole> => ({
  tenantId: parseTenantId(`tenant-${params.tenantId}`)._unsafeUnwrap(),
  userId: parseUserId(`user-${params.tenantId}`)._unsafeUnwrap(),
  role: params.role,
});

const makeHash = (tag: string) =>
  hashIdempotencyPayload({
    method: 'POST',
    path: '/api/items',
    bodyBytes: new TextEncoder().encode(tag),
  });

const buildIdempotencyTraces = (): readonly TestIdempotencyTrace[] => {
  const leaseMs = 60_000;
  const hashA = makeHash('{"payload":"A"}');
  const hashB = makeHash('{"payload":"B"}');
  const hashC = makeHash('{"payload":"C"}');
  const hashes = [hashA, hashB, hashC] as const;

  return Array.from({ length: 320 }, (_, index): TestIdempotencyTrace => {
    const baseMs = 1_700_000_000_000 + index * 10_000;
    const tenant1 = (index % 3) + 1;
    const tenant2 = ((index + 1) % 3) + 1;
    const scope1 = index % 2 === 0 ? 'POST:/api/invoices' : 'PATCH:/api/clients';
    const scope2 = 'DELETE:/api/invoices';
    const key1 = `idem-key-${index}`;
    const key2 = `idem-other-${index}`;
    const h1 = hashes[index % 3] ?? hashA;
    const h2 = hashes[(index + 1) % 3] ?? hashB;
    const mode = index % 5;

    if (mode === 0) {
      return {
        leaseDurationMs: leaseMs,
        steps: [
          {
            op: 'acquire',
            nowMs: String(baseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs - 1),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 100),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'complete',
            txTenantId: tenant2,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 2,
            status: 201,
            body: '{"id":1}',
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
            status: 201,
            body: '{"stale":true}',
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 2,
            status: 201,
            body: `{"ok":${index}}`,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs * 10),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs * 10),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
        ],
      };
    }
    if (mode === 1) {
      return {
        leaseDurationMs: leaseMs,
        steps: [
          {
            op: 'acquire',
            nowMs: String(baseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 5),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 2,
            status: 200,
            body: `{"released":${index}}`,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 2,
            status: 200,
            body: '{"again":true}',
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 2,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 10),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
        ],
      };
    }
    if (mode === 2) {
      return {
        leaseDurationMs: leaseMs,
        steps: [
          {
            op: 'acquire',
            nowMs: String(baseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 10),
            tenantId: tenant2,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 20),
            tenantId: tenant1,
            scope: scope2,
            key: key1,
            requestHash: h2,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 30),
            tenantId: tenant1,
            scope: scope1,
            key: key2,
            requestHash: h2,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
            status: 200,
            body: '{"slot":1}',
          },
          {
            op: 'complete',
            txTenantId: tenant2,
            tenantId: tenant2,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 2,
            status: 201,
            body: '{"slot":2}',
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 40),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 40),
            tenantId: tenant2,
            scope: scope1,
            key: key1,
            requestHash: h2,
          },
        ],
      };
    }
    if (mode === 3) {
      return {
        leaseDurationMs: leaseMs,
        steps: [
          {
            op: 'acquire',
            nowMs: String(baseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs * 2 - 1),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs * 2),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 2,
            status: 200,
            body: '{"stale2":true}',
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 3,
            status: 204,
            body: '',
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + leaseMs * 3),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
        ],
      };
    }
    return {
      leaseDurationMs: leaseMs + (index % 10) * 1000,
      steps: [
        {
          op: 'complete',
          txTenantId: tenant1,
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h1,
          fencingToken: 1,
          status: 200,
          body: '{}',
        },
        {
          op: 'release',
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h1,
          fencingToken: 1,
        },
        {
          op: 'acquire',
          nowMs: String(baseMs),
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h1,
        },
        {
          op: 'complete',
          txTenantId: tenant1,
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h2,
          fencingToken: 1,
          status: 200,
          body: '{}',
        },
        {
          op: 'release',
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h2,
          fencingToken: 1,
        },
        {
          op: 'complete',
          txTenantId: tenant1,
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h1,
          fencingToken: 1,
          status: 202,
          body: '{"done":true}',
        },
        {
          op: 'acquire',
          nowMs: String(baseMs + 1000),
          tenantId: tenant1,
          scope: scope1,
          key: key1,
          requestHash: h1,
        },
      ],
    };
  });
};

const evaluateIdempotencyTraceInRuntime = async (
  trace: TestIdempotencyTrace,
): Promise<readonly FormalIdempotencyStepOutcome[]> => {
  let clockMs = 1_700_000_000_000;
  const now = (): Date => new Date(clockMs);
  const db = createFakeKeelDatabase({ now });
  const store: IdempotencyStore = createMemoryIdempotencyStore({
    leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(trace.leaseDurationMs),
    now,
  });

  const outcomes: FormalIdempotencyStepOutcome[] = [];
  for (const step of trace.steps) {
    const keyInput = {
      tenantId: parseTenantId(`tenant-${step.tenantId}`)._unsafeUnwrap(),
      scope: IdempotencyScopeSchema.parse(step.scope),
      key: IdempotencyKeySchema.parse(step.key),
      requestHash: IdempotencyRequestHashSchema.parse(step.requestHash),
    };
    if (step.op === 'acquire') {
      clockMs = Number(step.nowMs);
      const res = (await store.acquire(keyInput))._unsafeUnwrap();
      if (res.kind === 'acquired') {
        outcomes.push({
          kind: 'acquired',
          fencingToken: newNonNeg(Number(res.claim.fencingToken)),
        });
      } else if (res.kind === 'replay') {
        outcomes.push({
          kind: 'replay',
          status: newNonNeg(res.status),
          body: res.body,
        });
      } else if (res.kind === 'conflict') {
        outcomes.push({ kind: 'conflict' });
      } else {
        outcomes.push({ kind: 'inProgress' });
      }
    } else if (step.op === 'complete') {
      const txAuth = makeAuth({ tenantId: step.txTenantId, role: 'admin' });
      const res = await db.readWriteTransaction(txAuth, (tx) =>
        store.complete(tx, {
          ...keyInput,
          fencingToken: IdempotencyFencingTokenSchema.parse(String(step.fencingToken)),
          status: IdempotencyStatusCodeSchema.parse(step.status),
          body: IdempotencyResponseBodySchema.parse(step.body),
        }),
      );
      if (res.isErr()) {
        outcomes.push({ kind: 'tenantMismatch' });
      } else {
        outcomes.push({ kind: res.value.kind });
      }
    } else {
      const res = (
        await store.release({
          ...keyInput,
          fencingToken: IdempotencyFencingTokenSchema.parse(String(step.fencingToken)),
        })
      )._unsafeUnwrap();
      outcomes.push({ kind: res.kind });
    }
  }
  return outcomes;
};

const makeAppError = (kind: FormalAppErrorKind): AppError => {
  switch (kind) {
    case 'InvalidArgument':
      return newInvalidArgumentError('bad-input', []);
    case 'FailedPrecondition':
      return newFailedPreconditionError('precondition');
    case 'Unauthenticated':
      return newUnauthenticatedError('unauth');
    case 'PermissionDenied':
      return newPermissionDeniedError('denied');
    case 'NotFound':
      return newNotFoundError('missing');
    case 'AlreadyExists':
      return newAlreadyExistsError('exists');
    case 'StateConflict':
      return newStateConflictError('conflict');
    case 'Aborted':
      return newAbortedError('aborted');
    case 'Internal':
      return newInternalError(new Error('boom'));
    case 'Unavailable':
      return newUnavailableError('unavailable');
  }
};

type ProtectedGateCase = {
  readonly pathCanonical: boolean;
  readonly routeMatched: boolean;
  readonly allowedRoles: readonly [string, ...string[]];
  readonly callerRole: string | null;
  readonly inputValid: boolean;
  readonly handlerOutcome:
    | { readonly ok: true; readonly status: 200 | 201 }
    | { readonly ok: false; readonly kind: FormalAppErrorKind };
};

const buildProtectedGateCases = (): readonly ProtectedGateCase[] => {
  const roleSets: readonly (readonly [string, ...string[]])[] = [
    ['admin'],
    ['admin', 'member'],
    ['viewer'],
    ['accounting', 'admin'],
  ];
  const callerRoles: readonly (string | null)[] = [null, 'viewer', 'member', 'admin', 'accounting'];
  const outcomes: readonly ProtectedGateCase['handlerOutcome'][] = [
    { ok: true, status: 200 },
    { ok: false, kind: 'InvalidArgument' },
    { ok: false, kind: 'FailedPrecondition' },
    { ok: false, kind: 'NotFound' },
    { ok: false, kind: 'StateConflict' },
    { ok: false, kind: 'Aborted' },
    { ok: false, kind: 'Internal' },
    { ok: false, kind: 'Unavailable' },
  ];

  const cases: ProtectedGateCase[] = [];
  for (const allowedRoles of roleSets) {
    for (const callerRole of callerRoles) {
      for (const inputValid of [false, true]) {
        for (const outcome of outcomes) {
          cases.push({
            pathCanonical: true,
            routeMatched: true,
            allowedRoles,
            callerRole,
            inputValid,
            handlerOutcome: outcome,
          });
        }
      }
    }
  }
  for (const callerRole of callerRoles) {
    cases.push({
      pathCanonical: false,
      routeMatched: true,
      allowedRoles: ['admin'],
      callerRole,
      inputValid: false,
      handlerOutcome: { ok: true, status: 200 },
    });
    cases.push({
      pathCanonical: false,
      routeMatched: false,
      allowedRoles: ['admin'],
      callerRole,
      inputValid: true,
      handlerOutcome: { ok: true, status: 200 },
    });
    cases.push({
      pathCanonical: true,
      routeMatched: false,
      allowedRoles: ['admin'],
      callerRole,
      inputValid: false,
      handlerOutcome: { ok: true, status: 200 },
    });
  }
  return cases;
};

type ScopedOpInput =
  | {
      readonly actorTenant: number;
      readonly op: 'insert';
      readonly id: number;
      readonly payload: number;
    }
  | {
      readonly actorTenant: number;
      readonly op: 'update';
      readonly id: number;
      readonly expectedVersion: number;
      readonly newPayload: number;
    }
  | {
      readonly actorTenant: number;
      readonly op: 'softDelete';
      readonly id: number;
      readonly expectedVersion: number;
    };

type ScopedTraceCase = {
  readonly ops: readonly ScopedOpInput[];
  readonly observations: readonly { readonly readerTenant: number; readonly queryId: number }[];
};

const buildScopedRepoTraces = (): readonly ScopedTraceCase[] =>
  Array.from({ length: 320 }, (_, index): ScopedTraceCase => {
    const tA = (index % 3) + 1;
    const tB = ((index + 1) % 3) + 1;
    const id1 = index * 2 + 1;
    const id2 = index * 2 + 2;
    const mode = index % 4;
    if (mode === 0) {
      return {
        ops: [
          { actorTenant: tA, op: 'insert', id: id1, payload: 100 + index },
          { actorTenant: tB, op: 'update', id: id1, expectedVersion: 1, newPayload: 999 },
          { actorTenant: tB, op: 'softDelete', id: id1, expectedVersion: 1 },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 200 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 300 + index },
        ],
        observations: [
          { readerTenant: tA, queryId: id1 },
          { readerTenant: tB, queryId: id1 },
        ],
      };
    }
    if (mode === 1) {
      return {
        ops: [
          { actorTenant: tA, op: 'insert', id: id1, payload: 50 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 60 + index },
          { actorTenant: tA, op: 'softDelete', id: id1, expectedVersion: 1 },
          { actorTenant: tA, op: 'softDelete', id: id1, expectedVersion: 2 },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 3, newPayload: 70 + index },
        ],
        observations: [
          { readerTenant: tA, queryId: id1 },
          { readerTenant: tB, queryId: id1 },
        ],
      };
    }
    if (mode === 2) {
      return {
        ops: [
          { actorTenant: tA, op: 'insert', id: id1, payload: 10 + index },
          { actorTenant: tB, op: 'insert', id: id2, payload: 20 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 30 + index },
          { actorTenant: tB, op: 'softDelete', id: id2, expectedVersion: 1 },
        ],
        observations: [
          { readerTenant: tA, queryId: id1 },
          { readerTenant: tA, queryId: id2 },
          { readerTenant: tB, queryId: id1 },
          { readerTenant: tB, queryId: id2 },
        ],
      };
    }
    return {
      ops: [
        { actorTenant: tA, op: 'insert', id: id1, payload: 1 },
        { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 2 },
        { actorTenant: tA, op: 'update', id: id1, expectedVersion: 2, newPayload: 3 },
        { actorTenant: tB, op: 'insert', id: id1, payload: 77 },
      ],
      observations: [
        { readerTenant: tA, queryId: id1 },
        { readerTenant: tB, queryId: id1 },
      ],
    };
  });

const evaluateScopedTraceInRuntime = (
  trace: ScopedTraceCase,
): readonly (FormalScopedRepoRowResult | null)[] => {
  const rows: {
    readonly id: number;
    readonly tenantId: ReturnType<typeof parseTenantId>['_unsafeUnwrap'] extends () => infer T
      ? T
      : never;
    readonly tenantNum: number;
    version: number;
    deleted: boolean;
    payload: number;
  }[] = [];

  for (const op of trace.ops) {
    const actorAuth = makeAuth({ tenantId: op.actorTenant, role: 'admin' });
    const authorized = authorize(['admin'])(actorAuth)._unsafeUnwrap();
    if (op.op === 'insert') {
      const initialVersion = parseRecordVersion(1)._unsafeUnwrap();
      rows.unshift({
        id: op.id,
        tenantId: authorized.tenantId,
        tenantNum: op.actorTenant,
        version: initialVersion,
        deleted: false,
        payload: op.payload,
      });
    } else if (op.op === 'update') {
      for (const row of rows) {
        if (
          row.id === op.id &&
          row.tenantId === authorized.tenantId &&
          !row.deleted &&
          row.version === op.expectedVersion
        ) {
          row.version = parseRecordVersion(row.version + 1)._unsafeUnwrap();
          row.payload = op.newPayload;
        }
      }
    } else {
      for (const row of rows) {
        if (
          row.id === op.id &&
          row.tenantId === authorized.tenantId &&
          !row.deleted &&
          row.version === op.expectedVersion
        ) {
          row.version = parseRecordVersion(row.version + 1)._unsafeUnwrap();
          row.deleted = true;
        }
      }
    }
  }

  return trace.observations.map((obs) => {
    const readerTenantId = parseTenantId(`tenant-${obs.readerTenant}`)._unsafeUnwrap();
    const visible = rows.find(
      (row) => row.id === obs.queryId && row.tenantId === readerTenantId && !row.deleted,
    );
    return visible === undefined
      ? null
      : {
          id: newNonNeg(visible.id),
          tenant: newNonNeg(visible.tenantNum),
          payload: newNonNeg(visible.payload),
          version: newNonNeg(visible.version),
        };
  });
};

describe('formal-conformance', () => {
  it('6,000 ケース以上の照合スイートを決定的に生成し 2 回呼んでも完全一致する', () => {
    const first = buildFormalConformanceSuite();
    const second = buildFormalConformanceSuite();

    expect(FormalConformanceSuiteSchema.safeParse(first).success).toBe(true);
    expect(second).toEqual(first);

    const totalCases =
      first.parseMoney.length +
      first.unitPriceAndQuantity.length +
      first.addMoney.length +
      first.multiplyMoney.length +
      first.sumMoney.length +
      first.calcTax.length +
      first.calcTotalWithTax.length +
      first.invoiceTotalWithTax.length +
      first.qaVerdict.length +
      first.openApiAccess.length +
      first.pagination.length +
      first.httpErrorMapping.length;

    expect(totalCases).toBeGreaterThanOrEqual(6000);
    expect(first.qaVerdict.length).toBeGreaterThanOrEqual(400);
    expect(first.openApiAccess.length).toBeGreaterThanOrEqual(200);
    expect(first.pagination.length).toBeGreaterThanOrEqual(2000);
    expect(first.httpErrorMapping).toHaveLength(10);
  });

  it('TypeScript 実装の評価結果が金額・税・QA・OpenAPI・ページング・HTTP エラー写像の不変条件を満たす', () => {
    const suite = buildFormalConformanceSuite();
    const output = evaluateTypeScriptConformanceSuite(suite);

    expect(FormalEvaluationOutputSchema.safeParse(output).success).toBe(true);
    expect(output.constants).toEqual({
      maxSafeYen: '9007199254740991',
      minSafeYen: '-9007199254740991',
      maxUnitPrice: '99999999',
      maxLineQuantity: '99999',
      defaultTaxRatePercent: '10',
    });

    expect(output.multiplyMoney[0]).toBe('-1');
    expect(output.calcTax[0]).toBe('9');
    expect(output.invoiceTotalWithTax[0]).toEqual({ subtotal: '0', tax: '0', total: '0' });
    expect(output.invoiceTotalWithTax[1]).toEqual({
      subtotal: '8179918118200818',
      tax: '817991811820081',
      total: '8997909930020899',
    });
    expect(output.invoiceTotalWithTax[2]).toBeNull();
    expect(output.sumMoney[6]).toBeNull();
    expect(output.sumMoney[7]).toBeNull();
    expect(output.qaVerdict).toContain('passed');
    expect(output.qaVerdict).toContain('passed_with_pending');
    expect(output.qaVerdict).toContain('failed');
    expect(output.qaVerdict).toContain('guard_violation');
    expect(output.qaVerdict).toContain('not_run');
    expect(output.openApiAccess).toContain('ok');
    expect(output.openApiAccess).toContain('roleMismatch');
    expect(output.openApiAccess).toContain('invalidAccess');
    expect(output.pagination.some((entry) => entry === null)).toBe(true);
    expect(output.pagination.some((entry) => entry !== null && entry.totalPages === '0')).toBe(
      true,
    );
    expect(output.httpErrorMapping).toEqual([
      { status: 400, retryable: false, masksMessage: false },
      { status: 400, retryable: false, masksMessage: false },
      { status: 401, retryable: false, masksMessage: false },
      { status: 403, retryable: false, masksMessage: false },
      { status: 404, retryable: false, masksMessage: false },
      { status: 409, retryable: false, masksMessage: false },
      { status: 409, retryable: false, masksMessage: false },
      { status: 409, retryable: true, masksMessage: false },
      { status: 500, retryable: false, masksMessage: true },
      { status: 503, retryable: true, masksMessage: false },
    ]);
  });

  it('完全一致時は ok=true・mismatches=[] を返し、10 種すべての意図的変異を漏れなく検出する', () => {
    const suite = buildFormalConformanceSuite();
    const output = evaluateTypeScriptConformanceSuite(suite);

    const comparison = compareFormalConformanceOutputs({
      leanOutput: output,
      tsOutput: output,
    });
    expect(FormalComparisonReportSchema.safeParse(comparison).success).toBe(true);
    expect(comparison.ok).toBe(true);
    expect(comparison.mismatchCount).toBe(0);
    expect(comparison.mismatches).toEqual([]);
    expect(comparison.totalCases).toBeGreaterThanOrEqual(6000);

    const mutationReport = verifySelfCheckMutations(output);
    expect(FormalMutationReportSchema.safeParse(mutationReport).success).toBe(true);
    expect(mutationReport.ok).toBe(true);
    expect(mutationReport.totalMutations).toBe(10);
    expect(mutationReport.mutationsCaught).toBe(10);
    expect(mutationReport.results.map((item) => item.caught)).toEqual(
      Array.from({ length: 10 }, () => true),
    );
  });

  it('createMemoryIdempotencyStore + createFakeKeelDatabase の 320 マルチステップトレースが Lean オラクルと完全一致する', async () => {
    const traces = buildIdempotencyTraces();
    expect(traces.length).toBeGreaterThanOrEqual(300);

    const actualTraces = await Promise.all(traces.map(evaluateIdempotencyTraceInRuntime));
    expect(actualTraces[0]).toEqual([
      { kind: 'acquired', fencingToken: 1 },
      { kind: 'inProgress' },
      { kind: 'conflict' },
      { kind: 'acquired', fencingToken: 2 },
      { kind: 'tenantMismatch' },
      { kind: 'leaseLost' },
      { kind: 'leaseLost' },
      { kind: 'settled' },
      { kind: 'replay', status: 201, body: '{"ok":0}' },
      { kind: 'conflict' },
    ]);

    if (existsSync(ORACLE_BIN_PATH)) {
      const oracle = runExtendedOracle({ idempotencyTrace: traces });
      expect(actualTraces).toEqual(oracle.idempotencyTrace);
    }
  });

  it('createKeelApp の正規パス判定と 401→403→400→404 ゲート優先順（335 実 HTTP リクエスト）が Lean オラクルと完全一致する', async () => {
    const pathSegments: readonly string[] = [
      '1',
      'item-123',
      'a:b',
      'a@b',
      'a+b',
      'a,b',
      'a=b',
      'a$b',
      'a&b',
      'a;b',
      'a~b',
      '%25',
      '%2525',
      '%252F',
      '%25%25',
      '%252',
      '%25foo',
      'a%3Ab',
      'a%3ab',
      '1%2F2',
      '1%2f2',
      'a%3Fb',
      '%',
      '%2',
      '%zz',
      '%E3%81',
      'a%00b',
      'a%0Ab',
      'a%1Fb',
      'a%7Fb',
      '%25%2F',
      '%25%',
      '%%25',
      'secret%2F1',
      'path%25ok%2fbad',
      'ok%25%25ok',
    ];
    const canonicalPaths = pathSegments.map((segment) => `/api/items/${segment}`);
    const db = createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00Z') });
    const idempotencyStore = createMemoryIdempotencyStore({
      leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(60_000),
      now: () => new Date('2026-01-01T00:00:00Z'),
    });

    const canonicalApp = createKeelApp({
      routes: [
        keelPublicRoute({
          method: 'get',
          path: '/api/health',
          request: {},
          response: { status: 200, description: 'ok', schema: z.object({ ok: z.boolean() }) },
          handler: () => okAsync({ ok: true }),
        }),
      ],
      authenticate: () => null,
      db,
      idempotencyStore,
      reportInternalError: () => undefined,
    })._unsafeUnwrap();

    const actualCanonical = await Promise.all(
      canonicalPaths.map(async (path) => {
        const res = await canonicalApp.fetch(new Request(`http://localhost${path}`));
        return res.status !== 400;
      }),
    );

    const gateCases = buildProtectedGateCases();
    expect(gateCases.length).toBeGreaterThanOrEqual(300);

    const newGateRoute = (params: {
      readonly allowedRoles: readonly [string, ...string[]];
      readonly onCall: () => void;
      readonly handlerOutcome: ProtectedGateCase['handlerOutcome'];
    }) => {
      const key = params.allowedRoles.join(',');
      const request = { query: z.object({ code: z.literal('valid') }).strict() };
      const response = {
        status: 200 as const,
        description: 'ok',
        schema: z.object({ ok: z.boolean() }),
      };
      const handler = () => {
        params.onCall();
        return params.handlerOutcome.ok
          ? okAsync({ ok: true })
          : errAsync(makeAppError(params.handlerOutcome.kind));
      };
      if (key === 'admin,member') {
        return keelRoute({
          method: 'get',
          path: '/api/items',
          access: ['admin', 'member'],
          request,
          response,
          handler,
        });
      }
      if (key === 'viewer') {
        return keelRoute({
          method: 'get',
          path: '/api/items',
          access: ['viewer'],
          request,
          response,
          handler,
        });
      }
      if (key === 'accounting,admin') {
        return keelRoute({
          method: 'get',
          path: '/api/items',
          access: ['accounting', 'admin'],
          request,
          response,
          handler,
        });
      }
      return keelRoute({
        method: 'get',
        path: '/api/items',
        access: ['admin'],
        request,
        response,
        handler,
      });
    };

    const actualGateResults: FormalProtectedRouteGateResult[] = [];
    for (const gateCase of gateCases) {
      let handlerCalled = false;
      const app = createKeelApp({
        routes: [
          newGateRoute({
            allowedRoles: gateCase.allowedRoles,
            onCall: () => {
              handlerCalled = true;
            },
            handlerOutcome: gateCase.handlerOutcome,
          }),
        ],
        authenticate: () =>
          gateCase.callerRole === null
            ? null
            : makeAuth({ tenantId: 1, role: gateCase.callerRole }),
        db,
        idempotencyStore,
        reportInternalError: () => undefined,
      })._unsafeUnwrap();

      const basePath = gateCase.routeMatched ? '/api/items' : '/api/unknown';
      const path = gateCase.pathCanonical ? basePath : `${basePath}%2f`;
      const query = gateCase.inputValid ? '?code=valid' : '?code=bad';
      const res = await app.fetch(new Request(`http://localhost${path}${query}`));

      if (
        !gateCase.pathCanonical ||
        !gateCase.routeMatched ||
        gateCase.callerRole === null ||
        !gateCase.allowedRoles.includes(gateCase.callerRole) ||
        !gateCase.inputValid
      ) {
        expect(handlerCalled).toBe(false);
      }
      actualGateResults.push({
        ok: res.ok,
        status: newNonNeg(res.status),
      });
    }

    const mutationApp = createKeelApp({
      routes: [
        keelMutationRoute({
          method: 'post',
          path: '/api/items',
          access: ['admin'],
          request: { body: z.object({ name: z.string().min(1) }).strict() },
          response: { status: 201, description: 'created', schema: z.object({ name: z.string() }) },
          handler: ({ input }) => okAsync({ name: input.body.name }),
        }),
      ],
      authenticate: () => makeAuth({ tenantId: 1, role: 'admin' }),
      db,
      idempotencyStore,
      reportInternalError: () => undefined,
    })._unsafeUnwrap();

    const firstPost = await mutationApp.fetch(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [IDEMPOTENCY_KEY_HEADER]: 'formal-gate-key-1',
        },
        body: JSON.stringify({ name: 'Acme' }),
      }),
    );
    const replayPost = await mutationApp.fetch(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [IDEMPOTENCY_KEY_HEADER]: 'formal-gate-key-1',
        },
        body: JSON.stringify({ name: 'Acme' }),
      }),
    );
    expect(firstPost.status).toBe(201);
    expect(replayPost.status).toBe(201);

    if (existsSync(ORACLE_BIN_PATH)) {
      const oracle = runExtendedOracle({
        canonicalPath: canonicalPaths,
        protectedRouteGate: gateCases,
      });
      expect(actualCanonical).toEqual(oracle.canonicalPath);
      expect(actualGateResults).toEqual(oracle.protectedRouteGate);
    }
  });

  it('テナント分離・楽観ロック・論理削除の 320 マルチステップトレースが Lean オラクルと完全一致する', () => {
    const traces = buildScopedRepoTraces();
    expect(traces.length).toBeGreaterThanOrEqual(300);

    const actualObservations = traces.map(evaluateScopedTraceInRuntime);
    expect(actualObservations[0]).toEqual([{ id: 1, tenant: 1, payload: 200, version: 2 }, null]);
    expect(actualObservations[1]).toEqual([null, null]);

    if (existsSync(ORACLE_BIN_PATH)) {
      const oracle = runExtendedOracle({ scopedRepoTrace: traces });
      expect(actualObservations).toEqual(oracle.scopedRepoTrace);
    }
  });
});
