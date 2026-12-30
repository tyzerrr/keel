import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';

export type KeelRequestMethod = Request['method'];

export type KeelRequestPath = URL['pathname'];

export type InternalErrorReport = {
  readonly cause: unknown;
  readonly method: KeelRequestMethod;
  readonly path: KeelRequestPath;
  readonly auth: AuthContext | null;
};

export type InternalErrorReporter = (report: InternalErrorReport) => void | Promise<void>;

export const OpenApiMethodSchema = z.enum([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'TRACE',
]);

export type OpenApiMethod = z.infer<typeof OpenApiMethodSchema>;

export const OpenApiPathSchema = z
  .string()
  .min(1, 'OpenAPI のパスが不正です')
  .brand<'OpenApiPath'>();

export type OpenApiPath = z.infer<typeof OpenApiPathSchema>;

export const OpenApiEndpointSchema = z
  .object({
    method: OpenApiMethodSchema,
    path: OpenApiPathSchema,
  })
  .readonly();

export type OpenApiEndpoint = z.infer<typeof OpenApiEndpointSchema>;

export const OpenApiEndpointsSchema = z.array(OpenApiEndpointSchema).readonly();

export type OpenApiEndpoints = z.infer<typeof OpenApiEndpointsSchema>;

export type OpenApiDocumentConfig = Parameters<OpenAPIHono['getOpenAPIDocument']>[0];

export const OpenApiDocumentJsonSchema = z
  .string()
  .min(1, 'OpenAPI ドキュメントの JSON 文字列が空です')
  .brand<'OpenApiDocumentJson'>();

export type OpenApiDocumentJson = z.infer<typeof OpenApiDocumentJsonSchema>;
