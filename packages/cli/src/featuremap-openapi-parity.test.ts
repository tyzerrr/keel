import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRecordIdSchema } from '@keel/runtime';
import {
  createKeelApp,
  createUnavailableIdempotencyStore,
  extractOpenApiEndpoints,
  type KeelHttpApp,
  keelMutationRoute,
  keelPublicRoute,
  keelRoute,
} from '@keel/runtime/http';
import { createFakeKeelDatabase } from '@keel/runtime/testing';
import { okAsync } from 'neverthrow';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { extractApiEndpointsWithDiagnostics } from './featuremap-api.ts';
import { newTsProject } from './featuremap-ast.ts';

const newParityApp = (): KeelHttpApp =>
  createKeelApp({
    authenticate: () => null,
    db: createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00Z') }),
    idempotencyStore: createUnavailableIdempotencyStore(),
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
      keelMutationRoute({
        method: 'post',
        path: '/api/clients',
        access: ['admin'],
        request: { body: z.object({ name: z.string() }) },
        response: { status: 201, description: '作成した', schema: z.object({ id: z.string() }) },
        handler: () => okAsync({ id: 'client-1' }),
      }),
      keelMutationRoute({
        method: 'delete',
        path: '/api/clients/{id}',
        access: ['admin'],
        request: { params: z.object({ id: newRecordIdSchema('clients') }) },
        response: { status: 204, description: '削除した' },
        handler: () => okAsync(undefined),
      }),
    ],
  })._unsafeUnwrap();

const extractOwnSourceEndpoints = (): readonly string[] => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-fm-parity-'));
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  const routesDir = join(cwd, 'apps', 'api', 'src', 'features', 'clients');
  mkdirSync(routesDir, { recursive: true });
  copyFileSync(import.meta.filename, join(routesDir, 'routes.ts'));
  return extractApiEndpointsWithDiagnostics(newTsProject(), cwd)
    ._unsafeUnwrap()
    .allApis.map(({ method, path }) => `${method} ${path}`)
    .toSorted();
};

describe('featuremap と OpenAPI 文書の一致', () => {
  it('公開・参照・更新のルートを持つアプリで、このファイルの静的抽出と実行時の OpenAPI の一覧が一致する', () => {
    const runtimeEndpoints = extractOpenApiEndpoints(newParityApp(), {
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
      'POST /api/clients',
    ]);
    expect(extractOwnSourceEndpoints()).toEqual(runtimeEndpoints);
  });
});
