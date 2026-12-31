import { createHash } from 'node:crypto';
import { validateZodSchema } from '@keel/runtime';
import {
  KeelQaResetResponseSchema,
  QA_ROLE_HEADER,
  QA_TENANT_HEADER,
  QA_USER_HEADER,
  type QaTenantKey,
  QaTenantKeySchema,
} from '@keel/runtime/qa-protocol';
import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';
import type { ApiPath, FeatureMap, RoleName, SeedScenario } from './featuremap.type.ts';
import type { QaFailure, QaHttpStatus, QaRunId } from './qa.type.ts';
import { newQaFailure } from './qa-guard.ts';
import { redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  QA_SEED_MAX_BODY_BYTES,
  QA_SEED_VOLATILE_MARKER,
  type QaSeedDigest,
  QaSeedDigestSchema,
  type QaSeedErrorCodeText,
  QaSeedErrorCodeTextSchema,
  type QaSeedHeaderMap,
  type QaSeedJsonKey,
  QaSeedJsonKeySchema,
  type QaSeedJsonPath,
  QaSeedJsonPathSchema,
  type QaSeedJsonValue,
  QaSeedJsonValueSchema,
  type QaSeedManifest,
  QaSeedManifestMapSchema,
  QaSeedManifestSchema,
  type QaSeedObservation,
  type QaSeedObservationBody,
  QaSeedObservationBodySchema,
  QaSeedObservationSchema,
  type QaSeedPassResult,
  type QaSeedPlan,
  type QaSeedReconciled,
  type QaSeedStep,
  type QaSeedTarget,
} from './qa-seed.type.ts';

const PATH_VARIABLE_BRACE_PATTERN = /\{[^/]*\}/;

const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const PAGINATION_TOP_LEVEL_KEYS: readonly string[] = [
  'hasMore',
  'limit',
  'nextCursor',
  'page',
  'total',
  'totalPages',
];

const QA_TENANTS: readonly QaTenantKey[] = [...QaTenantKeySchema.options].toSorted((left, right) =>
  left < right ? -1 : Number(left > right),
);

const JsonObjectSchema = z.record(z.string(), QaSeedJsonValueSchema);

const JsonArraySchema = z.array(QaSeedJsonValueSchema);

const UnknownObjectSchema = z.record(z.string(), z.unknown());

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

const newDigest = (hex: string): QaSeedDigest => QaSeedDigestSchema.parse(hex);

const newJsonPath = (path: string): QaSeedJsonPath => QaSeedJsonPathSchema.parse(path);

const newJsonKey = (key: string): QaSeedJsonKey => QaSeedJsonKeySchema.parse(key);

const newErrorCodeText = (code: string): QaSeedErrorCodeText =>
  QaSeedErrorCodeTextSchema.parse(code);

const hasPathVariable = (path: string): boolean => {
  if (PATH_VARIABLE_BRACE_PATTERN.test(path)) {
    return true;
  }
  return path.split('/').some((segment) => segment.startsWith(':'));
};

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => (cause instanceof Error ? cause.message : String(cause)),
);

const formatChildPath = (base: string, key: string): string =>
  IDENTIFIER_KEY_PATTERN.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;

const canonicalizeJsonValue = (
  value: QaSeedJsonValue,
  localPaths: QaLocalPaths,
): QaSeedJsonValue => {
  if (typeof value === 'string') {
    return redactLocalPaths(value, localPaths);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const parsedArray = JsonArraySchema.safeParse(value);
  if (parsedArray.success) {
    return parsedArray.data.map((item) => canonicalizeJsonValue(item, localPaths));
  }
  const parsedObject = JsonObjectSchema.safeParse(value);
  if (!parsedObject.success) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(parsedObject.data)
      .toSorted(compareStrings)
      .map((key) => [
        redactLocalPaths(key, localPaths),
        canonicalizeJsonValue(parsedObject.data[key] ?? null, localPaths),
      ]),
  );
};

const canonicalizeRecord = <TInput, TOutput>(
  record: Readonly<Record<string, TInput>>,
  mapValue: (value: TInput) => TOutput,
): Readonly<Record<string, TOutput>> =>
  Object.fromEntries(
    Object.keys(record)
      .toSorted(compareStrings)
      .flatMap((key) => {
        const entry = record[key];
        return entry === undefined ? [] : ([[key, mapValue(entry)]] as const);
      }),
  );

const redactAndSortObject = (
  value: unknown,
  localPaths: QaLocalPaths,
): Result<QaSeedJsonValue, string> =>
  validateZodSchema(QaSeedJsonValueSchema, value)
    .mapErr((error) => error.message)
    .map((valid) => canonicalizeJsonValue(valid, localPaths));

export const newQaSeedPlan = (featureMap: FeatureMap): QaSeedPlan => {
  const scenarios: readonly SeedScenario[] = [
    ...new Set(featureMap.features.map((feature) => feature.seedScenario)),
  ].toSorted(compareStrings);
  const roles: readonly RoleName[] = [...new Set(featureMap.roles)].toSorted(compareStrings);
  const paths: readonly ApiPath[] = [
    ...new Set(
      featureMap.allApis
        .filter((api) => api.method === 'GET' && !hasPathVariable(api.path))
        .map((api) => api.path),
    ),
  ].toSorted(compareStrings);
  const targets: readonly QaSeedTarget[] = paths.map((path) => ({ method: 'GET', path }));
  const sha256 = newDigest(createHash('sha256').update(JSON.stringify(featureMap)).digest('hex'));
  const steps: readonly QaSeedStep[] = scenarios.flatMap((scenario) =>
    QA_TENANTS.flatMap((tenant) =>
      roles.flatMap((role) =>
        targets.map(
          (target): QaSeedStep => ({
            scenario,
            tenant,
            role,
            method: target.method,
            path: target.path,
          }),
        ),
      ),
    ),
  );
  return {
    featureMap: {
      schemaVersion: featureMap.schemaVersion,
      sha256,
      scenarios,
      roles,
      targets,
    },
    steps,
  };
};

export const newQaSeedSessionHeaders = (params: {
  readonly manifest: QaSeedManifest;
  readonly tenant: QaTenantKey;
  readonly role: RoleName;
}): QaSeedHeaderMap => {
  const tenantEntry = params.manifest.tenants[params.tenant];
  const tenantId = tenantEntry.tenantId;
  const manifestUserId = Object.hasOwn(tenantEntry.users, params.role)
    ? tenantEntry.users[params.role]
    : undefined;
  const userId = manifestUserId ?? `user-${params.role}-${tenantId}`;
  return {
    [QA_TENANT_HEADER]: tenantId,
    [QA_ROLE_HEADER]: params.role,
    [QA_USER_HEADER]: userId,
  };
};

export const parseQaSeedManifest = (params: {
  readonly raw: unknown;
  readonly expectedScenario: SeedScenario;
  readonly localPaths: QaLocalPaths;
}): Result<QaSeedManifest, QaFailure> =>
  validateZodSchema(KeelQaResetResponseSchema, params.raw)
    .mapErr((error) =>
      newQaFailure({
        category: 'app_setup_error',
        code: 'seed_reset_failed',
        phase: 'OBSERVE',
        message: `シナリオ ${params.expectedScenario} の /__qa/reset 応答が SeedManifest 形式と一致しません: ${error.message}`,
      }),
    )
    .andThen((manifest) =>
      String(manifest.scenario) !== String(params.expectedScenario)
        ? err(
            newQaFailure({
              category: 'app_setup_error',
              code: 'seed_reset_failed',
              phase: 'OBSERVE',
              message: `シナリオ ${params.expectedScenario} のリセットで別のシナリオ名 ${manifest.scenario} が返されました`,
            }),
          )
        : validateZodSchema(QaSeedManifestSchema, {
            scenario: manifest.scenario,
            epoch: manifest.epoch,
            tenants: {
              'tenant-a': {
                tenantId: redactLocalPaths(
                  manifest.tenants['tenant-a'].tenantId,
                  params.localPaths,
                ),
                canary: redactLocalPaths(manifest.tenants['tenant-a'].canary, params.localPaths),
                users: canonicalizeRecord(manifest.tenants['tenant-a'].users, (user) =>
                  redactLocalPaths(user, params.localPaths),
                ),
              },
              'tenant-b': {
                tenantId: redactLocalPaths(
                  manifest.tenants['tenant-b'].tenantId,
                  params.localPaths,
                ),
                canary: redactLocalPaths(manifest.tenants['tenant-b'].canary, params.localPaths),
                users: canonicalizeRecord(manifest.tenants['tenant-b'].users, (user) =>
                  redactLocalPaths(user, params.localPaths),
                ),
              },
            },
            counts: {
              'tenant-a': canonicalizeRecord(manifest.counts['tenant-a'], (entry) => entry),
              'tenant-b': canonicalizeRecord(manifest.counts['tenant-b'], (entry) => entry),
            },
            entities: {
              'tenant-a': canonicalizeRecord(manifest.entities['tenant-a'], (collection) =>
                canonicalizeRecord(collection, (ref) => ({
                  ...ref,
                  label: redactLocalPaths(ref.label, params.localPaths),
                })),
              ),
              'tenant-b': canonicalizeRecord(manifest.entities['tenant-b'], (collection) =>
                canonicalizeRecord(collection, (ref) => ({
                  ...ref,
                  label: redactLocalPaths(ref.label, params.localPaths),
                })),
              ),
            },
          }).mapErr((error) =>
            newQaFailure({
              category: 'app_setup_error',
              code: 'seed_reset_failed',
              phase: 'OBSERVE',
              message: `シナリオ ${params.expectedScenario} のマニフェスト正規化に失敗しました: ${error.message}`,
            }),
          ),
    );

const extractClientErrorCode = (
  bodyText: string,
  localPaths: QaLocalPaths,
): QaSeedErrorCodeText | null =>
  parseJsonText(bodyText)
    .andThen((raw) => validateZodSchema(UnknownObjectSchema, raw).mapErr((error) => error.message))
    .match(
      (parsed) => {
        const nested = UnknownObjectSchema.safeParse(parsed.error);
        const rawCode =
          nested.success && typeof nested.data.code === 'string'
            ? nested.data.code
            : typeof parsed.code === 'string'
              ? parsed.code
              : null;
        if (rawCode === null) {
          return null;
        }
        const redacted = redactLocalPaths(rawCode, localPaths);
        return redacted.length > 0 ? newErrorCodeText(redacted) : null;
      },
      () => null,
    );

const extractPaginationMeta = (
  object: Readonly<Record<string, QaSeedJsonValue>>,
): Readonly<Record<string, QaSeedJsonValue>> | null => {
  const nestedPagination = JsonObjectSchema.safeParse(object.pagination);
  if (nestedPagination.success) {
    return nestedPagination.data;
  }
  const entries = PAGINATION_TOP_LEVEL_KEYS.flatMap((key) => {
    const value = object[key];
    return value === undefined ? [] : ([[key, value]] as const);
  });
  return entries.length === 0 ? null : Object.fromEntries(entries);
};

const summarize2xxBody = (value: QaSeedJsonValue): QaSeedObservationBody => {
  const objectResult = JsonObjectSchema.safeParse(value);
  if (objectResult.success) {
    const object = objectResult.data;
    const itemsResult = JsonArraySchema.safeParse(object.items);
    if (itemsResult.success) {
      const firstItem = itemsResult.data[0];
      const firstItemObject = JsonObjectSchema.safeParse(firstItem);
      const firstItemKeys = firstItemObject.success
        ? Object.keys(firstItemObject.data).toSorted(compareStrings).map(newJsonKey)
        : [];
      return {
        kind: 'list',
        itemCount: itemsResult.data.length,
        pagination: extractPaginationMeta(object),
        firstItemKeys,
      };
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(object), 'utf8');
    if (serializedBytes > QA_SEED_MAX_BODY_BYTES) {
      return {
        kind: 'truncated',
        truncated: true,
        keys: Object.keys(object).toSorted(compareStrings).map(newJsonKey),
      };
    }
    return {
      kind: 'json',
      truncated: false,
      value: object,
    };
  }
  const serializedBytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (serializedBytes > QA_SEED_MAX_BODY_BYTES) {
    return {
      kind: 'truncated',
      truncated: true,
      keys: [],
    };
  }
  return {
    kind: 'json',
    truncated: false,
    value,
  };
};

export const summarizeQaSeedResponse = (params: {
  readonly step: QaSeedStep;
  readonly status: QaHttpStatus;
  readonly bodyText: string;
  readonly localPaths: QaLocalPaths;
}): Result<QaSeedObservation, QaFailure> => {
  const { step, status, bodyText, localPaths } = params;
  const label = `${step.scenario}/${step.tenant}/${step.role} ${step.method} ${step.path}`;
  if (status >= 400 && status <= 499) {
    return ok({
      ...step,
      status,
      body: {
        kind: 'error',
        code: extractClientErrorCode(bodyText, localPaths),
      },
    });
  }
  if (status >= 200 && status <= 299) {
    return parseJsonText(bodyText)
      .andThen((raw) => redactAndSortObject(raw, localPaths))
      .mapErr((detail) =>
        newQaFailure({
          category: 'check_failed',
          code: 'seed_response_invalid',
          phase: 'OBSERVE',
          message: `${label} が HTTP ${status} を返しましたが本文を JSON として解釈できません: ${detail}`,
        }),
      )
      .map((canonical) => ({
        ...step,
        status,
        body: summarize2xxBody(canonical),
      }));
  }
  return err(
    newQaFailure({
      category: 'check_failed',
      code: 'seed_http_error',
      phase: 'OBSERVE',
      message: `${label} が異常なステータス HTTP ${status} を返しました`,
    }),
  );
};

const containsRunId = (value: string, runId: QaRunId): boolean => value.includes(runId);

const diffValues = (params: {
  readonly left: QaSeedJsonValue;
  readonly right: QaSeedJsonValue;
  readonly path: string;
  readonly volatiles: QaSeedJsonPath[];
  readonly runId: QaRunId;
}): QaSeedJsonValue => {
  const { left, right, path, volatiles, runId } = params;
  if (typeof left === 'string' && typeof right === 'string') {
    if (!Object.is(left, right) || containsRunId(left, runId) || containsRunId(right, runId)) {
      volatiles.push(newJsonPath(path));
      return QA_SEED_VOLATILE_MARKER;
    }
    return left;
  }
  const leftArray = JsonArraySchema.safeParse(left);
  const rightArray = JsonArraySchema.safeParse(right);
  if (leftArray.success && rightArray.success) {
    if (leftArray.data.length !== rightArray.data.length) {
      volatiles.push(newJsonPath(path));
      return QA_SEED_VOLATILE_MARKER;
    }
    return leftArray.data.map((item, index) =>
      diffValues({
        left: item,
        right: rightArray.data[index] ?? null,
        path: `${path}[${index}]`,
        volatiles,
        runId,
      }),
    );
  }
  const leftObject = JsonObjectSchema.safeParse(left);
  const rightObject = JsonObjectSchema.safeParse(right);
  if (leftObject.success && rightObject.success) {
    const keys = [
      ...new Set([...Object.keys(leftObject.data), ...Object.keys(rightObject.data)]),
    ].toSorted(compareStrings);
    return Object.fromEntries(
      keys.map((key) => {
        const childPath = formatChildPath(path, key);
        const inLeft = Object.hasOwn(leftObject.data, key);
        const inRight = Object.hasOwn(rightObject.data, key);
        if (!inLeft || !inRight) {
          volatiles.push(newJsonPath(childPath));
          return [key, QA_SEED_VOLATILE_MARKER];
        }
        return [
          key,
          diffValues({
            left: leftObject.data[key] ?? null,
            right: rightObject.data[key] ?? null,
            path: childPath,
            volatiles,
            runId,
          }),
        ];
      }),
    );
  }
  if (Object.is(left, right)) {
    return left;
  }
  volatiles.push(newJsonPath(path));
  return QA_SEED_VOLATILE_MARKER;
};

const promoteJsonToTruncated = (body: QaSeedObservationBody): QaSeedObservationBody | null => {
  if (body.kind === 'truncated') {
    return body;
  }
  if (body.kind !== 'json') {
    return null;
  }
  const parsed = JsonObjectSchema.safeParse(body.value);
  return {
    kind: 'truncated',
    truncated: true,
    keys: parsed.success ? Object.keys(parsed.data).toSorted(compareStrings).map(newJsonKey) : [],
  };
};

const alignObservationBodies = (params: {
  readonly first: QaSeedObservation;
  readonly second: QaSeedObservation;
}): Result<
  { readonly firstBody: QaSeedObservationBody; readonly secondBody: QaSeedObservationBody },
  QaFailure
> => {
  const { first, second } = params;
  if (first.body.kind === second.body.kind) {
    return ok({ firstBody: first.body, secondBody: second.body });
  }
  const isTruncatedBoundary =
    (first.body.kind === 'json' && second.body.kind === 'truncated') ||
    (first.body.kind === 'truncated' && second.body.kind === 'json');
  if (isTruncatedBoundary) {
    const promotedFirst = promoteJsonToTruncated(first.body);
    const promotedSecond = promoteJsonToTruncated(second.body);
    if (promotedFirst !== null && promotedSecond !== null) {
      return ok({ firstBody: promotedFirst, secondBody: promotedSecond });
    }
  }
  return err(
    newQaFailure({
      category: 'check_failed',
      code: 'seed_status_unstable',
      phase: 'OBSERVE',
      message: `${first.scenario}/${first.tenant}/${first.role} ${first.method} ${first.path} の応答の形が 1 回目 (${first.body.kind}) と 2 回目 (${second.body.kind}) で一致しません`,
    }),
  );
};

const reconcileObservation = (params: {
  readonly first: QaSeedObservation;
  readonly second: QaSeedObservation;
  readonly index: number;
  readonly volatiles: QaSeedJsonPath[];
  readonly runId: QaRunId;
}): Result<QaSeedObservation, QaFailure> => {
  const { first, second, index, volatiles, runId } = params;
  if (
    first.scenario !== second.scenario ||
    first.tenant !== second.tenant ||
    first.role !== second.role ||
    first.method !== second.method ||
    first.path !== second.path
  ) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `1 回目と 2 回目の観測対象が index=${index} で一致しません`,
      }),
    );
  }
  if (first.status !== second.status) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `${first.scenario}/${first.tenant}/${first.role} ${first.method} ${first.path} のステータスが 1 回目 (${first.status}) と 2 回目 (${second.status}) で一致しません`,
      }),
    );
  }
  return alignObservationBodies({ first, second }).andThen(({ firstBody, secondBody }) =>
    Result.combine([
      validateZodSchema(QaSeedJsonValueSchema, firstBody),
      validateZodSchema(QaSeedJsonValueSchema, secondBody),
    ])
      .mapErr((error) =>
        newQaFailure({
          category: 'check_failed',
          code: 'seed_response_invalid',
          phase: 'OBSERVE',
          message: `観測結果の比較に失敗しました: ${error.message}`,
        }),
      )
      .andThen(([leftJson, rightJson]) => {
        const mergedBody = diffValues({
          left: leftJson,
          right: rightJson,
          path: `$.observations[${index}].body`,
          volatiles,
          runId,
        });
        return validateZodSchema(QaSeedObservationBodySchema, mergedBody)
          .andThen((body) =>
            validateZodSchema(QaSeedObservationSchema, {
              scenario: first.scenario,
              tenant: first.tenant,
              role: first.role,
              method: first.method,
              path: first.path,
              status: first.status,
              body,
            }),
          )
          .mapErr((error) =>
            newQaFailure({
              category: 'check_failed',
              code: 'seed_status_unstable',
              phase: 'OBSERVE',
              message: `2 回の観測結果の統合に失敗しました: ${error.message}`,
            }),
          );
      }),
  );
};

export const reconcileQaSeedPasses = (params: {
  readonly first: QaSeedPassResult;
  readonly second: QaSeedPassResult;
  readonly runId: QaRunId;
}): Result<QaSeedReconciled, QaFailure> => {
  const { first, second, runId } = params;
  if (first.observations.length !== second.observations.length) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `1 回目 (${first.observations.length} 件) と 2 回目 (${second.observations.length} 件) の観測件数が一致しません`,
      }),
    );
  }
  const volatiles: QaSeedJsonPath[] = [];
  const mergedManifests = Result.combine([
    validateZodSchema(QaSeedJsonValueSchema, first.manifests),
    validateZodSchema(QaSeedJsonValueSchema, second.manifests),
  ])
    .mapErr((error) =>
      newQaFailure({
        category: 'check_failed',
        code: 'seed_reset_failed',
        phase: 'OBSERVE',
        message: `マニフェストの比較に失敗しました: ${error.message}`,
      }),
    )
    .andThen(([leftManifests, rightManifests]) => {
      const merged = diffValues({
        left: leftManifests,
        right: rightManifests,
        path: '$.manifests',
        volatiles,
        runId,
      });
      return validateZodSchema(QaSeedManifestMapSchema, merged).mapErr((error) =>
        newQaFailure({
          category: 'check_failed',
          code: 'seed_reset_failed',
          phase: 'OBSERVE',
          message: `2 回のマニフェスト統合に失敗しました: ${error.message}`,
        }),
      );
    });

  return mergedManifests.andThen((manifests) =>
    Result.combine(
      first.observations.map((firstObs, index) => {
        const secondObs = second.observations[index];
        return secondObs === undefined
          ? err(
              newQaFailure({
                category: 'check_failed',
                code: 'seed_status_unstable',
                phase: 'OBSERVE',
                message: `2 回目の観測 index=${index} が欠落しています`,
              }),
            )
          : reconcileObservation({ first: firstObs, second: secondObs, index, volatiles, runId });
      }),
    ).map((observations) => ({
      manifests,
      observations,
      volatiles: [...new Set(volatiles)].toSorted(compareStrings),
    })),
  );
};
