import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type ExtractedFeatureSources,
  type ExtractedRouteEntry,
  type ExtractedSources,
  type FeatureApiEndpoint,
  type FeatureEntry,
  type FeatureMap,
  type FeatureMapCheckReason,
  type FeatureMapCheckReport,
  FeatureMapCheckReportSchema,
  type FeatureMapDiagnostics,
  FeatureMapSchema,
  type FeatureMissingSeedScenarioDiagnostic,
  KeelProjectConfigSchema,
  type RoleName,
  RoleNameSchema,
  type SeedScenario,
  type SeedScenarioRegistryScan,
} from './featuremap.type.ts';
import {
  extractApiEndpointsWithDiagnostics,
  extractSeedScenarioRegistry,
} from './featuremap-api.ts';
import { newTsProject } from './featuremap-ast.ts';
import { extractRoutesWithDiagnostics } from './featuremap-routes.ts';

const DEFAULT_ROLES: readonly RoleName[] = [
  RoleNameSchema.parse('admin'),
  RoleNameSchema.parse('accounting'),
  RoleNameSchema.parse('viewer'),
];

const FEATURE_MAP_FILE = 'featuremap.json';

const FEATURE_MAP_GENERATE_COMMAND = 'keel featuremap --out featuremap.json';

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
    .andThen((raw) => validateZodSchema(KeelProjectConfigSchema, raw))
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
    calls: entry.calls,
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
            `${api.method} ${api.path}: 未定義のロール '${role}' が access または requireRole に指定されています`,
        ),
    ),
  ];
};

const validateRoleInvariants = <T extends ExtractedSources>(
  roles: readonly RoleName[],
  sources: T,
): Result<T, InvalidArgumentError> => {
  const [firstViolation] = newRoleViolationMessages(roles, sources.routeEntries, sources.allApis);
  return firstViolation === undefined ? ok(sources) : err(newInvalidArgumentError(firstViolation));
};

const runExtraction = Result.fromThrowable(
  (cwd: string): Result<ExtractedFeatureSources, InvalidArgumentError> => {
    const project = newTsProject();
    return extractApiEndpointsWithDiagnostics(project, cwd).andThen((api) =>
      extractRoutesWithDiagnostics(project, cwd).andThen((routes) =>
        extractSeedScenarioRegistry(project, cwd).map((seedScenarios) => ({
          ...api,
          ...routes,
          seedScenarios,
        })),
      ),
    );
  },
  (cause): InternalError => newInternalError(cause),
);

const extractSources = (
  cwd: string,
): Result<ExtractedFeatureSources, InvalidArgumentError | InternalError> =>
  runExtraction(cwd).andThen((sources) => sources);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

const compareMissingSeedScenarios = (
  a: FeatureMissingSeedScenarioDiagnostic,
  b: FeatureMissingSeedScenarioDiagnostic,
): number =>
  compareStrings(a.featureId, b.featureId) ||
  compareStrings(a.seedScenario, b.seedScenario) ||
  compareStrings(a.sourceFile, b.sourceFile);

const newMissingSeedScenarios = (
  routeEntries: readonly ExtractedRouteEntry[],
  scan: SeedScenarioRegistryScan,
): readonly FeatureMissingSeedScenarioDiagnostic[] => {
  if (scan.kind === 'absent') {
    return [];
  }
  const registered: ReadonlySet<SeedScenario> = new Set(scan.names);
  return routeEntries
    .filter((entry) => !registered.has(entry.seedScenario))
    .map((entry) => ({
      featureId: entry.id,
      seedScenario: entry.seedScenario,
      sourceFile: entry.sourceFile,
    }))
    .toSorted(compareMissingSeedScenarios);
};

export const extractFeatureMap = (
  cwd: string,
): Result<FeatureMap, InvalidArgumentError | InternalError> =>
  readRolesConfig(cwd).andThen((roles) =>
    extractSources(cwd)
      .andThen((sources) => validateRoleInvariants(roles, sources))
      .andThen(({ allApis, shell, routeEntries, authMissing, unmapped, seedScenarios }) => {
        const features = routeEntries.map((entry) => buildFeatureEntry(entry, roles, allApis));
        const featureMap: FeatureMap = {
          schemaVersion: 1,
          roles,
          shell,
          features,
          allApis,
          diagnostics: {
            authMissing,
            missingSeedScenarios: newMissingSeedScenarios(routeEntries, seedScenarios),
            unmapped,
          },
        };
        return validateZodSchema(FeatureMapSchema, featureMap);
      }),
  );

const parseStoredJson = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (): FeatureMapCheckReason => 'featuremap_invalid_json',
);

const newPlainJson = Result.fromThrowable(
  (map: FeatureMap): unknown => JSON.parse(JSON.stringify(map)),
  (cause): InternalError => newInternalError(cause),
);

const compareStoredText = (text: string, freshJson: unknown): readonly FeatureMapCheckReason[] =>
  parseStoredJson(text)
    .andThen((raw) =>
      validateZodSchema(FeatureMapSchema, raw)
        .map(() => raw)
        .mapErr((): FeatureMapCheckReason => 'featuremap_schema_invalid'),
    )
    .match(
      (raw): readonly FeatureMapCheckReason[] =>
        isDeepStrictEqual(raw, freshJson) ? [] : ['featuremap_drifted'],
      (reason) => [reason],
    );

const inspectStoredFeatureMap = (
  cwd: string,
  fresh: FeatureMap,
): Result<readonly FeatureMapCheckReason[], InternalError> => {
  const filePath = join(cwd, FEATURE_MAP_FILE);
  if (!existsSync(filePath)) {
    return ok(['featuremap_missing']);
  }
  return readUtf8File(filePath).andThen((text) =>
    newPlainJson(fresh).map((freshJson) => compareStoredText(text, freshJson)),
  );
};

const newDiagnosticReasons = (
  diagnostics: FeatureMapDiagnostics,
): readonly FeatureMapCheckReason[] => {
  const reasonByDiagnostic: readonly (readonly [FeatureMapCheckReason, number])[] = [
    ['auth_missing', diagnostics.authMissing.length],
    ['missing_seed_scenarios', diagnostics.missingSeedScenarios.length],
    ['unmapped_routes', diagnostics.unmapped.length],
  ];
  return reasonByDiagnostic.flatMap(([reason, count]) => (count > 0 ? [reason] : []));
};

const newCheckRemediation = (storedReasons: readonly FeatureMapCheckReason[]): string =>
  storedReasons.includes('featuremap_missing')
    ? `${FEATURE_MAP_GENERATE_COMMAND} を実行して ${FEATURE_MAP_FILE} を生成してください`
    : `${FEATURE_MAP_GENERATE_COMMAND} を実行して ${FEATURE_MAP_FILE} を再生成してください`;

export const checkFeatureMap = (
  cwd: string,
): Result<FeatureMapCheckReport, InvalidArgumentError | InternalError> =>
  extractFeatureMap(cwd).andThen((fresh) =>
    inspectStoredFeatureMap(cwd, fresh).andThen((storedReasons) => {
      const reasons = [...storedReasons, ...newDiagnosticReasons(fresh.diagnostics)];
      if (reasons.length === 0) {
        return validateZodSchema(FeatureMapCheckReportSchema, {
          command: 'featuremap',
          ok: true,
          exitCode: 0,
          category: 'ok',
          drifted: false,
          diagnostics: fresh.diagnostics,
          reasons,
        });
      }
      if (storedReasons.length > 0) {
        return validateZodSchema(FeatureMapCheckReportSchema, {
          command: 'featuremap',
          ok: false,
          exitCode: 1,
          category: 'check_failed',
          drifted: true,
          diagnostics: fresh.diagnostics,
          reasons,
          remediation: newCheckRemediation(storedReasons),
        });
      }
      return validateZodSchema(FeatureMapCheckReportSchema, {
        command: 'featuremap',
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        drifted: false,
        diagnostics: fresh.diagnostics,
        reasons,
      });
    }),
  );
