import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import { newInternalError, newInvalidArgumentError, newNotFoundError } from './errors.ts';
import type { InternalError, InvalidArgumentError, NotFoundError } from './errors.type.ts';
import { defineSeedScenarios, parseCanaryToken, qaId, validateSeedManifest } from './qa-seed.ts';
import {
  type CanaryToken,
  CanaryTokenSchema,
  type QaTenantKey,
  type SeedEntityCounts,
  SeedEntityCountsSchema,
  type SeedEntityRef,
  SeedEntityRefSchema,
  type SeedEntityState,
  SeedEpochSchema,
  type SeedManifest,
  type SeedScenarioContext,
  type SeedScenarioHandlers,
  SeedScenarioNameSchema,
} from './qa-seed.type.ts';
import { newRecordIdSchema } from './record-id.ts';
import type { RecordId } from './record-id.type.ts';

type Role = 'admin' | 'viewer';

type Entities = {
  readonly invoices: Readonly<Record<string, SeedEntityRef>>;
};

type Manifest = SeedManifest<Role, Entities>;

const UUID_V5_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const INVALID_CANARY = 'カナリアトークンは8文字以上の半角英小文字・数字で指定してください';
const SHAPE_MESSAGE = 'シードマニフェストの形式が不正です';
const INVARIANT_MESSAGE = 'シードマニフェストが不変条件を満たしていません';
const PAGINATION_COVERAGE =
  'tenant-a に有効なレコードが21件以上、tenant-b に3件あるエンティティが1つ以上必要です';
const SOFT_DELETED_COVERAGE = '論理削除済みのレコードが1件以上必要です';
const VERSION_COVERAGE = 'version が2以上のレコード参照が1件以上必要です';
const CANARY_PRESENCE = 'tenant-b のカナリアトークンを含むラベルのレコード参照が1件以上必要です';
const CANARY_LEAK = 'tenant-b のカナリアトークンが tenant-a のデータに含まれています';
const REVERSE_CANARY_LEAK = 'tenant-a のカナリアトークンが tenant-b のデータに含まれています';
const DUPLICATE_ID = 'レコード ID がテナント内またはテナント間で重複しています';

const CANARY_A = 'cnrya1x9q3';
const CANARY_B = 'cnryb7f4k2';

const invariantError = (violations: readonly (readonly [string, string])[]): InvalidArgumentError =>
  newInvalidArgumentError(
    INVARIANT_MESSAGE,
    violations.map(([field, message]) => ({ field, message })),
  );

const shapeError = (violations: readonly (readonly [string, string])[]): InvalidArgumentError =>
  newInvalidArgumentError(
    SHAPE_MESSAGE,
    violations.map(([field, message]) => ({ field, message })),
  );

const canary = (value: string): CanaryToken => CanaryTokenSchema.parse(value);

const ref = (
  tenantKey: QaTenantKey,
  index: number,
  state: SeedEntityState,
  version: number,
  label: string,
): SeedEntityRef =>
  SeedEntityRefSchema.parse({ id: qaId(tenantKey, 'invoice', index), state, version, label });

const counts = (active: number, softDeleted: number): SeedEntityCounts =>
  SeedEntityCountsSchema.parse({ active, softDeleted });

const tenant = (tenantKey: QaTenantKey, token: string) => ({
  tenantId: TenantIdSchema.parse(tenantKey),
  canary: canary(token),
  users: {
    admin: UserIdSchema.parse(`user-admin-${tenantKey}`),
    viewer: UserIdSchema.parse(`user-viewer-${tenantKey}`),
  },
});

const defaultManifest: Manifest = {
  schemaVersion: 1,
  scenario: SeedScenarioNameSchema.parse('default'),
  epoch: SeedEpochSchema.parse('2026-01-01T09:00:00+09:00'),
  tenants: {
    'tenant-a': tenant('tenant-a', CANARY_A),
    'tenant-b': tenant('tenant-b', CANARY_B),
  },
  entities: {
    'tenant-a': {
      invoices: {
        first: ref('tenant-a', 1, 'active', 1, '請求書 A-001'),
        edited: ref('tenant-a', 2, 'active', 2, '請求書 A-002 (更新済み)'),
        removed: ref('tenant-a', 3, 'softDeleted', 2, '請求書 A-003 (削除済み)'),
        marker: ref('tenant-a', 4, 'active', 1, `A社 ${CANARY_A}`),
      },
    },
    'tenant-b': {
      invoices: {
        first: ref('tenant-b', 1, 'active', 1, '請求書 B-001'),
        edited: ref('tenant-b', 2, 'active', 2, '請求書 B-002 (更新済み)'),
        marker: ref('tenant-b', 3, 'active', 1, `B社 ${CANARY_B}`),
        removed: ref('tenant-b', 4, 'softDeleted', 2, '請求書 B-004 (削除済み)'),
      },
    },
  },
  counts: {
    'tenant-a': { invoices: counts(23, 1) },
    'tenant-b': { invoices: counts(3, 1) },
  },
};

const emptyManifest: Manifest = {
  ...defaultManifest,
  scenario: SeedScenarioNameSchema.parse('empty'),
  entities: { 'tenant-a': { invoices: {} }, 'tenant-b': { invoices: {} } },
  counts: {
    'tenant-a': { invoices: counts(0, 0) },
    'tenant-b': { invoices: counts(0, 0) },
  },
};

const withEntities = (
  manifest: Manifest,
  tenantKey: QaTenantKey,
  invoices: Readonly<Record<string, SeedEntityRef>>,
): Manifest => ({
  ...manifest,
  entities: { ...manifest.entities, [tenantKey]: { invoices } },
});

const withCounts = (
  manifest: Manifest,
  tenantKey: QaTenantKey,
  invoiceCounts: SeedEntityCounts,
): Manifest => ({
  ...manifest,
  counts: { ...manifest.counts, [tenantKey]: { invoices: invoiceCounts } },
});

const unchecked = (value: unknown): SeedManifest =>
  z.custom<SeedManifest>((raw) => typeof raw === 'object' && raw !== null).parse(value);

describe('qaId', () => {
  it('RFC 4122 の UUIDv5 形式の RecordId を返す', () => {
    const id = qaId('tenant-a', 'invoice', 1);

    expect(id).toMatch(UUID_V5_PATTERN);
    expect(newRecordIdSchema('invoice').safeParse(id).success).toBe(true);
    expectTypeOf(id).toEqualTypeOf<RecordId<'invoice'>>();
  });

  it('エンティティ名が決まらなければテーブルを問わない ID を返し、ユニオンや空文字は型エラーになる', () => {
    const entity: string = 'invoice';

    expectTypeOf(qaId('tenant-a', entity, 1)).toEqualTypeOf<RecordId<string>>();
    expectTypeOf<Parameters<typeof qaId<'invoice'>>[1]>().toEqualTypeOf<'invoice'>();
    expectTypeOf<Parameters<typeof qaId<'invoice' | 'client'>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof qaId<''>>[1]>().toBeNever();
  });

  it('固定の名前空間で決定的に計算され、Python の uuid.uuid5 と一致する', () => {
    expect(qaId('tenant-a', 'invoice', 1)).toBe('96e038af-3fa3-54bc-8294-57df993ff158');
    expect(qaId('tenant-b', 'invoice', 1)).toBe('ea963c7a-471d-5446-ad3c-40aa73185efc');
    expect(qaId('tenant-a', 'invoice', 2)).toBe('9fd34dcf-37f2-5348-a607-be728db2c52d');
    expect(qaId('tenant-a', 'invoice', 1)).toBe(qaId('tenant-a', 'invoice', 1));
  });

  it('テナント・エンティティ・連番のいずれかが異なれば衝突しない', () => {
    const ids = (['tenant-a', 'tenant-b'] as const).flatMap((tenantKey) =>
      ['invoice', 'customer', 'invoice-line'].flatMap((entity) =>
        Array.from({ length: 100 }, (_, index) => qaId(tenantKey, entity, index)),
      ),
    );

    expect(new Set(ids).size).toBe(600);
    expect(ids.every((id) => UUID_V5_PATTERN.test(id))).toBe(true);
  });

  it('同じエンティティと連番でもテナントが違えば別の ID になる', () => {
    expect(qaId('tenant-a', 'invoice', 0)).not.toBe(qaId('tenant-b', 'invoice', 0));
  });
});

describe('parseCanaryToken / CanaryTokenSchema', () => {
  it.each(['cnryb7f4k2', 'abcdefgh', '12345678', 'a1b2c3d4e5f6g7h8'])(
    '%s を受け付ける',
    (value) => {
      expect(parseCanaryToken(value)).toEqual(ok(value));
    },
  );

  it.each([
    ['全角文字', '［B社］'],
    ['全角英数字', 'ｃｎｒｙｂ７ｆ４ｋ２'],
    ['大文字', 'CNRYB7F4K2'],
    ['ハイフン', 'cnry-b7f4k2'],
    ['アンダースコア', 'cnry_b7f4k2'],
    ['空白', ' cnryb7f4k2'],
    ['7 文字', 'cnryb7f'],
    ['空文字', ''],
    ['数値', 12345678],
    ['undefined', undefined],
  ])('%s は InvalidArgument になる', (_label, value) => {
    expect(parseCanaryToken(value)).toEqual(err(newInvalidArgumentError(INVALID_CANARY)));
  });

  it('ブランド型は素の文字列と区別される', () => {
    expectTypeOf<CanaryToken>().toExtend<string>();
    expectTypeOf<string>().not.toExtend<CanaryToken>();
  });
});

describe('validateSeedManifest', () => {
  it('不変条件を満たす default マニフェストをそのまま返す', () => {
    expect(validateSeedManifest(defaultManifest)).toEqual(ok(defaultManifest));
  });

  it('empty シナリオは件数 0 でも D3 / D4 の網羅条件を免除される', () => {
    expect(validateSeedManifest(emptyManifest)).toEqual(ok(emptyManifest));
  });

  it('名前付き参照のリテラル型を保ったまま返す', () => {
    const typed: SeedManifest<'admin', { readonly invoices: { readonly first: SeedEntityRef } }> = {
      ...defaultManifest,
      tenants: {
        'tenant-a': { ...tenant('tenant-a', CANARY_A), users: tenant('tenant-a', CANARY_A).users },
        'tenant-b': { ...tenant('tenant-b', CANARY_B), users: tenant('tenant-b', CANARY_B).users },
      },
      entities: {
        'tenant-a': { invoices: { first: ref('tenant-a', 1, 'active', 2, '請求書 A-001') } },
        'tenant-b': { invoices: { first: ref('tenant-b', 1, 'active', 1, `B社 ${CANARY_B}`) } },
      },
    };

    const result = validateSeedManifest(typed);

    expect(result.map((manifest) => manifest.entities['tenant-b'].invoices.first.label)).toEqual(
      ok(`B社 ${CANARY_B}`),
    );
    expectTypeOf(result).toEqualTypeOf<
      Result<
        SeedManifest<'admin', { readonly invoices: { readonly first: SeedEntityRef } }>,
        InvalidArgumentError
      >
    >();
  });

  describe('D1: 形式とテナント', () => {
    it.each([
      [
        'schemaVersion が 1 以外',
        { schemaVersion: 2 },
        'schemaVersion',
        'シードマニフェストの schemaVersion は 1 を指定してください',
      ],
      [
        'scenario が空文字',
        { scenario: '' },
        'scenario',
        'シナリオ名は1文字以上で指定してください',
      ],
      [
        'epoch が日時でない',
        { epoch: 'yesterday' },
        'epoch',
        'シードの基準時刻はタイムゾーン付きの ISO 8601 形式で指定してください',
      ],
      [
        'epoch にタイムゾーンがない',
        { epoch: '2026-01-01T09:00:00' },
        'epoch',
        'シードの基準時刻はタイムゾーン付きの ISO 8601 形式で指定してください',
      ],
    ])('%s なら InvalidArgument になる', (_label, override, field, message) => {
      expect(validateSeedManifest(unchecked({ ...defaultManifest, ...override }))).toEqual(
        err(shapeError([[field, message]])),
      );
    });

    it('tenant-b が欠けていたら InvalidArgument になる', () => {
      const manifest = unchecked({
        ...defaultManifest,
        tenants: { 'tenant-a': defaultManifest.tenants['tenant-a'] },
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(shapeError([['tenants.tenant-b', 'Required']])),
      );
    });

    it('カナリアトークンが ASCII 英小文字・数字でなければ InvalidArgument になる', () => {
      const manifest = unchecked({
        ...defaultManifest,
        tenants: {
          ...defaultManifest.tenants,
          'tenant-b': { ...defaultManifest.tenants['tenant-b'], canary: '［B社］' },
        },
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(shapeError([['tenants.tenant-b.canary', INVALID_CANARY]])),
      );
    });

    it('tenant-a と tenant-b のテナント ID が同じなら InvalidArgument になる', () => {
      const manifest: Manifest = {
        ...defaultManifest,
        tenants: {
          ...defaultManifest.tenants,
          'tenant-b': {
            ...defaultManifest.tenants['tenant-b'],
            tenantId: defaultManifest.tenants['tenant-a'].tenantId,
          },
        },
      };

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            [
              'tenants.tenant-b.tenantId',
              'tenant-a と tenant-b には異なるテナント ID を指定してください',
            ],
          ]),
        ),
      );
    });

    const CANARY_CONFLICT = [
      'tenants.tenant-b.canary',
      'tenant-a と tenant-b には互いを含まない異なるカナリアトークンを指定してください',
    ] as const;

    it.each([
      [
        '同じ',
        CANARY_A,
        [
          CANARY_CONFLICT,
          ['entities.tenant-a.invoices.marker.label', CANARY_LEAK],
          ['entities.tenant-b.invoices.marker.label', REVERSE_CANARY_LEAK],
        ],
      ],
      [
        'tenant-a のトークンを含む',
        `${CANARY_A}x`,
        [CANARY_CONFLICT, ['entities.tenant-b.invoices.marker.label', REVERSE_CANARY_LEAK]],
      ],
      [
        'tenant-a のトークンの一部',
        CANARY_A.slice(0, 8),
        [CANARY_CONFLICT, ['entities.tenant-a.invoices.marker.label', CANARY_LEAK]],
      ],
    ] as const)('カナリアトークンが%sなら InvalidArgument になる', (_label, token, violations) => {
      const manifest: Manifest = {
        ...withEntities(defaultManifest, 'tenant-b', {
          ...defaultManifest.entities['tenant-b'].invoices,
          marker: ref('tenant-b', 3, 'active', 1, `B社 ${token}`),
        }),
        tenants: {
          ...defaultManifest.tenants,
          'tenant-b': { ...defaultManifest.tenants['tenant-b'], canary: canary(token) },
        },
      };

      expect(validateSeedManifest(manifest)).toEqual(err(invariantError(violations)));
    });
  });

  describe('D2: ID の分離と件数の整合', () => {
    it('テナント間で RecordId が重複したら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-b', {
        ...defaultManifest.entities['tenant-b'].invoices,
        first: SeedEntityRefSchema.parse({
          id: qaId('tenant-a', 'invoice', 1),
          state: 'active',
          version: 1,
          label: '請求書 B-001',
        }),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-b.invoices.first.id', DUPLICATE_ID]])),
      );
    });

    it('テナント内で RecordId が重複したら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-a', {
        ...defaultManifest.entities['tenant-a'].invoices,
        copy: ref('tenant-a', 1, 'active', 1, '請求書 A-001 (複製)'),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-a.invoices.copy.id', DUPLICATE_ID]])),
      );
    });

    it('テナント内で大文字小文字だけが異なる RecordId が重複したら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-a', {
        ...defaultManifest.entities['tenant-a'].invoices,
        copy: SeedEntityRefSchema.parse({
          id: qaId('tenant-a', 'invoice', 1).toUpperCase(),
          state: 'active',
          version: 1,
          label: '請求書 A-001 (複製)',
        }),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-a.invoices.copy.id', DUPLICATE_ID]])),
      );
    });

    it('tenant-a の小文字と tenant-b の大文字で RecordId が重複したら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-b', {
        ...defaultManifest.entities['tenant-b'].invoices,
        first: SeedEntityRefSchema.parse({
          id: qaId('tenant-a', 'invoice', 1).toUpperCase(),
          state: 'active',
          version: 1,
          label: '請求書 B-001',
        }),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-b.invoices.first.id', DUPLICATE_ID]])),
      );
    });

    it('counts にエンティティの件数がなければ InvalidArgument になる', () => {
      const manifest = unchecked({
        ...defaultManifest,
        counts: { ...defaultManifest.counts, 'tenant-b': {} },
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            ['counts.tenant-b.invoices', 'エンティティの件数がありません'],
            ['counts', PAGINATION_COVERAGE],
          ]),
        ),
      );
    });

    it('entities にない件数だけのエンティティがあれば InvalidArgument になる', () => {
      const manifest = unchecked({
        ...defaultManifest,
        counts: {
          'tenant-a': { ...defaultManifest.counts['tenant-a'], payments: counts(0, 0) },
          'tenant-b': { ...defaultManifest.counts['tenant-b'], payments: counts(0, 0) },
        },
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            ['entities.tenant-a.payments', 'エンティティの参照一覧がありません'],
            ['entities.tenant-b.payments', 'エンティティの参照一覧がありません'],
          ]),
        ),
      );
    });

    it.each([
      ['負の件数', -1],
      ['小数の件数', 1.5],
      ['安全な整数を超える件数', Number.MAX_SAFE_INTEGER + 1],
    ])('%s は InvalidArgument になる', (_label, active) => {
      const manifest = unchecked({
        ...defaultManifest,
        counts: {
          ...defaultManifest.counts,
          'tenant-a': { invoices: { active, softDeleted: 1 } },
        },
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          shapeError([
            [
              'counts.tenant-a.invoices.active',
              'シードデータの件数は0以上の整数で指定してください',
            ],
          ]),
        ),
      );
    });

    it('DB 実測の件数は名前付き参照より多くてもよい', () => {
      const manifest = withCounts(defaultManifest, 'tenant-a', counts(500, 40));

      expect(validateSeedManifest(manifest)).toEqual(ok(manifest));
    });

    it('有効な名前付き参照が counts.active を超えたら InvalidArgument になる', () => {
      const manifest = withCounts(defaultManifest, 'tenant-b', counts(2, 1));

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            [
              'counts.tenant-b.invoices.active',
              '有効な件数が名前付きの有効な参照数より少なくなっています',
            ],
            ['counts', PAGINATION_COVERAGE],
          ]),
        ),
      );
    });

    it('論理削除済みの名前付き参照が counts.softDeleted を超えたら InvalidArgument になる', () => {
      const manifest = withCounts(defaultManifest, 'tenant-a', counts(23, 0));

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            [
              'counts.tenant-a.invoices.softDeleted',
              '論理削除済みの件数が名前付きの論理削除済み参照数より少なくなっています',
            ],
          ]),
        ),
      );
    });

    it('empty シナリオでも ID の重複は検出する', () => {
      const manifest = withCounts(
        withEntities(
          withEntities(emptyManifest, 'tenant-a', {
            first: ref('tenant-a', 1, 'active', 1, 'A'),
          }),
          'tenant-b',
          { first: ref('tenant-a', 1, 'active', 1, 'B') },
        ),
        'tenant-a',
        counts(1, 0),
      );

      expect(validateSeedManifest(withCounts(manifest, 'tenant-b', counts(1, 0)))).toEqual(
        err(invariantError([['entities.tenant-b.invoices.first.id', DUPLICATE_ID]])),
      );
    });
  });

  describe('D3: 非 empty シナリオの網羅性', () => {
    it.each([
      ['tenant-a の有効件数が 20 件', 'tenant-a', counts(20, 1)],
      ['tenant-b の有効件数が 4 件', 'tenant-b', counts(4, 1)],
    ] as const)('%s なら InvalidArgument になる', (_label, tenantKey, invoiceCounts) => {
      expect(validateSeedManifest(withCounts(defaultManifest, tenantKey, invoiceCounts))).toEqual(
        err(invariantError([['counts', PAGINATION_COVERAGE]])),
      );
    });

    it('論理削除済みのレコードが 1 件もなければ InvalidArgument になる', () => {
      const { removed: _removedA, ...invoicesA } = defaultManifest.entities['tenant-a'].invoices;
      const { removed: _removedB, ...invoicesB } = defaultManifest.entities['tenant-b'].invoices;
      const manifest = withCounts(
        withCounts(
          withEntities(withEntities(defaultManifest, 'tenant-a', invoicesA), 'tenant-b', invoicesB),
          'tenant-a',
          counts(23, 0),
        ),
        'tenant-b',
        counts(3, 0),
      );

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['counts', SOFT_DELETED_COVERAGE]])),
      );
    });

    it('version が 2 以上の参照が 1 件もなければ InvalidArgument になる', () => {
      const manifest = withEntities(
        withEntities(defaultManifest, 'tenant-a', {
          first: ref('tenant-a', 1, 'active', 1, '請求書 A-001'),
        }),
        'tenant-b',
        { marker: ref('tenant-b', 3, 'active', 1, `B社 ${CANARY_B}`) },
      );

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities', VERSION_COVERAGE]])),
      );
    });

    it('empty 以外の空シナリオは D3 / D4 の網羅条件をすべて満たさない', () => {
      const manifest: Manifest = {
        ...emptyManifest,
        scenario: SeedScenarioNameSchema.parse('blank'),
      };

      expect(validateSeedManifest(manifest)).toEqual(
        err(
          invariantError([
            ['counts', PAGINATION_COVERAGE],
            ['counts', SOFT_DELETED_COVERAGE],
            ['entities', VERSION_COVERAGE],
            ['entities.tenant-b', CANARY_PRESENCE],
          ]),
        ),
      );
    });
  });

  describe('D4: カナリアトークン', () => {
    it('tenant-b のラベルにカナリアトークンがなければ InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-b', {
        ...defaultManifest.entities['tenant-b'].invoices,
        marker: ref('tenant-b', 3, 'active', 1, 'B社'),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-b', CANARY_PRESENCE]])),
      );
    });

    it('tenant-b のカナリアトークンが tenant-a のラベルに含まれたら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-a', {
        ...defaultManifest.entities['tenant-a'].invoices,
        first: ref('tenant-a', 1, 'active', 1, `漏洩 ${CANARY_B}`),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-a.invoices.first.label', CANARY_LEAK]])),
      );
    });

    it('tenant-a のカナリアトークンが tenant-b のラベルに含まれたら InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-b', {
        ...defaultManifest.entities['tenant-b'].invoices,
        first: ref('tenant-b', 1, 'active', 1, `漏洩 ${CANARY_A}`),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-b.invoices.first.label', REVERSE_CANARY_LEAK]])),
      );
    });

    it('tenant-b のカナリアトークンが大文字で tenant-a のラベルに含まれても InvalidArgument になる', () => {
      const manifest = withEntities(defaultManifest, 'tenant-a', {
        ...defaultManifest.entities['tenant-a'].invoices,
        first: ref('tenant-a', 1, 'active', 1, `漏洩 ${CANARY_B.toUpperCase()}`),
      });

      expect(validateSeedManifest(manifest)).toEqual(
        err(invariantError([['entities.tenant-a.invoices.first.label', CANARY_LEAK]])),
      );
    });
  });
});

describe('defineSeedScenarios', () => {
  const EPOCH = '2026-01-01T09:00:00+09:00';
  const UNKNOWN_SCENARIO =
    'シナリオ名が不正です。登録済みのシナリオ (default / empty) から指定してください';
  const unknownScenarioError = newInvalidArgumentError(UNKNOWN_SCENARIO, [
    { field: 'scenario', message: UNKNOWN_SCENARIO },
  ]);

  const registry = defineSeedScenarios({
    default: { epoch: EPOCH, run: () => defaultManifest },
    empty: {
      epoch: EPOCH,
      run: (): ResultAsync<Manifest, NotFoundError> => okAsync(emptyManifest),
    },
  });

  it('シナリオ名をリテラル型のまま保持する', () => {
    expect(registry.names).toEqual(['default', 'empty']);
    expectTypeOf(registry.names).toEqualTypeOf<readonly ('default' | 'empty')[]>();
    expectTypeOf(registry.resolve).returns.toEqualTypeOf<
      Result<'default' | 'empty', InvalidArgumentError>
    >();
    expectTypeOf(registry.run).returns.toEqualTypeOf<
      ResultAsync<Manifest, InvalidArgumentError | InternalError | NotFoundError>
    >();
  });

  it('同期ハンドラだけなら追加のエラー型を持たない', () => {
    const syncRegistry = defineSeedScenarios({
      default: { epoch: EPOCH, run: () => defaultManifest },
    });

    expectTypeOf(syncRegistry.run).returns.toEqualTypeOf<
      ResultAsync<Manifest, InvalidArgumentError | InternalError>
    >();
  });

  it('登録済みのシナリオ名を解決する', () => {
    expect(registry.resolve('default')).toEqual(ok('default'));
    expect(registry.resolve('empty')).toEqual(ok('empty'));
  });

  it.each([
    ['未指定', undefined],
    ['null', null],
    ['空文字', ''],
    ['未登録の名前', 'missing'],
    ['大文字違い', 'Default'],
    ['プロトタイプのプロパティ', 'toString'],
    ['__proto__', '__proto__'],
    ['数値', 1],
    ['オブジェクト', { scenario: 'default' }],
  ])('%s は InvalidArgument になる', (_label, scenario) => {
    expect(registry.resolve(scenario)).toEqual(err(unknownScenarioError));
  });

  it('同期ハンドラのマニフェストを検証して返す', async () => {
    expect(await registry.run('default')).toEqual(ok(defaultManifest));
  });

  it('ResultAsync を返すハンドラのマニフェストを検証して返す', async () => {
    expect(await registry.run('empty')).toEqual(ok(emptyManifest));
  });

  it('別インスタンスの neverthrow が生成した ResultAsync (instanceof false) でも正しく解決する', async () => {
    const foreignOk = new Proxy(okAsync(emptyManifest), {
      getPrototypeOf: () => Object.prototype,
    });
    const foreignErr = new Proxy(errAsync(newNotFoundError()), {
      getPrototypeOf: () => Object.prototype,
    });
    expect(foreignOk instanceof ResultAsync).toBe(false);
    expect(foreignErr instanceof ResultAsync).toBe(false);

    const crossRealm = defineSeedScenarios({
      empty: { epoch: EPOCH, run: (): ResultAsync<Manifest, NotFoundError> => foreignOk },
      default: { epoch: EPOCH, run: (): ResultAsync<Manifest, NotFoundError> => foreignErr },
    });

    expect(await crossRealm.run('empty')).toEqual(ok(emptyManifest));
    expect(await crossRealm.run('default')).toEqual(err(newNotFoundError()));
  });

  it('未登録のシナリオはハンドラを呼ばずに InvalidArgument を返す', async () => {
    const calls: string[] = [];
    const tracked = defineSeedScenarios({
      default: {
        epoch: EPOCH,
        run: () => {
          calls.push('default');
          return defaultManifest;
        },
      },
    });

    expect(await tracked.run('missing')).toEqual(
      err(
        newInvalidArgumentError(
          'シナリオ名が不正です。登録済みのシナリオ (default) から指定してください',
          [
            {
              field: 'scenario',
              message: 'シナリオ名が不正です。登録済みのシナリオ (default) から指定してください',
            },
          ],
        ),
      ),
    );
    expect(calls).toEqual([]);
  });

  it('ハンドラのエラーはそのまま返す', async () => {
    const failing = defineSeedScenarios({
      default: {
        epoch: EPOCH,
        run: (): ResultAsync<Manifest, NotFoundError> => errAsync(newNotFoundError()),
      },
    });

    expect(await failing.run('default')).toEqual(err(newNotFoundError()));
  });

  it('マニフェストのシナリオ名が登録名と食い違えば Internal を返す', async () => {
    const mismatched = defineSeedScenarios({
      empty: { epoch: EPOCH, run: () => defaultManifest },
    });

    expect(await mismatched.run('empty')).toEqual(
      err(
        newInternalError(
          newInvalidArgumentError(
            'シナリオ empty のマニフェストに別のシナリオ名 default が設定されています',
          ),
        ),
      ),
    );
  });

  it('不変条件を満たさないマニフェストは Internal を返す', async () => {
    const broken = defineSeedScenarios({
      default: {
        epoch: EPOCH,
        run: () => withCounts(defaultManifest, 'tenant-a', counts(20, 1)),
      },
    });

    expect(await broken.run('default')).toEqual(
      err(newInternalError(invariantError([['counts', PAGINATION_COVERAGE]]))),
    );
  });

  it('ルートの未知のキーを含むマニフェストは Internal を返す', async () => {
    const unknownKey = defineSeedScenarios({
      empty: { epoch: EPOCH, run: () => ({ ...emptyManifest, extra: true }) },
    });

    expect(await unknownKey.run('empty')).toEqual(
      err(newInternalError(shapeError([['', "Unrecognized key(s) in object: 'extra'"]]))),
    );
  });

  it('宣言した epoch と、その時刻から進まない時計をハンドラに渡す', async () => {
    const contexts: SeedScenarioContext[] = [];
    const clocked = defineSeedScenarios({
      default: {
        epoch: EPOCH,
        run: (context) => {
          contexts.push(context);
          return { ...defaultManifest, epoch: context.epoch };
        },
      },
    });

    expect(await clocked.run('default')).toEqual(ok(defaultManifest));
    expect(contexts.map(({ epoch, now }) => ({ epoch, first: now(), second: now() }))).toEqual([
      {
        epoch: EPOCH,
        first: new Date('2026-01-01T00:00:00.000Z'),
        second: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
  });

  it('時計が返す Date を書き換えても、次に読む時刻は変わらない', async () => {
    const times: number[] = [];
    const clocked = defineSeedScenarios({
      default: {
        epoch: EPOCH,
        run: ({ now }) => {
          now().setFullYear(1999);
          times.push(now().getTime());
          return defaultManifest;
        },
      },
    });

    await clocked.run('default');
    expect(times).toEqual([Date.parse(EPOCH)]);
  });

  it.each([
    '2026-01-01T09:00:00',
    '2026-02-30T00:00:00Z',
    '2026-13-01T09:00:00Z',
    '2026-01-01T09:00:00+99:99',
  ])(
    '型を外して渡した epoch が日時として不正な %s なら、ハンドラを呼ばずに Internal を返す',
    async (epoch) => {
      const calls: string[] = [];
      const scenario = {
        epoch: EPOCH,
        run: () => {
          calls.push(epoch);
          return defaultManifest;
        },
      } as const;
      Reflect.set(scenario, 'epoch', epoch);
      const invalid = defineSeedScenarios({ default: scenario });

      expect((await invalid.run('default')).mapErr(({ kind }) => kind)).toEqual(err('Internal'));
      expect(calls).toEqual([]);
    },
  );

  it('マニフェストの epoch が宣言と食い違えば Internal を返す', async () => {
    const drifted = defineSeedScenarios({
      default: { epoch: '2026-04-01T09:00:00+09:00', run: () => defaultManifest },
    });

    expect(await drifted.run('default')).toEqual(
      err(
        newInternalError(
          newInvalidArgumentError(
            'シナリオ default のマニフェストの epoch 2026-01-01T09:00:00+09:00 が、宣言した epoch 2026-04-01T09:00:00+09:00 と一致しません',
          ),
        ),
      ),
    );
  });

  it('epoch のない宣言・関数だけの宣言・日時の形でない epoch は型で拒否する', () => {
    type Handlers = SeedScenarioHandlers<'default', Manifest, never>;
    type Run = () => Manifest;

    expectTypeOf<{ default: { epoch: typeof EPOCH; run: Run } }>().toExtend<Handlers>();
    expectTypeOf<{ default: { run: Run } }>().not.toExtend<Handlers>();
    expectTypeOf<{ default: Run }>().not.toExtend<Handlers>();
    expectTypeOf<{ default: { epoch: 'yesterday'; run: Run } }>().not.toExtend<Handlers>();
  });

  it('リテラルの epoch は、タイムゾーンがなければ型で拒否し、Z か時差があれば受け取る', () => {
    type Handlers = SeedScenarioHandlers<'default', Manifest, never>;
    type Declared<TEpoch extends string> = { default: { epoch: TEpoch; run: () => Manifest } };

    expectTypeOf<Declared<'2026-01-01T09:00:00'>>().not.toExtend<Handlers>();
    expectTypeOf<Declared<'2026-01-01T09:00:00Z'>>().toExtend<Handlers>();
    expectTypeOf<Declared<'2026-01-01T09:00:00+09:00'>>().toExtend<Handlers>();
    expectTypeOf<Declared<'2026-01-01T09:00:00-05:00'>>().toExtend<Handlers>();
  });
});
