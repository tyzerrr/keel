import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  newInternalError,
  newInvalidArgumentError,
  validate,
  type InternalError,
  type InvalidArgumentError,
} from '@keel/runtime';
import { ok, Result } from 'neverthrow';
import { extractApiEndpoints } from './featuremap-api.js';
import { newTsProject } from './featuremap-ast.js';
import { extractRouteEntries } from './featuremap-routes.js';
import {
  FeatureMapSchema,
  KeelProjectConfigSchema,
  RoleNameSchema,
  type ExtractedRouteEntry,
  type FeatureApiEndpoint,
  type FeatureEntry,
  type FeatureMap,
  type RoleName,
} from './featuremap.type.js';

const DEFAULT_ROLES: readonly RoleName[] = ['admin', 'accounting', 'viewer'].map((role) =>
  RoleNameSchema.parse(role),
);

const readUtf8File = Result.fromThrowable(
  (filePath: string): string => readFileSync(filePath, 'utf8'),
  (cause): InternalError => newInternalError(cause),
);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (): InvalidArgumentError => newInvalidArgumentError('keel.config.json の JSON 形式が不正です'),
);

const readRolesConfig = (
  cwd: string,
): Result<readonly RoleName[], InvalidArgumentError | InternalError> => {
  const cfgPath = join(cwd, 'keel.config.json');
  if (!existsSync(cfgPath)) {
    return ok(DEFAULT_ROLES);
  }
  return readUtf8File(cfgPath)
    .andThen((text) => parseJsonText(text))
    .andThen((raw) => validate(KeelProjectConfigSchema, raw))
    .map((config) => config.roles ?? DEFAULT_ROLES);
};

const matchRelatedApis = (
  featureId: string,
  allApis: readonly FeatureApiEndpoint[],
): readonly FeatureApiEndpoint[] => {
  const featurePrefix = featureId.split('.')[0] ?? featureId;
  return allApis.filter(
    (api) =>
      api.feature === featurePrefix ||
      api.feature === `${featurePrefix}s` ||
      `${api.feature}s` === featurePrefix,
  );
};

const buildFeatureEntry = (
  entry: ExtractedRouteEntry,
  roles: readonly RoleName[],
  allApis: readonly FeatureApiEndpoint[],
): FeatureEntry => ({
  id: entry.id,
  title: entry.title,
  route: entry.route,
  allowedRoles: entry.allowedRoles,
  deniedRoles: roles.filter((role) => !entry.allowedRoles.includes(role)),
  seedScenario: entry.seedScenario,
  sourceFile: entry.sourceFile,
  ui: entry.ui,
  apis: matchRelatedApis(entry.id, allApis),
});

const extractSources = Result.fromThrowable(
  (cwd: string) => {
    const project = newTsProject();
    const apiRoot = resolve(cwd, 'apps', 'api');
    const allApis = extractApiEndpoints(project, apiRoot);
    const routeEntries = extractRouteEntries(project, cwd);
    return { allApis, routeEntries };
  },
  (cause): InternalError => newInternalError(cause),
);

export const extractFeatureMap = (
  cwd: string,
): Result<FeatureMap, InvalidArgumentError | InternalError> =>
  readRolesConfig(cwd).andThen((roles) =>
    extractSources(cwd).andThen(({ allApis, routeEntries }) => {
      const features = routeEntries.map((entry) => buildFeatureEntry(entry, roles, allApis));
      return validate(FeatureMapSchema, {
        schemaVersion: 1,
        roles,
        features,
        allApis,
      });
    }),
  );
