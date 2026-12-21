import { createHash } from 'node:crypto';
import { err, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import { newInternalError, newInvalidArgumentError } from './errors.ts';
import type { InternalError, InvalidArgumentError } from './errors.type.ts';
import {
  type CanaryToken,
  CanaryTokenSchema,
  type NonEmptySeedScenarios,
  type QaTenantKey,
  QaTenantKeySchema,
  type SeedEntitiesMap,
  type SeedEntityState,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  type SeedManifest,
  type SeedScenarioHandler,
  type SeedScenarioHandlers,
  SeedScenarioNameSchema,
  type SeedScenarioRegistry,
} from './qa-seed.type.ts';
import { type RecordId, RecordIdSchema } from './table.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const QA_ID_NAMESPACE = Buffer.from(
  '6b1f3c2e-8d4a-4f7b-9e05-2c7a1d9b3e64'.replaceAll('-', ''),
  'hex',
);

const UUID_VERSION_BYTE = 6;
const UUID_VARIANT_BYTE = 8;
const UUID_BYTE_LENGTH = 16;

const EMPTY_SCENARIO = 'empty';
const MIN_PAGINATED_ACTIVE_COUNT = 21;
const TENANT_B_ACTIVE_COUNT = 3;
const MIN_UPDATED_VERSION = 2;

const QA_TENANT_KEYS = QaTenantKeySchema.options;

const SeedTenantSchema = z
  .object({ tenantId: TenantIdSchema, canary: CanaryTokenSchema, users: z.record(UserIdSchema) })
  .readonly();

const SeedEntityCollectionsSchema = z.record(z.record(SeedEntityRefSchema));

const SeedEntityCountsMapSchema = z.record(SeedEntityCountsSchema);

const SeedManifestShapeSchema = z
  .object({
    schemaVersion: z.literal(1, {
      errorMap: () => ({ message: 'シードマニフェストの schemaVersion は 1 を指定してください' }),
    }),
    scenario: SeedScenarioNameSchema,
    epoch: SeedEpochSchema,
    tenants: z.object({ 'tenant-a': SeedTenantSchema, 'tenant-b': SeedTenantSchema }),
    entities: z.object({
      'tenant-a': SeedEntityCollectionsSchema,
      'tenant-b': SeedEntityCollectionsSchema,
    }),
    counts: z.object({
      'tenant-a': SeedEntityCountsMapSchema,
      'tenant-b': SeedEntityCountsMapSchema,
    }),
  })
  .readonly();

const newQaRecordId = (uuid: string): RecordId => RecordIdSchema.parse(uuid);

const applyUuidV5Bits = (byte: number, index: number): number =>
  index === UUID_VERSION_BYTE
    ? (byte & 0x0f) | 0x50
    : index === UUID_VARIANT_BYTE
      ? (byte & 0x3f) | 0x80
      : byte;

export const qaId = (tenantKey: QaTenantKey, entity: string, index: number): RecordId => {
  const digest = createHash('sha1')
    .update(QA_ID_NAMESPACE)
    .update(`${tenantKey}:${entity}:${String(index)}`)
    .digest()
    .subarray(0, UUID_BYTE_LENGTH);
  const hex = Array.from(digest, (byte, byteIndex) =>
    applyUuidV5Bits(byte, byteIndex).toString(16).padStart(2, '0'),
  ).join('');

  return newQaRecordId(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  );
};

export const parseCanaryToken = (value: unknown): Result<CanaryToken, InvalidArgumentError> =>
  validateZodSchema(CanaryTokenSchema, value);

const violation = (
  field: string,
  message: string,
): { readonly field: string; readonly message: string } => ({ field, message });

const collectRefs = (shape: z.infer<typeof SeedManifestShapeSchema>) =>
  QA_TENANT_KEYS.flatMap((tenantKey) =>
    Object.entries(shape.entities[tenantKey]).flatMap(([entity, refs]) =>
      Object.entries(refs).map(([name, ref]) => ({
        tenantKey,
        entity,
        ref,
        path: `entities.${tenantKey}.${entity}.${name}`,
      })),
    ),
  );

const collectEntityKeys = (shape: z.infer<typeof SeedManifestShapeSchema>): readonly string[] =>
  Array.from(
    new Set(
      QA_TENANT_KEYS.flatMap((tenantKey) => [
        ...Object.keys(shape.entities[tenantKey]),
        ...Object.keys(shape.counts[tenantKey]),
      ]),
    ),
  ).toSorted();

const checkTenants = (shape: z.infer<typeof SeedManifestShapeSchema>) => {
  const tenantA = shape.tenants['tenant-a'];
  const tenantB = shape.tenants['tenant-b'];
  return [
    ...(tenantA.tenantId === tenantB.tenantId
      ? [
          violation(
            'tenants.tenant-b.tenantId',
            'tenant-a と tenant-b には異なるテナント ID を指定してください',
          ),
        ]
      : []),
    ...(tenantA.canary.includes(tenantB.canary) || tenantB.canary.includes(tenantA.canary)
      ? [
          violation(
            'tenants.tenant-b.canary',
            'tenant-a と tenant-b には互いを含まない異なるカナリアトークンを指定してください',
          ),
        ]
      : []),
  ];
};

const checkRecordIds = (shape: z.infer<typeof SeedManifestShapeSchema>) => {
  const refs = collectRefs(shape);
  return refs
    .filter(
      (entry, index) =>
        refs.findIndex((other) => other.ref.id.toLowerCase() === entry.ref.id.toLowerCase()) !==
        index,
    )
    .map((entry) =>
      violation(`${entry.path}.id`, 'レコード ID がテナント内またはテナント間で重複しています'),
    );
};

const ownCounts = (
  shape: z.infer<typeof SeedManifestShapeSchema>,
  tenantKey: QaTenantKey,
  entity: string,
): z.infer<typeof SeedEntityCountsSchema> | undefined =>
  Object.hasOwn(shape.counts[tenantKey], entity) ? shape.counts[tenantKey][entity] : undefined;

const countRefs = (
  shape: z.infer<typeof SeedManifestShapeSchema>,
  tenantKey: QaTenantKey,
  entity: string,
  state: SeedEntityState,
): number =>
  Object.values(
    Object.hasOwn(shape.entities[tenantKey], entity)
      ? (shape.entities[tenantKey][entity] ?? {})
      : {},
  ).filter((ref) => ref.state === state).length;

const checkCounts = (shape: z.infer<typeof SeedManifestShapeSchema>) =>
  QA_TENANT_KEYS.flatMap((tenantKey) =>
    collectEntityKeys(shape).flatMap((entity) => {
      const counts = ownCounts(shape, tenantKey, entity);
      const hasEntities = Object.hasOwn(shape.entities[tenantKey], entity);
      return [
        ...(hasEntities
          ? []
          : [violation(`entities.${tenantKey}.${entity}`, 'エンティティの参照一覧がありません')]),
        ...(counts === undefined
          ? [violation(`counts.${tenantKey}.${entity}`, 'エンティティの件数がありません')]
          : [
              ...(countRefs(shape, tenantKey, entity, 'active') > counts.active
                ? [
                    violation(
                      `counts.${tenantKey}.${entity}.active`,
                      '有効な件数が名前付きの有効な参照数より少なくなっています',
                    ),
                  ]
                : []),
              ...(countRefs(shape, tenantKey, entity, 'softDeleted') > counts.softDeleted
                ? [
                    violation(
                      `counts.${tenantKey}.${entity}.softDeleted`,
                      '論理削除済みの件数が名前付きの論理削除済み参照数より少なくなっています',
                    ),
                  ]
                : []),
            ]),
      ];
    }),
  );

const checkCoverage = (shape: z.infer<typeof SeedManifestShapeSchema>) => {
  const hasPaginatedEntity = collectEntityKeys(shape).some(
    (entity) =>
      (ownCounts(shape, 'tenant-a', entity)?.active ?? 0) >= MIN_PAGINATED_ACTIVE_COUNT &&
      ownCounts(shape, 'tenant-b', entity)?.active === TENANT_B_ACTIVE_COUNT,
  );
  const softDeletedTotal = QA_TENANT_KEYS.flatMap((tenantKey) =>
    Object.values(shape.counts[tenantKey]),
  ).reduce((total, counts) => total + counts.softDeleted, 0);
  const hasUpdatedRef = collectRefs(shape).some(
    (entry) => entry.ref.version >= MIN_UPDATED_VERSION,
  );
  return [
    ...(hasPaginatedEntity
      ? []
      : [
          violation(
            'counts',
            'tenant-a に有効なレコードが21件以上、tenant-b に3件あるエンティティが1つ以上必要です',
          ),
        ]),
    ...(softDeletedTotal >= 1
      ? []
      : [violation('counts', '論理削除済みのレコードが1件以上必要です')]),
    ...(hasUpdatedRef
      ? []
      : [violation('entities', 'version が2以上のレコード参照が1件以上必要です')]),
  ];
};

const checkCanaryPresence = (shape: z.infer<typeof SeedManifestShapeSchema>) => {
  const canary = shape.tenants['tenant-b'].canary;
  return collectRefs(shape).some(
    (entry) => entry.tenantKey === 'tenant-b' && entry.ref.label.includes(canary),
  )
    ? []
    : [
        violation(
          'entities.tenant-b',
          'tenant-b のカナリアトークンを含むラベルのレコード参照が1件以上必要です',
        ),
      ];
};

const FOREIGN_TENANT: Readonly<Record<QaTenantKey, QaTenantKey>> = {
  'tenant-a': 'tenant-b',
  'tenant-b': 'tenant-a',
};

const checkCanaryIsolation = (shape: z.infer<typeof SeedManifestShapeSchema>) => {
  const foreignCanary: Readonly<Record<QaTenantKey, string>> = {
    'tenant-a': shape.tenants[FOREIGN_TENANT['tenant-a']].canary,
    'tenant-b': shape.tenants[FOREIGN_TENANT['tenant-b']].canary,
  };
  return collectRefs(shape)
    .filter((entry) =>
      entry.ref.label.toLowerCase().includes(foreignCanary[entry.tenantKey].toLowerCase()),
    )
    .map((entry) =>
      violation(
        `${entry.path}.label`,
        `${FOREIGN_TENANT[entry.tenantKey]} のカナリアトークンが ${entry.tenantKey} のデータに含まれています`,
      ),
    );
};

const findViolations = (shape: z.infer<typeof SeedManifestShapeSchema>) => [
  ...checkTenants(shape),
  ...checkRecordIds(shape),
  ...checkCounts(shape),
  ...(shape.scenario === EMPTY_SCENARIO
    ? []
    : [...checkCoverage(shape), ...checkCanaryPresence(shape)]),
  ...checkCanaryIsolation(shape),
];

const checkSeedManifest = (
  manifest: unknown,
): Result<z.infer<typeof SeedManifestShapeSchema>, InvalidArgumentError> => {
  const parsed = SeedManifestShapeSchema.safeParse(manifest);
  if (!parsed.success) {
    return err(
      newInvalidArgumentError(
        'シードマニフェストの形式が不正です',
        parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      ),
    );
  }
  const violations = findViolations(parsed.data);
  return violations.length === 0
    ? ok(parsed.data)
    : err(newInvalidArgumentError('シードマニフェストが不変条件を満たしていません', violations));
};

export const validateSeedManifest = <TRole extends string, TEntities extends SeedEntitiesMap>(
  manifest: SeedManifest<TRole, TEntities>,
): Result<SeedManifest<TRole, TEntities>, InvalidArgumentError> =>
  checkSeedManifest(manifest).map(() => manifest);

const loadManifest = <TManifest extends SeedManifest, TError>(
  handler: SeedScenarioHandler<TManifest, TError>,
): ResultAsync<TManifest, TError | InternalError> => {
  const source = handler();
  if (!('then' in source)) {
    return okAsync(source);
  }
  return ResultAsync.fromPromise(Promise.resolve(source), newInternalError).andThen((resolved) =>
    resolved.match<Result<TManifest, TError | InternalError>>(
      (manifest) => ok(manifest),
      (error) => err(error),
    ),
  );
};

const verifyScenarioManifest = <TManifest extends SeedManifest>(
  name: string,
  manifest: TManifest,
): Result<TManifest, InternalError> =>
  checkSeedManifest(manifest)
    .andThen((shape) =>
      shape.scenario === name
        ? ok(manifest)
        : err(
            newInvalidArgumentError(
              `シナリオ ${name} のマニフェストに別のシナリオ名 ${shape.scenario} が設定されています`,
            ),
          ),
    )
    .mapErr(newInternalError);

export const defineSeedScenarios = <
  TKey extends string,
  TManifest extends SeedManifest,
  TError = never,
>(
  scenarios: SeedScenarioHandlers<TKey, TManifest, TError> & NonEmptySeedScenarios<TKey>,
): SeedScenarioRegistry<TKey, TManifest, TError> => {
  const ScenarioKeySchema = z.custom<TKey>(
    (value) => typeof value === 'string' && Object.hasOwn(scenarios, value),
  );
  const names = Object.keys(scenarios).flatMap((key) => {
    const parsed = ScenarioKeySchema.safeParse(key);
    return parsed.success ? [parsed.data] : [];
  });
  const unknownScenarioMessage = `シナリオ名が不正です。登録済みのシナリオ (${names.join(' / ')}) から指定してください`;

  const resolve = (scenario: unknown): Result<TKey, InvalidArgumentError> => {
    const parsed = ScenarioKeySchema.safeParse(scenario);
    return parsed.success
      ? ok(parsed.data)
      : err(
          newInvalidArgumentError(unknownScenarioMessage, [
            { field: 'scenario', message: unknownScenarioMessage },
          ]),
        );
  };

  const run = (
    scenario: unknown,
  ): ResultAsync<TManifest, InvalidArgumentError | InternalError | TError> =>
    resolve(scenario).asyncAndThen((name) =>
      loadManifest(scenarios[name]).andThen((manifest) => verifyScenarioManifest(name, manifest)),
    );

  return { scenarios, names, resolve, run };
};
