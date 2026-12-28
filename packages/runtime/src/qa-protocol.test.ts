import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { TenantId, UserId } from './auth-context.type.ts';
import type { KeelEnvValue } from './keel-env.type.ts';
import {
  type CanaryToken,
  CanaryTokenSchema,
  type KeelQaResetRequest,
  KeelQaResetRequestSchema,
  KeelQaResetResponseSchema,
  QA_KEEL_ENVS,
  QA_NOW_COOKIE,
  QA_NOW_HEADER,
  QA_NOW_SOURCE,
  QA_RESET_PATH,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_ROLE_SOURCE,
  QA_RUN_ID_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_COOKIE,
  QA_USER_HEADER,
  QA_USER_SOURCE,
  type QaInputSource,
  type QaKeelEnv,
  type QaTenantKey,
  QaTenantKeySchema,
  type SeedCount,
  SeedCountSchema,
  type SeedEntitiesMap,
  type SeedEntityCounts,
  SeedEntityCountsSchema,
  type SeedEntityLabel,
  SeedEntityLabelSchema,
  type SeedEntityRef,
  SeedEntityRefSchema,
  type SeedEntityState,
  SeedEntityStateSchema,
  type SeedEpoch,
  SeedEpochSchema,
  type SeedManifest,
  type SeedScenarioName,
  SeedScenarioNameSchema,
} from './qa-protocol.ts';
import { defineSeedScenarios, validateSeedManifest } from './qa-seed.ts';
import type { RecordId } from './record-id.type.ts';
import type { RecordVersion } from './table.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const VALID_UUID_A = '96e038af-3fa3-54bc-8294-57df993ff158';
const VALID_UUID_B = 'ea963c7a-471d-5446-ad3c-40aa73185efc';

const validResetResponse = {
  schemaVersion: 1,
  scenario: 'default',
  epoch: '2026-01-01T09:00:00+09:00',
  tenants: {
    'tenant-a': {
      tenantId: 'tenant-a',
      canary: 'cnrya1x9q3',
      users: { admin: 'user-admin-tenant-a', viewer: 'user-viewer-tenant-a' },
    },
    'tenant-b': {
      tenantId: 'tenant-b',
      canary: 'cnryb7f4k2',
      users: { admin: 'user-admin-tenant-b', viewer: 'user-viewer-tenant-b' },
    },
  },
  entities: {
    'tenant-a': {
      invoices: {
        first: {
          id: VALID_UUID_A,
          state: 'active',
          version: 1,
          label: '請求書 A-001',
        },
      },
    },
    'tenant-b': {
      invoices: {
        marker: {
          id: VALID_UUID_B,
          state: 'softDeleted',
          version: 2,
          label: 'B社 cnryb7f4k2',
        },
      },
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 23, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 1 } },
  },
};

describe('@keel/runtime/qa-protocol constants', () => {
  it('QA 用の環境一覧・ヘッダー名・クッキー名・リセットパスを固定値で公開する', () => {
    expect(QA_KEEL_ENVS).toEqual(['local', 'qa', 'fuzz']);
    expect(QA_RUN_ID_HEADER).toBe('x-keel-qa-run-id');
    expect(QA_RESET_PATH).toBe('/__qa/reset');

    expect(QA_TENANT_HEADER).toBe('x-keel-tenant-id');
    expect(QA_TENANT_COOKIE).toBe('keel_qa_tenant');
    expect(QA_TENANT_SOURCE).toEqual({
      headerName: 'x-keel-tenant-id',
      cookieName: 'keel_qa_tenant',
    });

    expect(QA_ROLE_HEADER).toBe('x-keel-role');
    expect(QA_ROLE_COOKIE).toBe('keel_qa_role');
    expect(QA_ROLE_SOURCE).toEqual({
      headerName: 'x-keel-role',
      cookieName: 'keel_qa_role',
    });

    expect(QA_USER_HEADER).toBe('x-keel-user-id');
    expect(QA_USER_COOKIE).toBe('keel_qa_user');
    expect(QA_USER_SOURCE).toEqual({
      headerName: 'x-keel-user-id',
      cookieName: 'keel_qa_user',
    });

    expect(QA_NOW_HEADER).toBe('x-keel-qa-now');
    expect(QA_NOW_COOKIE).toBe('keel_qa_now');
    expect(QA_NOW_SOURCE).toEqual({
      headerName: 'x-keel-qa-now',
      cookieName: 'keel_qa_now',
    });
  });

  it('定数はリテラル型を保持し、QA_KEEL_ENVS は KeelEnvValue の部分集合である', () => {
    expectTypeOf<typeof QA_KEEL_ENVS>().toEqualTypeOf<readonly ['local', 'qa', 'fuzz']>();
    expectTypeOf<QaKeelEnv>().toEqualTypeOf<'local' | 'qa' | 'fuzz'>();
    expectTypeOf<QaKeelEnv>().toExtend<KeelEnvValue>();
    expectTypeOf<typeof QA_RUN_ID_HEADER>().toEqualTypeOf<'x-keel-qa-run-id'>();
    expectTypeOf<typeof QA_RESET_PATH>().toEqualTypeOf<'/__qa/reset'>();
    expectTypeOf<typeof QA_TENANT_HEADER>().toEqualTypeOf<'x-keel-tenant-id'>();
    expectTypeOf<typeof QA_TENANT_COOKIE>().toEqualTypeOf<'keel_qa_tenant'>();
    expectTypeOf<typeof QA_ROLE_HEADER>().toEqualTypeOf<'x-keel-role'>();
    expectTypeOf<typeof QA_ROLE_COOKIE>().toEqualTypeOf<'keel_qa_role'>();
    expectTypeOf<typeof QA_USER_HEADER>().toEqualTypeOf<'x-keel-user-id'>();
    expectTypeOf<typeof QA_USER_COOKIE>().toEqualTypeOf<'keel_qa_user'>();
    expectTypeOf<typeof QA_NOW_HEADER>().toEqualTypeOf<'x-keel-qa-now'>();
    expectTypeOf<typeof QA_NOW_COOKIE>().toEqualTypeOf<'keel_qa_now'>();
    expectTypeOf<typeof QA_TENANT_SOURCE>().toExtend<QaInputSource>();
    expectTypeOf<typeof QA_ROLE_SOURCE>().toExtend<QaInputSource>();
    expectTypeOf<typeof QA_USER_SOURCE>().toExtend<QaInputSource>();
    expectTypeOf<typeof QA_NOW_SOURCE>().toExtend<QaInputSource>();
  });
});

describe('KeelQaResetRequestSchema', () => {
  it('空オブジェクトで scenario に default を補完し、明示したシナリオ名を受理する', () => {
    expect(validateZodSchema(KeelQaResetRequestSchema, {})).toEqual(ok({ scenario: 'default' }));
    expect(validateZodSchema(KeelQaResetRequestSchema, { scenario: 'empty' })).toEqual(
      ok({ scenario: 'empty' }),
    );
    expectTypeOf<KeelQaResetRequest>().toEqualTypeOf<{ readonly scenario: string }>();
  });

  it('空文字や未知のキーを InvalidArgument として拒否する', () => {
    const emptyScenario = KeelQaResetRequestSchema.safeParse({ scenario: '' });
    expect(emptyScenario.success).toBe(false);
    expect(
      emptyScenario.success
        ? []
        : emptyScenario.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
    ).toEqual([{ field: 'scenario', message: 'シナリオ名は1文字以上で指定してください' }]);

    expect(
      validateZodSchema(KeelQaResetRequestSchema, { scenario: 'default', extra: 1 }).mapErr(
        (error) => error.kind,
      ),
    ).toEqual(err('InvalidArgument'));
  });
});

describe('KeelQaResetResponseSchema', () => {
  it('counts を含むシードマニフェストを受理し、推論型が SeedManifest と一致する', () => {
    const parsed = validateZodSchema(KeelQaResetResponseSchema, validResetResponse);

    expect(parsed).toEqual(ok(validResetResponse));
    expectTypeOf<z.infer<typeof KeelQaResetResponseSchema>>().toEqualTypeOf<SeedManifest>();
    expectTypeOf<SeedEntityRef['id']>().toEqualTypeOf<RecordId<string>>();
    expectTypeOf<RecordId<'invoices'>>().toExtend<SeedEntityRef['id']>();
    expectTypeOf<SeedEntityRef['id']>().not.toExtend<RecordId<'invoices'>>();
    expectTypeOf<SeedEntityRef['version']>().toEqualTypeOf<RecordVersion>();
    expectTypeOf<SeedManifest['tenants']['tenant-a']['tenantId']>().toEqualTypeOf<TenantId>();
    expectTypeOf<SeedManifest['tenants']['tenant-a']['users'][string]>().toEqualTypeOf<UserId>();
  });

  it.each([
    [
      'schemaVersion が 1 以外',
      { ...validResetResponse, schemaVersion: 2 },
      'schemaVersion',
      'シードマニフェストの schemaVersion は 1 を指定してください',
    ],
    [
      'schemaVersion が欠損',
      {
        scenario: validResetResponse.scenario,
        epoch: validResetResponse.epoch,
        tenants: validResetResponse.tenants,
        entities: validResetResponse.entities,
        counts: validResetResponse.counts,
      },
      'schemaVersion',
      'シードマニフェストの schemaVersion は 1 を指定してください',
    ],
    [
      'counts が欠損',
      {
        schemaVersion: validResetResponse.schemaVersion,
        scenario: validResetResponse.scenario,
        epoch: validResetResponse.epoch,
        tenants: validResetResponse.tenants,
        entities: validResetResponse.entities,
      },
      'counts',
      'Required',
    ],
    [
      'epoch にタイムゾーンがない',
      { ...validResetResponse, epoch: '2026-01-01T09:00:00' },
      'epoch',
      'シードの基準時刻はタイムゾーン付きの ISO 8601 形式で指定してください',
    ],
  ])('%s なら InvalidArgument を返す', (_label, input, field, message) => {
    const parsed = KeelQaResetResponseSchema.safeParse(input);

    expect(parsed.success).toBe(false);
    expect(
      parsed.success
        ? []
        : parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
    ).toEqual([{ field, message }]);
    expect(
      validateZodSchema(KeelQaResetResponseSchema, input).mapErr((error) => ({
        kind: error.kind,
        message: error.message,
      })),
    ).toEqual(err({ kind: 'InvalidArgument', message }));
  });

  it('ルート・tenants・tenant・entities・counts・ref・entityCounts の未知キーを拒否する', () => {
    const cases: readonly (readonly [string, unknown])[] = [
      ['ルート', { ...validResetResponse, extra: true }],
      [
        'tenants',
        {
          ...validResetResponse,
          tenants: {
            ...validResetResponse.tenants,
            'tenant-c': validResetResponse.tenants['tenant-a'],
          },
        },
      ],
      [
        'tenant-a',
        {
          ...validResetResponse,
          tenants: {
            ...validResetResponse.tenants,
            'tenant-a': { ...validResetResponse.tenants['tenant-a'], extra: 1 },
          },
        },
      ],
      [
        'entities',
        {
          ...validResetResponse,
          entities: { ...validResetResponse.entities, 'tenant-c': {} },
        },
      ],
      [
        'counts',
        {
          ...validResetResponse,
          counts: { ...validResetResponse.counts, 'tenant-c': {} },
        },
      ],
      [
        'SeedEntityRef',
        {
          ...validResetResponse,
          entities: {
            ...validResetResponse.entities,
            'tenant-a': {
              invoices: {
                first: { ...validResetResponse.entities['tenant-a'].invoices.first, extra: 1 },
              },
            },
          },
        },
      ],
      [
        'SeedEntityCounts',
        {
          ...validResetResponse,
          counts: {
            ...validResetResponse.counts,
            'tenant-a': { invoices: { active: 1, softDeleted: 0, extra: 1 } },
          },
        },
      ],
    ];

    for (const [, input] of cases) {
      expect(
        validateZodSchema(KeelQaResetResponseSchema, input).mapErr((error) => error.kind),
      ).toEqual(err('InvalidArgument'));
    }
  });

  it('SeedManifest 関連の個別スキーマと型をすべて公開する', () => {
    expect(validateZodSchema(QaTenantKeySchema, 'tenant-a')).toEqual(ok('tenant-a'));
    expect(validateZodSchema(CanaryTokenSchema, 'cnrya1x9q3')).toEqual(ok('cnrya1x9q3'));
    expect(validateZodSchema(SeedEntityStateSchema, 'active')).toEqual(ok('active'));
    expect(validateZodSchema(SeedEntityLabelSchema, '請求書 A-001')).toEqual(ok('請求書 A-001'));
    expect(validateZodSchema(SeedCountSchema, 0)).toEqual(ok(0));
    expect(validateZodSchema(SeedEpochSchema, '2026-01-01T00:00:00Z')).toEqual(
      ok('2026-01-01T00:00:00Z'),
    );
    expect(validateZodSchema(SeedScenarioNameSchema, 'default')).toEqual(ok('default'));
    expect(
      validateZodSchema(
        SeedEntityRefSchema,
        validResetResponse.entities['tenant-a'].invoices.first,
      ),
    ).toEqual(ok(validResetResponse.entities['tenant-a'].invoices.first));
    expect(validateZodSchema(SeedEntityCountsSchema, { active: 1, softDeleted: 2 })).toEqual(
      ok({ active: 1, softDeleted: 2 }),
    );

    expectTypeOf<QaTenantKey>().toEqualTypeOf<'tenant-a' | 'tenant-b'>();
    expectTypeOf<CanaryToken>().toExtend<string>();
    expectTypeOf<SeedEntityState>().toEqualTypeOf<'active' | 'softDeleted'>();
    expectTypeOf<SeedEntityLabel>().toExtend<string>();
    expectTypeOf<SeedCount>().toExtend<number>();
    expectTypeOf<SeedEpoch>().toExtend<string>();
    expectTypeOf<SeedScenarioName>().toExtend<string>();
    expectTypeOf<SeedEntityCounts>().toEqualTypeOf<{
      readonly active: SeedCount;
      readonly softDeleted: SeedCount;
    }>();
    expectTypeOf<SeedEntitiesMap>().toExtend<
      Readonly<Record<string, Readonly<Record<string, SeedEntityRef>>>>
    >();
  });
});

describe('validateSeedManifest / defineSeedScenarios.run での未知キー拒否', () => {
  it('validateSeedManifest はルートの未知のキーを取り除かずに InvalidArgument で拒否する', () => {
    const manifest = validateZodSchema(KeelQaResetResponseSchema, {
      ...validResetResponse,
      scenario: 'empty',
    });

    expect(manifest.andThen(validateSeedManifest)).toEqual(manifest);
    expect(
      manifest.map((value) => ({ ...value, extra: true })).andThen(validateSeedManifest),
    ).toEqual(
      err({
        kind: 'InvalidArgument',
        message: 'シードマニフェストの形式が不正です',
        fieldErrors: [{ field: '', message: "Unrecognized key(s) in object: 'extra'" }],
      }),
    );
  });

  it('defineSeedScenarios の run はルートの未知のキーを含むマニフェストを Internal として拒否する', async () => {
    const manifest = validateZodSchema(KeelQaResetResponseSchema, {
      ...validResetResponse,
      scenario: 'empty',
    })._unsafeUnwrap();
    const validRegistry = defineSeedScenarios({
      empty: () => manifest,
    });
    const invalidRegistry = defineSeedScenarios({
      empty: () => ({ ...manifest, extra: true }),
    });

    expect(await validRegistry.run('empty')).toEqual(ok(manifest));
    const failed = await invalidRegistry.run('empty');
    expect(
      failed.mapErr((error) => ({
        kind: error.kind,
        cause: error.kind === 'Internal' ? error.cause : undefined,
      })),
    ).toEqual(
      err({
        kind: 'Internal',
        cause: {
          kind: 'InvalidArgument',
          message: 'シードマニフェストの形式が不正です',
          fieldErrors: [{ field: '', message: "Unrecognized key(s) in object: 'extra'" }],
        },
      }),
    );
  });
});
