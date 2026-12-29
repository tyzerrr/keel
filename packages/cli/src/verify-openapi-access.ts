import { validateZodSchema } from '@keel/runtime';
import type { FeatureApiEndpoint } from './featuremap.type.ts';
import { OpenApiAccessSchema, type OpenApiDocument } from './verify.type.ts';

const ACCESS_EXTENSION = 'x-keel-access';
const PUBLIC_LABEL = '公開';
const NO_ROLES_LABEL = 'ロールなし';

const newSortedRoles = (roles: readonly string[]): readonly string[] =>
  [...new Set(roles)].toSorted();

const formatRoles = (roles: readonly string[], emptyLabel: string): string =>
  roles.length === 0 ? emptyLabel : roles.join(', ');

const readAccess = (
  doc: OpenApiDocument,
  { method, path }: Pick<FeatureApiEndpoint, 'method' | 'path'>,
): unknown =>
  Object.entries(doc.paths[path] ?? {}).find(([key]) => key.toUpperCase() === method)?.[1]?.[
    ACCESS_EXTENSION
  ];

const describeApiAccessDrift = (
  doc: OpenApiDocument,
  api: FeatureApiEndpoint,
): readonly string[] => {
  const rawAccess = readAccess(doc, api);
  if (rawAccess === undefined) {
    return [];
  }
  const endpoint = `${api.method} ${api.path}`;
  return validateZodSchema(OpenApiAccessSchema, rawAccess).match(
    (access) => {
      const openApiRoles = newSortedRoles(access === 'public' ? [] : access);
      const featureMapRoles = newSortedRoles(api.roles);
      return JSON.stringify(openApiRoles) === JSON.stringify(featureMapRoles)
        ? []
        : [
            `- ロールの不一致: ${endpoint} (OpenAPI: ${formatRoles(openApiRoles, PUBLIC_LABEL)} / featuremap.json: ${formatRoles(featureMapRoles, NO_ROLES_LABEL)})`,
          ];
    },
    () => [`- ${ACCESS_EXTENSION} の値が不正: ${endpoint}`],
  );
};

export const describeOpenApiAccessDrift = (
  doc: OpenApiDocument,
  apis: readonly FeatureApiEndpoint[],
): readonly string[] => apis.flatMap((api) => describeApiAccessDrift(doc, api)).toSorted();
