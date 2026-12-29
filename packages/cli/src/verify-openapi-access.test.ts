import { describe, expect, it } from 'vitest';
import { FeatureApiEndpointSchema } from './featuremap.type.ts';
import { OpenApiDocumentSchema } from './verify.type.ts';
import { describeOpenApiAccessDrift } from './verify-openapi-access.ts';

type ApiInput = {
  readonly method: string;
  readonly path: string;
  readonly roles: readonly string[];
};

const describeDrift = (input: {
  readonly paths: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly apis: readonly ApiInput[];
}): readonly string[] =>
  describeOpenApiAccessDrift(
    OpenApiDocumentSchema.parse({ paths: input.paths }),
    input.apis.map((api) => FeatureApiEndpointSchema.parse({ ...api, feature: 'clients' })),
  );

const describeListDrift = (input: {
  readonly access: unknown;
  readonly roles: readonly string[];
}): readonly string[] =>
  describeDrift({
    paths: { '/api/clients': { get: { 'x-keel-access': input.access } } },
    apis: [{ method: 'GET', path: '/api/clients', roles: input.roles }],
  });

describe('describeOpenApiAccessDrift', () => {
  it.each([
    ['x-keel-access のない操作', { '/api/clients': { get: { summary: '一覧' } } }],
    [
      '別のメソッドにだけ x-keel-access がある操作',
      { '/api/clients': { post: { 'x-keel-access': 'public' } } },
    ],
    ['OpenAPI にないパス', { '/api/other': { get: { 'x-keel-access': 'public' } } }],
  ])('%sは、ロールを比べず何も報告しない', (_label, paths) => {
    const drift = describeDrift({
      paths,
      apis: [{ method: 'GET', path: '/api/clients', roles: ['admin'] }],
    });

    expect(drift).toEqual([]);
  });

  it("'public' は、ロールなしのルートと一致する", () => {
    expect(describeListDrift({ access: 'public', roles: [] })).toEqual([]);
  });

  it("'public' のルートに featuremap.json のロールがあれば、公開との不一致を報告する", () => {
    expect(describeListDrift({ access: 'public', roles: ['admin'] })).toEqual([
      '- ロールの不一致: GET /api/clients (OpenAPI: 公開 / featuremap.json: admin)',
    ]);
  });

  it('ロールの並びと重複の違いは、不一致とみなさない', () => {
    expect(
      describeListDrift({
        access: ['viewer', 'admin', 'viewer'],
        roles: ['admin', 'viewer', 'admin'],
      }),
    ).toEqual([]);
  });

  it('ロールが違えば、両側のロールを並べ替え、重複を除いて報告する', () => {
    expect(
      describeListDrift({
        access: ['viewer', 'editor', 'viewer'],
        roles: ['viewer', 'admin', 'admin'],
      }),
    ).toEqual([
      '- ロールの不一致: GET /api/clients (OpenAPI: editor, viewer / featuremap.json: admin, viewer)',
    ]);
  });

  it('featuremap.json の側にロールがなければ、ロールなしと報告する', () => {
    expect(describeListDrift({ access: ['admin'], roles: [] })).toEqual([
      '- ロールの不一致: GET /api/clients (OpenAPI: admin / featuremap.json: ロールなし)',
    ]);
  });

  it('カンマを含む 1 つのロールと、2 つのロールを一致とみなさない', () => {
    expect(describeListDrift({ access: ['admin, viewer'], roles: ['admin', 'viewer'] })).toEqual([
      '- ロールの不一致: GET /api/clients (OpenAPI: admin, viewer / featuremap.json: admin, viewer)',
    ]);
  });

  it.each([
    ['空の配列', []],
    ['空文字のロール', ['']],
    ['未知の文字列', 'private'],
    ['文字列以外の要素', [1]],
    ['null', null],
  ])('x-keel-access が%sなら、ロールなしのルートでも値の不正を報告する', (_label, access) => {
    expect(describeListDrift({ access, roles: [] })).toEqual([
      '- x-keel-access の値が不正: GET /api/clients',
    ]);
  });

  it('OpenAPI の小文字のメソッドから、同じパスの対応する操作を選んで比べる', () => {
    const drift = describeDrift({
      paths: {
        '/api/clients': {
          get: { 'x-keel-access': ['viewer'] },
          delete: { 'x-keel-access': ['admin'] },
        },
      },
      apis: [
        { method: 'GET', path: '/api/clients', roles: ['viewer'] },
        { method: 'DELETE', path: '/api/clients', roles: ['viewer'] },
      ],
    });

    expect(drift).toEqual([
      '- ロールの不一致: DELETE /api/clients (OpenAPI: admin / featuremap.json: viewer)',
    ]);
  });

  it('複数の API の結果を、featuremap.json の順ではなく文面の順に並べる', () => {
    const drift = describeDrift({
      paths: {
        '/api/z': { get: { 'x-keel-access': 'public' } },
        '/api/m': { get: { 'x-keel-access': [] } },
        '/api/a': {
          get: { 'x-keel-access': ['viewer'] },
          post: { 'x-keel-access': ['admin'] },
        },
      },
      apis: [
        { method: 'GET', path: '/api/z', roles: ['admin'] },
        { method: 'POST', path: '/api/a', roles: [] },
        { method: 'GET', path: '/api/m', roles: ['admin'] },
        { method: 'GET', path: '/api/a', roles: ['admin'] },
      ],
    });

    expect(drift).toEqual([
      '- x-keel-access の値が不正: GET /api/m',
      '- ロールの不一致: GET /api/a (OpenAPI: viewer / featuremap.json: admin)',
      '- ロールの不一致: GET /api/z (OpenAPI: 公開 / featuremap.json: admin)',
      '- ロールの不一致: POST /api/a (OpenAPI: admin / featuremap.json: ロールなし)',
    ]);
  });
});
