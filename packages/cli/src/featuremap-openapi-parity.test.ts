import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRecordIdSchema } from '@keel/runtime';
import {
  createKeelApp,
  extractOpenApiEndpoints,
  type KeelApp,
  keelErrorResponses,
  keelPublicRoute,
  keelRoute,
  publicRoute,
  requireRole,
} from '@keel/runtime/http';
import { okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { extractApiEndpointsWithDiagnostics } from './featuremap-api.ts';
import { newTsProject } from './featuremap-ast.ts';

type LegacyRouteConfig = Parameters<KeelApp['openapi']>[0];

const createRoute = <TConfig extends LegacyRouteConfig>(config: TConfig): TConfig => config;

const legacyVersionRoute = createRoute({
  method: 'get',
  path: '/api/version',
  middleware: [publicRoute()],
  responses: { ...keelErrorResponses, 204: { description: '応答あり' } },
});

const legacyDeleteClientRoute = createRoute({
  method: 'delete',
  path: '/api/clients/{id}',
  middleware: [requireRole(['admin'])],
  responses: { ...keelErrorResponses, 204: { description: '削除した' } },
});

const newMixedApp = (): KeelApp<'admin' | 'viewer'> => {
  const app = createKeelApp({
    reportInternalError: () => undefined,
    routes: [
      keelPublicRoute({
        method: 'get',
        path: '/api/health',
        request: {},
        response: { status: 204, description: '稼働中' },
        handler: () => okAsync(undefined),
      }),
      keelRoute({
        method: 'get',
        path: '/api/clients',
        access: ['admin', 'viewer'],
        request: { query: z.object({ q: z.string().optional() }) },
        response: { status: 200, description: '一覧', schema: z.object({ total: z.number() }) },
        handler: () => okAsync({ total: 0 }),
      }),
      keelRoute({
        method: 'get',
        path: '/api/clients/{id}',
        access: ['viewer'],
        request: { params: z.object({ id: newRecordIdSchema('clients') }) },
        response: { status: 200, description: '詳細', schema: z.object({ id: z.string() }) },
        handler: ({ input }) => okAsync({ id: input.params.id }),
      }),
    ],
  });
  app.openapi(legacyVersionRoute, (c) => c.body(null, 204));
  app.openapi(legacyDeleteClientRoute, (c) => c.body(null, 204));
  return app;
};

const extractOwnSourceEndpoints = (): readonly string[] => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-fm-parity-'));
  const routesDir = join(cwd, 'apps', 'api', 'src', 'features', 'clients');
  mkdirSync(routesDir, { recursive: true });
  copyFileSync(import.meta.filename, join(routesDir, 'routes.ts'));
  const extraction = extractApiEndpointsWithDiagnostics(newTsProject(), cwd);
  rmSync(cwd, { recursive: true, force: true });
  return extraction
    ._unsafeUnwrap()
    .allApis.map(({ method, path }) => `${method} ${path}`)
    .toSorted();
};

describe('featuremap と OpenAPI 文書の一致', () => {
  it('旧形式と新形式を併用したアプリで、このファイルの静的抽出と実行時の OpenAPI の一覧が一致する', () => {
    const runtimeEndpoints = extractOpenApiEndpoints(newMixedApp(), {
      openapi: '3.0.0',
      info: { title: 'parity', version: '0.1.0' },
    })
      ._unsafeUnwrap()
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`)
      .toSorted();

    expect(runtimeEndpoints).toEqual([
      'DELETE /api/clients/{id}',
      'GET /api/clients',
      'GET /api/clients/{id}',
      'GET /api/health',
      'GET /api/version',
    ]);
    expect(extractOwnSourceEndpoints()).toEqual(runtimeEndpoints);
  });
});
