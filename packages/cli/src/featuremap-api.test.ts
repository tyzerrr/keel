import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractApiEndpoints } from './featuremap-api.js';
import { newTsProject } from './featuremap-ast.js';
import { FeatureApiEndpointSchema } from './featuremap.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-fm-api-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('extractApiEndpoints', () => {
  it('変数定義とインラインの createRoute からエンドポイントとロールを抽出しソートする', () => {
    const cwd = createTempProject();
    const apiRoot = join(cwd, 'apps', 'api');
    mkdirSync(join(apiRoot, 'src/features/invoice'), { recursive: true });
    mkdirSync(join(apiRoot, 'src/features/customer'), { recursive: true });

    writeFileSync(
      join(apiRoot, 'src/features/invoice/routes.ts'),
      `
const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
});
app.openapi(updateInvoiceRoute, requireRole(['admin', 'accounting']), () => {});

app.openapi(
  createRoute({ method: 'get', path: '/api/invoices' }),
  wrap(requireRole(['admin', 'viewer', 'admin'])),
  () => {},
);
`,
    );

    writeFileSync(
      join(apiRoot, 'src/features/customer/routes.ts'),
      `
const listCustomersRoute = createRoute({
  method: 'get',
  path: '/api/customers',
});
app.openapi(listCustomersRoute, () => {});
`,
    );

    const project = newTsProject();
    const endpoints = extractApiEndpoints(project, apiRoot);

    expect(endpoints).toHaveLength(3);
    for (const endpoint of endpoints) {
      expect(FeatureApiEndpointSchema.safeParse(endpoint).success).toBe(true);
    }
    expect(endpoints).toEqual([
      {
        method: 'GET',
        path: '/api/customers',
        roles: [],
        feature: 'customer',
      },
      {
        method: 'GET',
        path: '/api/invoices',
        roles: ['admin', 'viewer'],
        feature: 'invoice',
      },
      {
        method: 'PATCH',
        path: '/api/invoices/{id}',
        roles: ['admin', 'accounting'],
        feature: 'invoice',
      },
    ]);
  });

  it('apps/api が存在しない場合は空配列を返す', () => {
    const cwd = createTempProject();
    const project = newTsProject();

    expect(extractApiEndpoints(project, join(cwd, 'apps', 'api'))).toEqual([]);
  });
});
