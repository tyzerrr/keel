import { describe, expect, expectTypeOf, it } from 'vitest';
import * as httpSubpath from './http.ts';
import * as httpTypes from './http.type.ts';
import * as idempotency from './idempotency.ts';
import { IdempotencyLeaseDurationMsSchema } from './idempotency.type.ts';
import * as keelApp from './keel-app.ts';
import type { CreateKeelAppOptions, KeelAuthenticator, KeelHttpApp } from './keel-app.type.ts';
import * as keelRoutes from './keel-route.ts';
import { KeelQaResetRequestSchema } from './qa-protocol.type.ts';

type Role = 'admin' | 'viewer';

describe('@keel/runtime/http サブパス', () => {
  it('公開する値はこの一覧だけで、すべて定義元と同じものである', () => {
    expect({ ...httpSubpath }).toEqual({
      createKeelApp: keelApp.createKeelApp,
      extractOpenApiEndpoints: keelApp.extractOpenApiEndpoints,
      keelErrorResponses: keelApp.keelErrorResponses,
      renderOpenApiDocument: keelApp.renderOpenApiDocument,
      keelMutationRoute: keelRoutes.keelMutationRoute,
      keelPublicRoute: keelRoutes.keelPublicRoute,
      keelRoute: keelRoutes.keelRoute,
      createMemoryIdempotencyStore: idempotency.createMemoryIdempotencyStore,
      createPostgresIdempotencyStore: idempotency.createPostgresIdempotencyStore,
      createUnavailableIdempotencyStore: idempotency.createUnavailableIdempotencyStore,
      parseIdempotencyKey: idempotency.parseIdempotencyKey,
      IDEMPOTENCY_KEY_HEADER: idempotency.IDEMPOTENCY_KEY_HEADER,
      IDEMPOTENCY_REPLAYED_HEADER: idempotency.IDEMPOTENCY_REPLAYED_HEADER,
      IdempotencyLeaseDurationMsSchema,
      OpenApiDocumentJsonSchema: httpTypes.OpenApiDocumentJsonSchema,
      OpenApiEndpointSchema: httpTypes.OpenApiEndpointSchema,
      OpenApiEndpointsSchema: httpTypes.OpenApiEndpointsSchema,
      OpenApiMethodSchema: httpTypes.OpenApiMethodSchema,
      OpenApiPathSchema: httpTypes.OpenApiPathSchema,
      KeelQaResetRequestSchema,
    });
  });

  it('アプリの型は fetch だけを持ち、ルートやミドルウェアを後から足す口がない', () => {
    expectTypeOf<keyof httpSubpath.KeelHttpApp>().toEqualTypeOf<'fetch'>();
    expectTypeOf<httpSubpath.KeelHttpApp>().toEqualTypeOf<KeelHttpApp>();
    expectTypeOf<httpSubpath.CreateKeelAppOptions<Role>>().toEqualTypeOf<
      CreateKeelAppOptions<Role>
    >();
    expectTypeOf<httpSubpath.KeelAuthenticator<Role>>().toEqualTypeOf<KeelAuthenticator<Role>>();
  });
});
