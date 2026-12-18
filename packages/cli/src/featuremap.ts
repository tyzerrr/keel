import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  newInternalError,
  newInvalidArgumentError,
  validate,
  type InternalError,
  type InvalidArgumentError,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';
import { extractApiEndpoints } from './featuremap-api.js';
import { newTsProject } from './featuremap-ast.js';
import { extractRouteEntries } from './featuremap-routes.js';
import {
  FeatureMapSchema,
  KeelProjectConfigSchema,
  RoleNameSchema,
  type ExtractedRouteEntry,
  type ExtractedSources,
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

const pluralCandidates = (name: string): readonly string[] => [
  `${name}s`,
  `${name}es`,
  ...(name.endsWith('y') ? [`${name.slice(0, -1)}ies`] : []),
];

const isSameFeature = (left: string, right: string): boolean =>
  left === right ||
  pluralCandidates(left).includes(right) ||
  pluralCandidates(right).includes(left);

const matchRelatedApis = (
  featureId: string,
  allApis: readonly FeatureApiEndpoint[],
): readonly FeatureApiEndpoint[] => {
  const featurePrefix = featureId.split('.')[0] ?? featureId;
  return allApis.filter((api) => isSameFeature(api.feature, featurePrefix));
};

const buildFeatureEntry = (
  entry: ExtractedRouteEntry,
  roles: readonly RoleName[],
  allApis: readonly FeatureApiEndpoint[],
): FeatureEntry => {
  const allowedSet: ReadonlySet<RoleName> = new Set(entry.allowedRoles);
  return {
    id: entry.id,
    title: entry.title,
    route: entry.route,
    allowedRoles: roles.filter((role) => allowedSet.has(role)),
    deniedRoles: roles.filter((role) => !allowedSet.has(role)),
    seedScenario: entry.seedScenario,
    sourceFile: entry.sourceFile,
    ui: entry.ui,
    apis: matchRelatedApis(entry.id, allApis),
  };
};

const findDuplicate = (items: readonly string[]): string | undefined =>
  items.find((item, index) => items.indexOf(item) !== index);

const newRoleViolationMessages = (
  roles: readonly RoleName[],
  routeEntries: readonly ExtractedRouteEntry[],
  allApis: readonly FeatureApiEndpoint[],
): readonly string[] => {
  const roleSet: ReadonlySet<RoleName> = new Set(roles);
  const duplicateRole = findDuplicate(roles);
  const duplicateFeatureId = findDuplicate(routeEntries.map((entry) => entry.id));
  return [
    ...(duplicateRole === undefined
      ? []
      : [`keel.config.json の roles に '${duplicateRole}' が重複しています`]),
    ...(duplicateFeatureId === undefined
      ? []
      : [`featureId '${duplicateFeatureId}' が複数のルートで重複しています`]),
    ...routeEntries.flatMap((entry) =>
      entry.allowedRoles.length === 0
        ? [`${entry.sourceFile}: allowedRoles には 1 つ以上のロールを指定してください`]
        : entry.allowedRoles
            .filter((role) => !roleSet.has(role))
            .map(
              (role) =>
                `${entry.sourceFile}: 未定義のロール '${role}' が allowedRoles に指定されています`,
            ),
    ),
    ...allApis.flatMap((api) =>
      api.roles
        .filter((role) => !roleSet.has(role))
        .map(
          (role) =>
            `${api.method} ${api.path}: 未定義のロール '${role}' が requireRole に指定されています`,
        ),
    ),
  ];
};

const validateRoleInvariants = (
  roles: readonly RoleName[],
  sources: ExtractedSources,
): Result<ExtractedSources, InvalidArgumentError> => {
  const [firstViolation] = newRoleViolationMessages(roles, sources.routeEntries, sources.allApis);
  return firstViolation === undefined ? ok(sources) : err(newInvalidArgumentError(firstViolation));
};

const ZodErrorSchema = z.instanceof(z.ZodError);

const newExtractionError = (cause: unknown): InvalidArgumentError | InternalError => {
  const parsed = ZodErrorSchema.safeParse(cause);
  if (!parsed.success) {
    return newInternalError(cause);
  }
  const issue = parsed.data.issues[0];
  return newInvalidArgumentError(
    issue === undefined
      ? 'ルートまたは API の記述が不正です'
      : `ルートまたは API の記述が不正です（${issue.path.join('.')}: ${issue.message}）`,
  );
};

const extractSources = Result.fromThrowable((cwd: string): ExtractedSources => {
  const project = newTsProject();
  const apiRoot = resolve(cwd, 'apps', 'api');
  const allApis = extractApiEndpoints(project, apiRoot);
  const routeEntries = extractRouteEntries(project, cwd);
  return { allApis, routeEntries };
}, newExtractionError);

export const extractFeatureMap = (
  cwd: string,
): Result<FeatureMap, InvalidArgumentError | InternalError> =>
  readRolesConfig(cwd).andThen((roles) =>
    extractSources(cwd)
      .andThen((sources) => validateRoleInvariants(roles, sources))
      .andThen(({ allApis, routeEntries }) => {
        const features = routeEntries.map((entry) => buildFeatureEntry(entry, roles, allApis));
        return validate(FeatureMapSchema, {
          schemaVersion: 1,
          roles,
          features,
          allApis,
        });
      }),
  );
