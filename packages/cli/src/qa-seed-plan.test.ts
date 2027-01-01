import { createHash } from 'node:crypto';
import { QA_ROLE_HEADER, QA_TENANT_HEADER, QA_USER_HEADER } from '@keel/runtime/qa-protocol';
import { describe, expect, it } from 'vitest';
import { type FeatureMap, FeatureMapSchema } from './featuremap.type.ts';
import { QaHttpStatusSchema, type QaRunId, QaRunIdSchema } from './qa.type.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import {
  QA_SEED_MAX_BODY_BYTES,
  QA_SEED_REDACTED_MARKER,
  QA_SEED_VOLATILE_MARKER,
  type QaSeedManifest,
  type QaSeedPassResult,
  QaSeedStepSchema,
} from './qa-seed.type.ts';
import {
  newQaSeedPlan,
  newQaSeedSessionHeaders,
  parseQaSeedManifest,
  parseQaSeedPassObservation,
  reconcileQaSeedPasses,
  redactQaSeedSecrets,
} from './qa-seed-plan.ts';

const RUN_ID_1 = QaRunIdSchema.parse('qr_20261231_015802_118c3cd1');
const RUN_ID_2 = QaRunIdSchema.parse('qr_20261231_020311_99aabbcc');

const LOCAL_PATHS = QaLocalPathsSchema.parse({
  projects: ['/workspace/app'],
  homes: ['/home/tester'],
});

const status = (code: number) => QaHttpStatusSchema.parse(code);

const newFeatureMap = (overrides?: {
  readonly roles?: readonly string[];
  readonly scenarios?: readonly string[];
  readonly apis?: readonly {
    readonly method: string;
    readonly path: string;
    readonly roles: readonly string[];
    readonly feature: string;
  }[];
}): FeatureMap =>
  FeatureMapSchema.parse({
    schemaVersion: 1,
    roles: overrides?.roles ?? ['viewer', 'admin'],
    shell: null,
    features: (overrides?.scenarios ?? ['zeta', 'alpha', 'zeta']).map((scenario, index) => ({
      id: `feat.${index}`,
      title: `機能 ${index}`,
      route: `/f${index}`,
      allowedRoles: ['admin'],
      deniedRoles: ['viewer'],
      seedScenario: scenario,
      sourceFile: `apps/web/src/routes/f${index}.tsx`,
      ui: [],
      apis: [],
      calls: [],
    })),
    allApis: overrides?.apis ?? [
      { method: 'POST', path: '/api/invoices', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/invoices/:id/lines', roles: ['admin'], feature: 'invoices' },
      { method: 'DELETE', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/settings', roles: ['admin'], feature: 'settings' },
      { method: 'GET', path: '/api/invoices', roles: ['admin', 'viewer'], feature: 'invoices' },
    ],
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

const newRawManifest = (
  scenario = 'alpha',
  overrides?: { readonly epoch?: string; readonly id?: string; readonly label?: string },
) => ({
  schemaVersion: 1,
  scenario,
  epoch: overrides?.epoch ?? '2026-01-01T00:00:00Z',
  tenants: {
    'tenant-a': {
      tenantId: 'tenant-a-id',
      canary: 'canaryaaaa11',
      users: { admin: 'user-a-admin', viewer: 'user-a-viewer' },
    },
    'tenant-b': {
      tenantId: 'tenant-b-id',
      canary: 'canarybbbb22',
      users: { admin: 'user-b-admin' },
    },
  },
  entities: {
    'tenant-a': {
      invoices: {
        first: {
          id: overrides?.id ?? '11111111-1111-4111-8111-111111111111',
          state: 'active',
          version: 1,
          label: overrides?.label ?? 'Invoice 1',
        },
      },
    },
    'tenant-b': {
      invoices: {},
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 21, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 0 } },
  },
});

const parseManifest = (
  scenario = 'alpha',
  overrides?: { readonly epoch?: string; readonly id?: string; readonly label?: string },
): QaSeedManifest => {
  const firstFeature = newFeatureMap({ scenarios: [scenario] }).features[0];
  if (firstFeature === undefined) {
    throw new Error('missing scenario fixture');
  }
  return parseQaSeedManifest({
    raw: newRawManifest(scenario, overrides),
    expectedScenario: firstFeature.seedScenario,
    localPaths: LOCAL_PATHS,
  })._unsafeUnwrap();
};

const observeUnchanged = (params: Parameters<typeof parseQaSeedPassObservation>[0]) =>
  parseQaSeedPassObservation(params)
    .andThen((observation) => {
      const pass: QaSeedPassResult = { manifests: {}, observations: [observation] };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId: RUN_ID_1 });
    })
    .map(({ observations }) => {
      const [observation] = observations;
      if (observation === undefined) {
        throw new Error('missing observation');
      }
      return observation;
    });

const SETTINGS_STEP = QaSeedStepSchema.parse({
  scenario: 'alpha',
  tenant: 'tenant-a',
  role: 'admin',
  method: 'GET',
  path: '/api/settings',
});

const observeBody = (bodyText: string) =>
  observeUnchanged({
    step: SETTINGS_STEP,
    status: status(200),
    contentType: 'application/json',
    bodyText,
    localPaths: LOCAL_PATHS,
  });

const reconcileBodies = (first: unknown, second: unknown) => {
  const newPass = (body: unknown): QaSeedPassResult => ({
    manifests: {},
    observations: [
      parseQaSeedPassObservation({
        step: SETTINGS_STEP,
        status: status(200),
        bodyText: JSON.stringify(body),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap(),
    ],
  });
  return reconcileQaSeedPasses({
    first: newPass(first),
    second: newPass(second),
    runId: RUN_ID_1,
    secondRunId: RUN_ID_2,
  })._unsafeUnwrap();
};

const FAKE_BASIC = `Basic ${Buffer.from('user:hunter2').toString('base64')}`;
const FAKE_PEM_LABEL = 'PRIVATE KEY';
const FAKE_PEM = `-----BEGIN ${FAKE_PEM_LABEL}-----\nhunter2\n-----END ${FAKE_PEM_LABEL}-----`;
const FAKE_KNOWN_KEYS = [
  `AKIA${'X'.repeat(16)}`,
  `ghp_${'x'.repeat(36)}`,
  `github_pat_${'x'.repeat(30)}`,
  `xoxb-${'x'.repeat(12)}`,
  `sk_live_${'x'.repeat(24)}`,
  `sk-${'x1'.repeat(16)}`,
  `sk-proj-${'x1-y_'.repeat(8)}`,
  `sk-1${'-xY'.repeat(12)}`,
  `sk-key-1-${'x'.repeat(24)}-abc`,
  `sk-1-${'x'.repeat(20)}-abcdefghi`,
  'sk-123e4567-e89b-42d3-a456-426614174000',
  'sk-ab-123e4567-e89b-42d3-a456-426614174000',
  'sk-toggle-1-button-2-group-3-columns-4-wide',
  'sk-abcde-fgh1j-klmno-pqrst-uvwxy-zabcd',
  'sk-abcde-1fghj-klmno-pqrst-uvwxy-zabcd',
  'sk-abcde-fghj1-klmno-pqrst-uvwxy-zabcd',
  'sk-abc_def-ghijk-lmnop-qrstu-vwxyz-1',
  `AIza${'x'.repeat(35)}`,
  `glpat-${'x'.repeat(20)}`,
  `npm_${'x'.repeat(36)}`,
] as const;

const FAKE_JWT = `eyJ${'x'.repeat(8)}.eyJ${'x'.repeat(8)}.${'x'.repeat(8)}-_x`;

describe('newQaSeedPlan', () => {
  it('GET かつパス変数の無い API だけを選び、シナリオ・テナント・ロール・パスの昇順で並べる', () => {
    const plan = newQaSeedPlan(newFeatureMap());

    expect(plan.featureMap.scenarios).toEqual(['alpha', 'zeta']);
    expect(plan.featureMap.roles).toEqual(['admin', 'viewer']);
    expect(plan.featureMap.targets).toEqual([
      { method: 'GET', path: '/api/invoices' },
      { method: 'GET', path: '/api/settings' },
    ]);
    expect(plan.steps).toHaveLength(2 * 2 * 2 * 2);
    expect(
      plan.steps.map((step) => `${step.scenario}|${step.tenant}|${step.role}|${step.path}`),
    ).toEqual([
      'alpha|tenant-a|admin|/api/invoices',
      'alpha|tenant-a|admin|/api/settings',
      'alpha|tenant-a|viewer|/api/invoices',
      'alpha|tenant-a|viewer|/api/settings',
      'alpha|tenant-b|admin|/api/invoices',
      'alpha|tenant-b|admin|/api/settings',
      'alpha|tenant-b|viewer|/api/invoices',
      'alpha|tenant-b|viewer|/api/settings',
      'zeta|tenant-a|admin|/api/invoices',
      'zeta|tenant-a|admin|/api/settings',
      'zeta|tenant-a|viewer|/api/invoices',
      'zeta|tenant-a|viewer|/api/settings',
      'zeta|tenant-b|admin|/api/invoices',
      'zeta|tenant-b|admin|/api/settings',
      'zeta|tenant-b|viewer|/api/invoices',
      'zeta|tenant-b|viewer|/api/settings',
    ]);
  });
});

describe('newQaSeedSessionHeaders', () => {
  it('manifest の tenants から tenantId と userId を引き、未定義ロールは規定形式で補完する', () => {
    const manifest = parseManifest();
    const roles = newFeatureMap().roles;
    const viewerRole = roles.find((role) => role === 'viewer');
    const adminRole = roles.find((role) => role === 'admin');
    if (viewerRole === undefined || adminRole === undefined) {
      throw new Error('missing role fixtures');
    }

    expect(newQaSeedSessionHeaders({ manifest, tenant: 'tenant-a', role: adminRole })).toEqual({
      [QA_TENANT_HEADER]: 'tenant-a-id',
      [QA_ROLE_HEADER]: 'admin',
      [QA_USER_HEADER]: 'user-a-admin',
    });

    expect(newQaSeedSessionHeaders({ manifest, tenant: 'tenant-b', role: viewerRole })).toEqual({
      [QA_TENANT_HEADER]: 'tenant-b-id',
      [QA_ROLE_HEADER]: 'viewer',
      [QA_USER_HEADER]: 'user-viewer-tenant-b-id',
    });
  });
});

const LONG_INPUT_LENGTH = 1_000_000;

const GENERATED_CASE_COUNT = 20_000;

const newCredentialCase = (index: number): { readonly input: string; readonly secret: string } => {
  const digest = createHash('sha256').update(`credential-case-${index}`).digest();
  const pick = <T>(position: number, choices: readonly [T, ...T[]]): T =>
    choices[(digest[position] ?? 0) % choices.length] ?? choices[0];
  const letters = Array.from(digest.subarray(16), (byte) =>
    String.fromCharCode(97 + (byte % 26)),
  ).join('');
  const secret = pick(0, [
    `hunter2x${index}x`,
    `hunterTwo${'x'.repeat(index % 9)}Z`,
    `AKIA${letters.toUpperCase()}`,
    `xoxb-${letters.slice(0, 12)}`,
    `glpat-${letters}abcd`,
    Buffer.from(`${letters.charAt(0)}:${letters.charAt(1)}`).toString('base64'),
    Buffer.from(`${letters.slice(0, 2)}:${letters.slice(2, 5)}`).toString('base64'),
  ]);
  const value = pick(15, [secret, `qz${letters.slice(0, 5)}`]);
  const gap = pick(1, [' ', '\t', '\n', '\r\n', '\r', '\n\n', ' \n', '\n ', '\r\n\t', '\n\n  ']);
  const lineBreak = pick(2, ['\n', '\r\n', '\r', '\n  ', '\r\n\t', '\n\n']);
  const scheme = pick(3, ['Basic', 'bearer', 'Digest', 'TOKEN', 'ApiKey', 'api-key']);
  const heading = pick(4, [
    'Authorization: ',
    'authorization:',
    'AUTHORIZATION=',
    '"authorization": "',
  ]);
  const before = pick(5, [
    '',
    'missing ',
    'curl -H ',
    'missing authorization: token\nGET /x 401\n',
  ]);
  const after = pick(6, ['', ' next words', '\nend', ', z', '; z', '\r\nHost: h']);
  const name = pick(7, ['api_key', 'TOKEN', 'password', 'accessToken', 'client_secret', 'cookie']);
  const quote = pick(8, ['"', "'"]);
  const assigned = pick(9, [`=${value}`, ` = ${value}`, `=${quote}${value} x${quote}`]);
  const inside = pick(10, ['', 'line one\n', 'a Authorization: ', 'line one\nauthorization: ']);
  const parameters = pick(11, ['username=u, realm=r,', 'x=1', 'a = b,', 'user=alice path=/x']);
  const key = `sk-ab-${digest.toString('hex').slice(0, 36)}1`;
  return pick<{ readonly input: string; readonly secret: string }>(12, [
    { input: `${before}${heading}${scheme}${gap}${secret}${after}`, secret },
    { input: `${before}${heading}Digest${gap}x=1, response=${value}${after}`, secret: value },
    {
      input: `${before}export ${name}=${quote}${inside}${scheme} ${parameters}${lineBreak}response=${value}${quote}${after}`,
      secret: value,
    },
    {
      input: `supported: ${pick(13, ['Basic', 'bearer'])} ${pick(14, ['Bearer', 'basic'])}${gap}${name}${assigned}${after}`,
      secret: value,
    },
    {
      input: `authorization: ${scheme}\nGET /x${lineBreak}${name}${assigned}${after}`,
      secret: value,
    },
    { input: `${heading}Token ${secret}; ${heading}${scheme}${gap}${secret}${after}`, secret },
    { input: `sk-toggle-button-group-2-columns-wide ${key}${after}`, secret: key },
  ]);
};

describe('redactQaSeedSecrets', () => {
  it.each<readonly [input: string, expected: string]>([
    ['host=h user=u password=hunter2', 'host=h user=u password=<redacted>'],
    ["host=h password='hun ter2' user=u", 'host=h password=<redacted> user=u'],
    ['host=h password = hunter2 user=u', 'host=h password = <redacted> user=u'],
    ['password=hun,ter2;x user=u', 'password=<redacted> user=u'],
    ['Server=h;Password=hunter2;Database=d', 'Server=h;Password=<redacted>;Database=d'],
    ['PGPASSWORD=hunter2 psql', 'PGPASSWORD=<redacted> psql'],
    [
      'pwd=hunter2, pass=hunter2, passcode=123456',
      'pwd=<redacted>, pass=<redacted>, passcode=<redacted>',
    ],
    [
      'postgresql://h/db?user=u&password=hunter2&ssl=on',
      'postgresql://h/db?user=u&password=<redacted>&ssl=on',
    ],
    ['https://h.example/a?token=hunter2', 'https://h.example/a?token=<redacted>'],
    [
      'link=https://h.example/a?access_token=hunter2#top',
      'link=https://h.example/a?access_token=<redacted>',
    ],
    [
      'https://h.example/a?X-Amz-Signature=hunter2&page=2',
      'https://h.example/a?X-Amz-Signature=<redacted>&page=2',
    ],
    ['postgresql://user:p@ss@host/db', 'postgresql://user:<redacted>@host/db'],
    ['postgresql://user:12345@host/db', 'postgresql://user:<redacted>@host/db'],
    ['postgresql://user@corp:hunter2@host/db', 'postgresql://user@corp:<redacted>@host/db'],
    ['redis://:hunter2@host:6379', 'redis://:<redacted>@host:6379'],
    [`auth ${FAKE_BASIC} end`, 'auth <redacted> end'],
    ['bearer hunter2', '<redacted>'],
    ['Bearer opensesame', '<redacted>'],
    ['Bearer my-bearer-token-999', '<redacted>'],
    ['Authorization: Bearer opensesame', 'Authorization: <redacted>'],
    ['token=Bearer opensesame', 'token=<redacted>'],
    ['authorization=Token hunter2hunter2', 'authorization=<redacted>'],
    ['Authorization: Token hunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: ApiKey hunter2hunter2, x', 'Authorization: <redacted>, x'],
    ['Authorization: Api-Key opensesame', 'Authorization: <redacted>'],
    ['Authorization: Digest hunter2hunter2', 'Authorization: <redacted>'],
    [
      'Authorization: Digest username="u", response="hunter2"\nnext',
      'Authorization: <redacted>\nnext',
    ],
    ['Authorization: Token\n hunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token\r\n\thunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token\u00a0hunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\n username="u", response="hunter2"', 'Authorization: <redacted>'],
    ['Authorization: Digest\n user=alice response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nusername="u", response="hunter2"', 'Authorization: <redacted>'],
    ['Authorization: Digest\nusername=u, response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token\nhunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token\nopensesame\nHost: h', 'Authorization: <redacted>\nHost: h'],
    ['Authorization: Token\r\nopensesame', 'Authorization: <redacted>'],
    ['Authorization: Token\rhunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token\n\nhunter2hunter2', 'Authorization: <redacted>'],
    ['Authorization: Token \nhunter2 next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nopenSesame next words', 'Authorization: <redacted> next words'],
    [`Authorization: Token\n${'x'.repeat(24)} next words`, 'Authorization: <redacted> next words'],
    ["Authorization: Digest\nresponse='hunter2'", 'Authorization: <redacted>'],
    ['Authorization: Digest\nusername=u;response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nresponse=x;opaque=hunter2\nnext', 'Authorization: <redacted>\nnext'],
    ['Authorization: Digest\nuser=alice99 response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nuser=alice response=hunter2', 'Authorization: <redacted>'],
    [
      `Authorization: Digest\nusername=alice realm=test nonce=${'0123456789abcdef'.repeat(2)}`,
      'Authorization: <redacted>',
    ],
    ['Authorization: Digest\r\nqop=auth cnonce=abc\r\nnext', 'Authorization: <redacted>\r\nnext'],
    ['Authorization: Digest\nuser=alice response = hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nuser=alice response \t= hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nuser=alice NONCE=abc', 'Authorization: <redacted>'],
    ['Authorization: Digest\nuser=hunter"2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nuser=alice1234 path=/api/x', 'Authorization: <redacted>'],
    ["Authorization: Digest\nrealm='r' uri=/x", 'Authorization: <redacted>'],
    ['Authorization: Digest\nrealm=r; uri=/x', 'Authorization: <redacted>'],
    [
      'Authorization: Digest a="b" authorization: token\nGET /api/x 401',
      'Authorization: <redacted>\nGET /api/x 401',
    ],
    [
      'Authorization: Digest a="b", then retry with Bearer\n Basic dXNlcjpodW50ZXIy',
      'Authorization: <redacted>\n <redacted>',
    ],
    ['Authorization: Token Bearer\nGET /api/x 401', 'Authorization: <redacted>\nGET /api/x 401'],
    [
      'Authorization: Digest a="b" bearer opaque="hunter2"\nnext',
      'Authorization: <redacted>\nnext',
    ],
    ['Authorization: Digest\nrealm=test opaque=abc', 'Authorization: <redacted>'],
    ["Authorization: Digest\nqop='auth' response='hunter2'", 'Authorization: <redacted>'],
    ['Authorization: Digest\nqop=auth; response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\n\n qop=auth response=hunter2', 'Authorization: <redacted>'],
    ['Authorization: Digest\nresponse=x"hunter2"', 'Authorization: <redacted>'],
    ['Authorization: Digest opensesame next words', 'Authorization: <redacted> next words'],
    ['Authorization: Digest\nhunter2hunter2 next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nopenSesa next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nhunte2 next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nopen_sesame next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\r\n opensesame next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\r opensesame next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\n\n opensesame next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nopensesame \nHost: h', 'Authorization: <redacted> \nHost: h'],
    ['Authorization: Token\nopensesame\rHost: h', 'Authorization: <redacted>\rHost: h'],
    ['missing authorization: digest\nuser=alice path=/x', 'missing authorization: <redacted>'],
    ['Authorization: Token\nuser=alice next', 'Authorization: <redacted> next'],
    ['Authorization: Token\nuser = alice', 'Authorization: <redacted> = alice'],
    ['Authorization: Token\nopensesame, next', 'Authorization: <redacted>, next'],
    ['Authorization: Token\nalice:opensesame next', 'Authorization: <redacted> next'],
    [
      'authorization: token\nx-bearer api_key=hunter2hunter2',
      'authorization: token\nx-bearer api_key=<redacted>',
    ],
    ...FAKE_KNOWN_KEYS.map((key): readonly [string, string] => [
      `Authorization: Token\n${key} was rejected`,
      'Authorization: <redacted> was rejected',
    ]),
    ['Authorization: Basic\nYTpi next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nYTpi: next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\n(YTpi) next words', 'Authorization: <redacted> next words'],
    ['Authorization: Token\nopen"sesame next words', 'Authorization: <redacted>"sesame next words'],
    ['Authorization: Token\nopensesame; next words', 'Authorization: <redacted>; next words'],
    ["Authorization: Token\nopen'sesame next words", "Authorization: <redacted>'sesame next words"],
    ['Authorization: Basic\nYT.pi next words', 'Authorization: <redacted> next words'],
    ['Authorization: Basic\nOsK_ next words', 'Authorization: <redacted> next words'],
    ['Authorization: Basic\nYT~pi next words', 'Authorization: <redacted> next words'],
    ['Authorization: Basic\nYc+AOg next words', 'Authorization: <redacted> next words'],
    ['Authorization: Basic\nYT/DqTo next words', 'Authorization: <redacted> next words'],
    ['secret=abc,sk-toggle-button-group-2-columns-wide=hunter2', 'secret=<redacted>'],
    ['use sk-toggle-button-2-xoxb-abcdefghijkl-wide', 'use <redacted>'],
    ['Authorization: Token\nBearer is required', 'Authorization: <redacted> is required'],
    ['Authorization: Token\nauthorization: none yet', 'Authorization: <redacted> none yet'],
    [
      'export AUTHORIZATION="Digest username=u, realm=r,\n  nonce=abc, response=hunter2hunter2"',
      'export AUTHORIZATION=<redacted>',
    ],
    [
      'client_secret="line one\nAuthorization: Digest username=u\nopensesame" tail',
      'client_secret=<redacted> tail',
    ],
    ['password="a Authorization: Digest x=1\nmore" tail', 'password=<redacted> tail'],
    ['password="authorization: token\nGET hunter2" tail', 'password=<redacted> tail'],
    [
      'supported: Basic Bearer\napi_key=hunter2hunter2 next',
      'supported: Basic Bearer\napi_key=<redacted> next',
    ],
    [
      'supported: Basic Bearer\nclient_secret="opensesame"',
      'supported: Basic Bearer\nclient_secret=<redacted>',
    ],
    [
      'supported: Basic Bearer\nsession_token = hunter2hunter2',
      'supported: Basic Bearer\nsession_token = <redacted>',
    ],
    ['bearer bearer accessToken=hunter2hunter2', 'bearer bearer accessToken=<redacted>'],
    [
      'Authorization: Digest a="b" password=x response="hunter2" token=Bearer\nnext words',
      'Authorization: <redacted>\nnext words',
    ],
    [
      '\uFDD061\uFDD0 authorization: token\nGET /api/x',
      '\uFDD061\uFDD0 authorization: <redacted> /api/x',
    ],
    ['x-api-token=ApiKey hunter2', 'x-api-token=<redacted>'],
    [`a ${FAKE_JWT} b`, 'a <redacted> b'],
    [`t=${FAKE_JWT},`, 't=<redacted>,'],
    [`session-${FAKE_JWT}`, 'session-<redacted>'],
    ['{"user":"u","password":"hun\\"ter2"}', '{"user":"u","password":"<redacted>"}'],
    [`key ${FAKE_PEM} end`, 'key <redacted> end'],
    [`key ${FAKE_PEM.slice(0, 35)}`, 'key <redacted>'],
    ...FAKE_KNOWN_KEYS.map((key): readonly [string, string] => [`use ${key}.`, 'use <redacted>.']),
  ])('F9: %j の認証情報を伏せる', (input, expected) => {
    const redacted = redactQaSeedSecrets(input);
    expect(redacted).toBe(expected);
    expect(redactQaSeedSecrets(redacted)).toBe(expected);
  });

  it.each([
    'bearer instruments are listed',
    'Bearer instruments are listed',
    'Basic information',
    'Basic 2026 plan',
    'Basic plan-2026-standard-edition',
    'a == b',
    'page=2&limit=20&sort=name',
    'password=null',
    'cookieConsent=true',
    'compass=north bypass=on',
    'http://localhost:3000?email=a@example.com',
    'http://localhost:3000/users?email=a@example.com',
    'https://h.example/@scope/name',
    'mail a@example.com: ok',
    'AKIA は 4 文字の接頭辞',
    'authorization: required for admin',
    'sk-1',
    'missing authorization: token\nGET /api/x 401',
    'missing authorization: token\r\nGET /api/x 401',
    'image digest size=10 next words',
    'my_authorization: digest a=b next words',
    'missing authorization: token\nHost: h',
    'missing authorization: token\rGET /api/x 401',
    'missing authorization: token\ntokens are missing',
    'missing authorization: token\n認証 が必要 \ud83d',
    'missing authorization: token\n\ud83dx is a lone surrogate',
    'missing authorization: token\nGET /api/x 401\nmissing authorization: basic\nPOST /api/y 401',
    'missing authorization: token\n\nGET /api/x 401',
    'missing authorization: api-key \nRetry the request later',
    `Authorization: Token\n${'x'.repeat(23)} next words`,
    'Authorization: Token\nopenSes next words',
    'Authorization: Token\nhunt2 next words',
    'sk-loading-spinner-container-wrapper-large',
    'sk-toggle-button-group-2-columns-wide',
    `sk-1-${'x'.repeat(19)}-abcdefghijk`,
    'sk-toggle-1-button-2-group-3-columns-wide',
    'task-1234567890-1234567890-1234567890',
    'npm_config_registry npm_package_version npm_lifecycle_event',
    'glpat-short',
    'AIza は 4 文字の接頭辞',
  ])('F8: %j は認証情報ではないので変えない', (input) => {
    expect(redactQaSeedSecrets(input)).toBe(input);
  });

  it('F13・F14: 伏せる場所に置いた値は、周りの語・引用符・改行をどう組み合わせても出力に残らない', () => {
    const leaked = Array.from({ length: GENERATED_CASE_COUNT }, (_, index) =>
      newCredentialCase(index),
    ).filter(({ input, secret }) => redactQaSeedSecrets(input).includes(secret));

    expect(leaked).toEqual([]);
  });

  it.each([
    'x',
    '=',
    ';',
    '"',
    '://',
    '://a:',
    '://a:b@',
    '://a:b:',
    '-----BEGIN ',
    `-----BEGIN ${FAKE_PEM_LABEL} `,
    `-----BEGIN ${FAKE_PEM_LABEL}-----`,
    `-----END ${FAKE_PEM_LABEL} `,
    '"a":"',
    '"a" ',
    '"a":"\\"',
    'authorization: ',
    'authorization: token ',
    'authorization: digest a=',
    'bearer ',
    'bearer a-',
    'basic a ',
    'basic a/',
    'eyJ',
    'eyJ-',
    'eyJaaaa-',
    'eyJab.',
    'eyJab.eyJ-',
    'AKIA-',
    'ghp_a',
    'github_pat_',
    'xoxb-',
    'sk_live_',
    'sk-',
    'sk-a-',
    'sk-1-',
    `sk-1${'-a1b2'.repeat(8)} `,
    'authorization: token\n',
    'authorization: token \n ',
    'authorization: token\nab ',
    'authorization: digest\na=b ',
    'authorization: digest\na=b respons',
    'authorization: digest\na=b response ',
    'authorization: digest\r',
    'authorization: digest a ',
    'authorization: digest a=b authorization: token ',
    'authorization: digest a=b bearer\n',
    'authorization: digest\na = ',
    'authorization: digest\na=b;',
    'authorization: token\r\n\r\n ',
    'AIza-',
    'glpat-',
    'glpat-a.',
    'npm_a',
    'a=',
    'a-',
    'a.',
    'aB',
    'a = ',
    'token=',
    'token=;',
    'token=;a',
    "token='",
    'token="\\',
    'token=bearer ',
    'password-',
  ])(
    'F13: %j の繰り返しが 100 万文字続いても、長さに見合う時間で終わる',
    (part) => {
      const repeated = part.repeat(Math.ceil(LONG_INPUT_LENGTH / part.length));
      const inputs = [repeated, `-----BEGIN ${FAKE_PEM_LABEL}-----${repeated}`, `${repeated}=x`];
      inputs.forEach((input) => {
        expect(redactQaSeedSecrets(input).length).toBeGreaterThan(0);
      });
    },
    10_000,
  );
});

describe('同じ応答を 2 回観測したときの要約', () => {
  const step = QaSeedStepSchema.parse({
    scenario: 'alpha',
    tenant: 'tenant-a',
    role: 'admin',
    method: 'GET',
    path: '/api/invoices',
  });

  it('一覧の形（items 配列）は件数・ページ情報・先頭要素のキー一覧だけに要約し中身を入れない', () => {
    const bodyText = JSON.stringify({
      items: [
        { zField: 1, aField: 'secret-row', id: 'inv-1' },
        { zField: 2, aField: 'second-row', id: 'inv-2' },
      ],
      pagination: { total: 21, page: 1, limit: 20, totalPages: 2 },
    });

    const obs = observeUnchanged({
      step,
      status: status(200),
      bodyText,
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'list',
      itemCount: 2,
      pagination: { limit: 20, page: 1, total: 21, totalPages: 2 },
      firstItemKeys: ['aField', 'id', 'zField'],
    });
    expect(JSON.stringify(obs)).not.toContain('secret-row');
  });

  it('通常オブジェクトは 4 KB 以下なら本文をそのまま記録し、ローカルパスを伏せる', () => {
    const obs = observeUnchanged({
      step,
      status: status(200),
      bodyText: JSON.stringify({
        pageSize: 10,
        exportDir: '/workspace/app/tmp',
        home: '/home/tester/doc',
      }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { exportDir: './tmp', home: '~/doc', pageSize: 10 },
    });
  });

  it('4 KB を超えるオブジェクトは最上位キー一覧と truncated: true だけにする', () => {
    const huge = 'x'.repeat(QA_SEED_MAX_BODY_BYTES + 100);
    const obs = observeUnchanged({
      step,
      status: status(200),
      bodyText: JSON.stringify({ zeta: huge, alpha: 1 }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: ['alpha', 'zeta'],
    });
  });

  it.each([
    {
      code: 401,
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'no auth' } }),
      expected: 'UNAUTHENTICATED',
    },
    {
      code: 403,
      body: JSON.stringify({ error: { code: 'PERMISSION_DENIED', message: 'denied' } }),
      expected: 'PERMISSION_DENIED',
    },
    {
      code: 404,
      body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'missing' } }),
      expected: 'NOT_FOUND',
    },
    { code: 404, body: 'not found', expected: null },
  ])('4xx ($code) はステータスとエラー code ($expected) を記録する', ({ code, body, expected }) => {
    const obs = observeUnchanged({
      step,
      status: status(code),
      bodyText: body,
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.status).toBe(code);
    expect(obs.body).toEqual({ kind: 'error', code: expected });
  });

  it('5xx と JSON として読めない 2xx は QaFailure にする', () => {
    const serverFailure = observeUnchanged({
      step,
      status: status(500),
      bodyText: '{"error":{"code":"INTERNAL"}}',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(serverFailure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_http_error',
      phase: 'OBSERVE',
    });

    const invalidJsonFailure = observeUnchanged({
      step,
      status: status(200),
      bodyText: '<html>not json</html>',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(invalidJsonFailure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_response_invalid',
      phase: 'OBSERVE',
    });
  });

  it('F1: 空文字のキーを含む一覧と 4 KB 超の応答でも例外を投げず ok で要約する', () => {
    const listObs = observeUnchanged({
      step,
      status: status(200),
      bodyText: JSON.stringify({ items: [{ '': 1 }] }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(listObs.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: null,
      firstItemKeys: [''],
    });

    const hugeObs = observeUnchanged({
      step,
      status: status(200),
      bodyText: JSON.stringify({ '': 'x'.repeat(QA_SEED_MAX_BODY_BYTES + 100) }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(hugeObs.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: [''],
    });
  });

  it('F3: 本文が空の 204 や JSON でない 2xx は失敗せず empty / non_json として記録し中身を残さない', () => {
    const emptyObs = observeUnchanged({
      step,
      status: status(204),
      bodyText: '',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(emptyObs.body).toEqual({ kind: 'empty' });

    const csvObs = observeUnchanged({
      step,
      status: status(200),
      contentType: 'text/csv; charset=utf-8',
      bodyText: 'id,name\n1,secret-csv-value\n',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(csvObs.body).toEqual({ kind: 'non_json', contentType: 'text/csv' });
    expect(JSON.stringify(csvObs)).not.toContain('secret-csv-value');

    const invalidJsonWithHeader = observeUnchanged({
      step,
      status: status(200),
      contentType: 'application/json; charset=utf-8',
      bodyText: 'not-valid-json',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(invalidJsonWithHeader).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_response_invalid',
      phase: 'OBSERVE',
    });
  });

  it('F4: 秘密らしいキー名・接続文字列のパスワード・Bearer・JWT を <redacted> に置き換える', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const obs = observeUnchanged({
      step,
      status: status(200),
      bodyText: JSON.stringify({
        db: 'postgresql://user:supersecretpass@127.0.0.1:5439/keel_qa',
        password: 'raw-password',
        client_secret: 'raw-secret',
        accessToken: 'raw-token',
        'API-KEY': 'raw-api-key',
        Authorization: 'Basic dXNlcjpwYXNz',
        setCookie: 'sid=abc',
        authHeader: 'Bearer my-bearer-token-999',
        nested: { jwtValue: jwt, author: 'Alice', primaryKey: 'id' },
      }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        'API-KEY': '<redacted>',
        Authorization: '<redacted>',
        accessToken: '<redacted>',
        authHeader: '<redacted>',
        client_secret: '<redacted>',
        db: 'postgresql://user:<redacted>@127.0.0.1:5439/keel_qa',
        nested: { author: 'Alice', jwtValue: '<redacted>', primaryKey: 'id' },
        password: '<redacted>',
        setCookie: '<redacted>',
      },
    });
    const serialized = JSON.stringify(obs);
    expect(serialized).not.toContain('supersecretpass');
    expect(serialized).not.toContain('raw-password');
    expect(serialized).not.toContain('raw-secret');
    expect(serialized).not.toContain('raw-token');
    expect(serialized).not.toContain('raw-api-key');
    expect(serialized).not.toContain('my-bearer-token-999');
    expect(serialized).not.toContain(jwt);
  });

  it('F6・F10: 安全な整数の範囲を超える数値は丸めず、文字列と区別できる印を付けて残す', () => {
    const obs = observeUnchanged({
      step,
      status: status(200),
      bodyText:
        '{"n":12345678901234567890,"neg":-9007199254740992,"safe":9007199254740991,"pi":3.14}',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        n: '<number:12345678901234567890>',
        neg: '<number:-9007199254740992>',
        pi: 3.14,
        safe: 9007199254740991,
      },
    });
  });

  it('F8: 秘密らしい名前のキーでも、文字列でない値は残し、中の文字列だけを伏せる', () => {
    const kept = {
      authorizationRequired: true,
      cookieConsent: true,
      isPasswordSet: false,
      nextPageToken: null,
      passwordPolicy: { minLength: 12, rotate: true },
      secretQuestionId: 2,
      tokenCount: 3,
      tokenLimits: [1, 2],
    };
    expect(observeBody(JSON.stringify(kept))._unsafeUnwrap().body).toEqual({
      kind: 'json',
      truncated: false,
      value: kept,
    });

    expect(
      observeBody(
        JSON.stringify({
          nextPageToken: 'abc',
          token: { value: 'abc', expiresIn: 60, scopes: ['read'] },
        }),
      )._unsafeUnwrap().body,
    ).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        nextPageToken: QA_SEED_REDACTED_MARKER,
        token: {
          expiresIn: 60,
          scopes: [QA_SEED_REDACTED_MARKER],
          value: QA_SEED_REDACTED_MARKER,
        },
      },
    });
  });

  it.each([
    'pwd',
    'PWD',
    'dbPwd',
    'pass',
    'smtp_pass',
    'DBPASS',
    'passcode',
    'passCode',
    'sessionId',
    'session_id',
    'SESSIONID',
    'jwt',
    'userJWT',
    'dsn',
    'databaseDsn',
  ])('F9: キー %s の文字列を伏せる', (key) => {
    expect(observeBody(JSON.stringify({ [key]: 'hunter2' }))._unsafeUnwrap().body).toEqual({
      kind: 'json',
      truncated: false,
      value: { [key]: QA_SEED_REDACTED_MARKER },
    });
  });

  it('F8: 秘密らしい語をつづりの途中に含むだけのキーは伏せない', () => {
    const kept = {
      author: 'a',
      bypass: 'b',
      bypassCode: 'c',
      compass: 'd',
      fieldsName: 'e',
      passenger: 'f',
      sessionIdleTimeout: '30m',
    };
    expect(observeBody(JSON.stringify(kept))._unsafeUnwrap().body).toEqual({
      kind: 'json',
      truncated: false,
      value: kept,
    });
  });

  it('F9: オブジェクトと一覧のキー名に入った認証情報も伏せ、伏せて同じ名前になったキーは値も伏せる', () => {
    const [firstKey, secondKey] = FAKE_KNOWN_KEYS;
    expect(
      observeBody(
        JSON.stringify({ [firstKey]: 1, [secondKey]: 2, 'password=hunter2': 3, plain: 4 }),
      )._unsafeUnwrap().body,
    ).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        [QA_SEED_REDACTED_MARKER]: QA_SEED_REDACTED_MARKER,
        'password=<redacted>': 3,
        plain: 4,
      },
    });
    expect(
      observeBody(JSON.stringify({ items: [{ [firstKey]: 1, id: 'a' }] }))._unsafeUnwrap().body,
    ).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: null,
      firstItemKeys: [QA_SEED_REDACTED_MARKER, 'id'],
    });
  });

  it('F9: manifest の文字列とキー名に入った認証情報を伏せる', () => {
    const raw = newRawManifest('alpha', { label: 'db password=hunter2' });
    const [knownKey] = FAKE_KNOWN_KEYS;
    const [feature] = newFeatureMap({ scenarios: ['alpha'] }).features;
    if (feature === undefined) {
      throw new Error('missing scenario fixture');
    }
    const manifest = parseQaSeedManifest({
      raw: {
        ...raw,
        entities: {
          ...raw.entities,
          'tenant-a': {
            invoices: {
              ...raw.entities['tenant-a'].invoices,
              [knownKey]: { ...raw.entities['tenant-a'].invoices.first, label: `key ${knownKey}` },
            },
          },
        },
      },
      expectedScenario: feature.seedScenario,
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(manifest.entities['tenant-a'].invoices).toMatchObject({
      first: { label: 'db password=<redacted>' },
      [QA_SEED_REDACTED_MARKER]: { label: 'key <redacted>' },
    });
    expect(JSON.stringify(manifest)).not.toContain('hunter2');
    expect(JSON.stringify(manifest)).not.toContain(knownKey);
  });

  it('F10: 同じ数字の数値と文字列は別の出力になり、2 回で型が入れ替わると <volatile> になる', () => {
    const asNumber = observeBody('{"n":12345678901234567890}')._unsafeUnwrap();
    const asString = observeBody('{"n":"12345678901234567890"}')._unsafeUnwrap();
    expect(asNumber.body).toMatchObject({ value: { n: '<number:12345678901234567890>' } });
    expect(asString.body).toMatchObject({ value: { n: '12345678901234567890' } });

    const newPass = (bodyText: string): QaSeedPassResult => ({
      manifests: {},
      observations: [
        parseQaSeedPassObservation({
          step: SETTINGS_STEP,
          status: status(200),
          bodyText,
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    });
    const reconciled = reconcileQaSeedPasses({
      first: newPass('{"n":12345678901234567890}'),
      second: newPass('{"n":"12345678901234567890"}'),
      runId: RUN_ID_1,
    })._unsafeUnwrap();
    expect(reconciled.volatiles).toEqual(['$.observations[0].body.value.n']);
  });

  it('F11: 壊れた JSON の失敗文面には本文を入れず、バイト数だけを書く', () => {
    const failure = observeBody('tok_hunter2 日本')._unsafeUnwrapErr();
    expect(failure.code).toBe('seed_response_invalid');
    expect(failure.message).toContain('18 バイト');
    expect(failure.message).not.toContain('tok_');
    expect(failure.message).not.toContain('hunter2');
  });
});

describe('reconcileQaSeedPasses', () => {
  it.each([
    {
      label: '両方に片方だけのキーがある',
      newBodies: (a: string, b: string) => [{ byId: { [a]: {} } }, { byId: { [b]: {} } }],
      value: { byId: { [QA_SEED_VOLATILE_MARKER]: QA_SEED_VOLATILE_MARKER } },
    },
    {
      label: '片方だけにキーがある',
      newBodies: (a: string) => [{ byId: {} }, { byId: { [a]: {} } }],
      value: { byId: { [QA_SEED_VOLATILE_MARKER]: QA_SEED_VOLATILE_MARKER } },
    },
    {
      label: '件数が違い、変わらないキーが混ざる',
      newBodies: (a: string, b: string) => [
        { byId: { [a]: 1, [b]: 2, total: 2 } },
        { byId: { [`${a}-x`]: 1, total: 2 } },
      ],
      value: { byId: { [QA_SEED_VOLATILE_MARKER]: QA_SEED_VOLATILE_MARKER, total: 2 } },
    },
  ])(
    'F7: 生成 ID がキーになる応答は、ID だけ違う 2 組で同じ出力になる（$label）',
    ({ newBodies, value }) => {
      const [first1, second1] = newBodies('id-1', 'id-2');
      const [first2, second2] = newBodies('zz-3', 'aa-4');
      const run1 = reconcileBodies(first1, second1);
      const run2 = reconcileBodies(first2, second2);

      expect(JSON.stringify(run2)).toBe(JSON.stringify(run1));
      expect(run1.observations[0]?.body).toEqual({ kind: 'json', truncated: false, value });
      expect(run1.volatiles).toEqual(['$.observations[0].body.value.byId["<volatile>"]']);
    },
  );

  it('F7: 一覧の先頭要素と切り詰めた本文のキー一覧も、生成 ID で変わるなら全体を <volatile> にする', () => {
    const newList = (key: string) => ({ items: [{ name: 1, [key]: 2 }] });
    const list1 = reconcileBodies(newList('id-1'), newList('zz-2'));
    const list2 = reconcileBodies(newList('zz-3'), newList('zz-4'));
    expect(JSON.stringify(list2)).toBe(JSON.stringify(list1));
    expect(list1.observations[0]?.body).toMatchObject({ firstItemKeys: QA_SEED_VOLATILE_MARKER });
    expect(list1.volatiles).toEqual(['$.observations[0].body.firstItemKeys']);

    const pad = 'x'.repeat(QA_SEED_MAX_BODY_BYTES);
    const huge1 = reconcileBodies({ pad, 'id-1': 1 }, { pad, 'id-2': 1 });
    const huge2 = reconcileBodies({ pad, 'zz-3': 1 }, { pad, 'id-4': 1 });
    expect(JSON.stringify(huge2)).toBe(JSON.stringify(huge1));
    expect(huge1.observations[0]?.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: QA_SEED_VOLATILE_MARKER,
    });
  });

  it('F15: 応答に元からある "<volatile>" というキーの値を、違うキーのまとめで上書きしない', () => {
    const newBody = (id: string) => ({
      byId: { [QA_SEED_VOLATILE_MARKER]: 'original', '<volatile:1>': 7, [id]: 1 },
    });
    const run1 = reconcileBodies(newBody('id-1'), newBody('id-2'));
    const run2 = reconcileBodies(newBody('id-3'), newBody('id-4'));

    expect(run1.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        byId: {
          [QA_SEED_VOLATILE_MARKER]: 'original',
          '<volatile:1>': 7,
          '<volatile:2>': QA_SEED_VOLATILE_MARKER,
        },
      },
    });
    expect(run1.volatiles).toEqual(['$.observations[0].body.value.byId["<volatile:2>"]']);
    expect(JSON.stringify(run2)).toBe(JSON.stringify(run1));
  });

  it('F7: 2 回とも同じでも、実行 ID を含むキーは値ごと <volatile> にする', () => {
    const reconcileSame = (runId: QaRunId) => {
      const pass: QaSeedPassResult = {
        manifests: {},
        observations: [
          { byRun: { [`run-${runId}`]: 1, ok: true } },
          { items: [{ [runId]: 1, id: 'a' }] },
          { pad: 'x'.repeat(QA_SEED_MAX_BODY_BYTES), [runId]: 1 },
        ].map((body) =>
          parseQaSeedPassObservation({
            step: SETTINGS_STEP,
            status: status(200),
            bodyText: JSON.stringify(body),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ),
      };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId })._unsafeUnwrap();
    };
    const run1 = reconcileSame(RUN_ID_1);

    expect(JSON.stringify(reconcileSame(RUN_ID_2))).toBe(JSON.stringify(run1));
    expect(JSON.stringify(run1)).not.toContain(RUN_ID_1);
    expect(run1.observations[0]?.body).toMatchObject({
      value: { byRun: { [QA_SEED_VOLATILE_MARKER]: QA_SEED_VOLATILE_MARKER, ok: true } },
    });
  });

  const step = QaSeedStepSchema.parse({
    scenario: 'alpha',
    tenant: 'tenant-a',
    role: 'admin',
    method: 'GET',
    path: '/api/settings',
  });

  it('2 回で値が違う場所を <volatile> に置き換え、JSON パスを volatiles に記録する', () => {
    const manifestA = parseManifest('alpha', { id: '11111111-1111-4111-8111-111111111111' });
    const manifestB = parseManifest('alpha', { id: '22222222-2222-4222-8222-222222222222' });
    const first: QaSeedPassResult = {
      manifests: { [step.scenario]: manifestA },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ pageSize: 10, serverTime: '2026-01-01T00:00:00Z' }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [step.scenario]: manifestB },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ pageSize: 10, serverTime: '2026-01-01T00:00:05Z' }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const reconciled = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    expect(reconciled.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { pageSize: 10, serverTime: QA_SEED_VOLATILE_MARKER },
    });
    expect(reconciled.manifests[step.scenario]?.entities['tenant-a'].invoices?.first?.id).toBe(
      QA_SEED_VOLATILE_MARKER,
    );
    expect(reconciled.volatiles).toEqual([
      '$.manifests.alpha.entities["tenant-a"].invoices.first.id',
      '$.observations[0].body.value.serverTime',
    ]);
  });

  it('ステータスが 1 回目と 2 回目で違えば置き換えずに seed_status_unstable で失敗する', () => {
    const manifest = parseManifest('alpha');
    const first: QaSeedPassResult = {
      manifests: { [step.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ ok: true }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [step.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(403),
          bodyText: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const failure = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_status_unstable',
      phase: 'OBSERVE',
    });
  });

  it('実行 ID と同じ値・含む値は 2 回一致しても <volatile> になり、別実行 ID の 2 回が一致し無関係な値は保つ', () => {
    const healthStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/health',
    });
    const runWithId = (runId: QaRunId) => {
      const manifest = parseManifest('alpha');
      const obs = parseQaSeedPassObservation({
        step: healthStep,
        status: status(200),
        bodyText: JSON.stringify({
          ok: true,
          runId,
          detail: `boot:${runId}`,
          fallback: { runId: 'static-not-run-id' },
          service: 'api',
          tags: ['stable', `tag-${runId}`],
        }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const pass: QaSeedPassResult = {
        manifests: { [healthStep.scenario]: manifest },
        observations: [obs],
      };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId })._unsafeUnwrap();
    };

    const reconciled1 = runWithId(RUN_ID_1);
    const reconciled2 = runWithId(RUN_ID_2);

    expect(reconciled1).toEqual(reconciled2);
    expect(reconciled1.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        detail: QA_SEED_VOLATILE_MARKER,
        fallback: { runId: 'static-not-run-id' },
        ok: true,
        runId: QA_SEED_VOLATILE_MARKER,
        service: 'api',
        tags: ['stable', QA_SEED_VOLATILE_MARKER],
      },
    });
    expect(reconciled1.volatiles).toEqual([
      '$.observations[0].body.value.detail',
      '$.observations[0].body.value.runId',
      '$.observations[0].body.value.tags[1]',
    ]);
  });

  it('一覧の pagination・エラーの code・manifest に実行 ID が含まれる場合も <volatile> と volatiles に記録する', () => {
    const listStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/invoices',
    });
    const deniedStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'viewer',
      method: 'GET',
      path: '/api/settings',
    });
    const runWithId = (runId: QaRunId) => {
      const manifest = parseManifest('alpha', { label: `Invoice ${runId}` });
      const listObs = parseQaSeedPassObservation({
        step: listStep,
        status: status(200),
        bodyText: JSON.stringify({
          items: [{ id: 'inv-1' }],
          pagination: { page: 1, limit: 20, nextCursor: `cursor_${runId}`, total: 1 },
        }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const dynamicErrorObs = parseQaSeedPassObservation({
        step: deniedStep,
        status: status(403),
        bodyText: JSON.stringify({ error: { code: `ERR_${runId}` } }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const staticErrorObs = parseQaSeedPassObservation({
        step: deniedStep,
        status: status(403),
        bodyText: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const pass: QaSeedPassResult = {
        manifests: { [listStep.scenario]: manifest },
        observations: [listObs, dynamicErrorObs, staticErrorObs],
      };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId })._unsafeUnwrap();
    };

    const reconciled1 = runWithId(RUN_ID_1);
    const reconciled2 = runWithId(RUN_ID_2);

    expect(reconciled1).toEqual(reconciled2);
    expect(
      reconciled1.manifests[listStep.scenario]?.entities['tenant-a'].invoices?.first?.label,
    ).toBe(QA_SEED_VOLATILE_MARKER);
    expect(reconciled1.observations[0]?.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: { limit: 20, nextCursor: QA_SEED_VOLATILE_MARKER, page: 1, total: 1 },
      firstItemKeys: ['id'],
    });
    expect(reconciled1.observations[1]?.body).toEqual({
      kind: 'error',
      code: QA_SEED_VOLATILE_MARKER,
    });
    expect(reconciled1.observations[2]?.body).toEqual({
      kind: 'error',
      code: 'PERMISSION_DENIED',
    });
    expect(reconciled1.volatiles).toEqual([
      '$.manifests.alpha.entities["tenant-a"].invoices.first.label',
      '$.observations[0].body.pagination.nextCursor',
      '$.observations[1].body.code',
    ]);
  });

  it('F2: 4 KB 境界を揮発値の桁数で跨いでも、実行をまたいで同じ kind と出力になる', () => {
    const padLength = QA_SEED_MAX_BODY_BYTES - '{"pad":"","uptimeMs":9998}'.length;
    const pad = 'x'.repeat(padLength);
    const reconcilePair = (firstValue: number | string, secondValue: number | string) => {
      const manifest = parseManifest('alpha');
      const first: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad, uptimeMs: firstValue }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      const second: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad, uptimeMs: secondValue }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      return reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    };

    const runFourDigits = reconcilePair(9998, 9999);
    const runFiveDigits = reconcilePair(10001, 10002);

    expect(runFourDigits).toEqual(runFiveDigits);
    expect(runFourDigits.observations[0]?.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: ['pad', 'uptimeMs'],
    });

    const shorterPad = 'x'.repeat(
      QA_SEED_MAX_BODY_BYTES - '{"pad":"","uptimeMs":"<volatile>"}'.length,
    );
    const reconcileShrinking = (v1: string, v2: string) => {
      const manifest = parseManifest('alpha');
      const first: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad: shorterPad, uptimeMs: v1 }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      const second: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad: shorterPad, uptimeMs: v2 }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      return reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    };

    const longVolatile = reconcileShrinking('a'.repeat(40), 'b'.repeat(40));
    const shortVolatile = reconcileShrinking('a', 'b');
    expect(longVolatile).toEqual(shortVolatile);
    expect(longVolatile.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { pad: shorterPad, uptimeMs: QA_SEED_VOLATILE_MARKER },
    });
  });

  it('F5: 1 回目に pagination が無く 2 回目にある一覧は <volatile> として統合する', () => {
    const listStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/invoices',
    });
    const manifest = parseManifest('alpha');
    const first: QaSeedPassResult = {
      manifests: { [listStep.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step: listStep,
          status: status(200),
          bodyText: JSON.stringify({ items: [{ id: 'inv-1' }] }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [listStep.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step: listStep,
          status: status(200),
          bodyText: JSON.stringify({
            items: [{ id: 'inv-1' }],
            pagination: { page: 1, limit: 20, total: 1 },
          }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const reconciled = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    expect(reconciled.observations[0]?.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: QA_SEED_VOLATILE_MARKER,
      firstItemKeys: ['id'],
    });
    expect(reconciled.volatiles).toEqual(['$.observations[0].body.pagination']);
  });
});
