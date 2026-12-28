import { isAbsolute, relative, resolve, sep } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import type { FeatureApiEndpoint, FeatureMap } from './featuremap.type.ts';
import type { PlaywrightAttachment, PlaywrightSpec, QaPlaywrightReport } from './qa.type.ts';
import { parseQaTestTitle } from './qa-guard.ts';
import {
  type QaApiObservationAttachmentEntry,
  QaApiObservationAttachmentSchema,
  type QaCoverageReport,
  type QaCoveredObligation,
  type QaMismatchedObligation,
  type QaObligation,
  type QaObligationKind,
  type QaObservedCall,
  type QaObservedStatus,
} from './qa-plan.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const TEMPLATE_SEGMENT_PATTERN = /^\{[^/{}]+\}$/;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const API_OBSERVATIONS_ATTACHMENT = 'keel-api-observations';

const OBLIGATION_KIND_ORDER: Readonly<Record<QaObligationKind, number>> = {
  unauthenticated: 0,
  role_allow: 1,
  role_deny: 2,
  cross_tenant: 3,
};

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

const compareNullableStrings = (left: string | null, right: string | null): number =>
  left === right ? 0 : left === null ? -1 : right === null ? 1 : compareStrings(left, right);

const isTemplateSegment = (segment: string): boolean => TEMPLATE_SEGMENT_PATTERN.test(segment);

const stripQueryString = (path: string): string => {
  const queryIndex = path.indexOf('?');
  return queryIndex === -1 ? path : path.slice(0, queryIndex);
};

const stripTrailingSlash = (path: string): string =>
  path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;

const splitSegments = (
  normalizedPath: string,
): { readonly hasLeadingSlash: boolean; readonly segments: readonly string[] } => {
  const hasLeadingSlash = normalizedPath.startsWith('/');
  const body = hasLeadingSlash ? normalizedPath.slice(1) : normalizedPath;
  return {
    hasLeadingSlash,
    segments: body.length === 0 ? [] : body.split('/'),
  };
};

const hasTemplateSegment = (route: string): boolean =>
  route.length > 0 && splitSegments(stripTrailingSlash(route)).segments.some(isTemplateSegment);

const newObligationId = (params: {
  readonly kind: QaObligationKind;
  readonly method: string;
  readonly route: string;
  readonly role: string | null;
}): string =>
  params.role === null
    ? `${params.kind}:${params.method} ${params.route}`
    : `${params.kind}:${params.method} ${params.route}:${params.role}`;

const collectFeatureIdsForApi = (
  featureMap: FeatureMap,
  method: string,
  route: string,
): readonly string[] =>
  [
    ...new Set(
      featureMap.features
        .filter((feature) =>
          feature.apis.some(
            (featureApi) => featureApi.method.toUpperCase() === method && featureApi.path === route,
          ),
        )
        .map((feature) => feature.id),
    ),
  ].toSorted(compareStrings);

const compareObligations = (left: QaObligation, right: QaObligation): number =>
  compareStrings(left.route, right.route) ||
  compareStrings(left.method, right.method) ||
  OBLIGATION_KIND_ORDER[left.kind] - OBLIGATION_KIND_ORDER[right.kind] ||
  compareNullableStrings(left.role, right.role);

const newObligationsForApi = (
  featureMap: FeatureMap,
  roles: readonly string[],
  api: FeatureApiEndpoint,
): readonly QaObligation[] => {
  if (api.roles.length === 0) {
    return [];
  }
  const method = api.method.toUpperCase();
  const route = api.path;
  const featureIds = collectFeatureIdsForApi(featureMap, method, route);
  const apiFeature = api.feature;
  const allowedRoles: ReadonlySet<string> = new Set(api.roles);

  const unauthenticatedObligation: QaObligation = {
    id: newObligationId({ kind: 'unauthenticated', method, route, role: null }),
    kind: 'unauthenticated',
    category: 'R',
    featureIds,
    apiFeature,
    method,
    route,
    role: null,
    expect: { status: 401, code: 'UNAUTHENTICATED' },
  };

  const roleObligations: readonly QaObligation[] = roles.map(
    (role): QaObligation =>
      allowedRoles.has(role)
        ? {
            id: newObligationId({ kind: 'role_allow', method, route, role }),
            kind: 'role_allow',
            category: 'R',
            featureIds,
            apiFeature,
            method,
            route,
            role,
            expect: { status: '2xx' },
          }
        : {
            id: newObligationId({ kind: 'role_deny', method, route, role }),
            kind: 'role_deny',
            category: 'R',
            featureIds,
            apiFeature,
            method,
            route,
            role,
            expect: { status: 403, code: 'PERMISSION_DENIED' },
          },
  );

  const crossTenantObligations: readonly QaObligation[] = hasTemplateSegment(route)
    ? [
        {
          id: newObligationId({ kind: 'cross_tenant', method, route, role: null }),
          kind: 'cross_tenant',
          category: 'T',
          featureIds,
          apiFeature,
          method,
          route,
          role: null,
          expect: { status: 404, code: 'NOT_FOUND' },
        },
      ]
    : [];

  return [unauthenticatedObligation, ...roleObligations, ...crossTenantObligations];
};

export const newQaObligations = (featureMap: FeatureMap): readonly QaObligation[] => {
  const roles = [...new Set(featureMap.roles)];
  return featureMap.allApis
    .flatMap((api) => newObligationsForApi(featureMap, roles, api))
    .toSorted(compareObligations);
};

const matchRouteCandidate = (
  route: string,
  target: { readonly hasLeadingSlash: boolean; readonly segments: readonly string[] },
): { readonly route: string; readonly staticCount: number } | null => {
  if (route.length === 0) {
    return null;
  }
  const parsedRoute = splitSegments(stripTrailingSlash(route));
  if (
    parsedRoute.hasLeadingSlash !== target.hasLeadingSlash ||
    parsedRoute.segments.length !== target.segments.length
  ) {
    return null;
  }
  const matched = parsedRoute.segments.every((routeSegment, index) => {
    const pathSegment = target.segments[index];
    if (pathSegment === undefined) {
      return false;
    }
    return isTemplateSegment(routeSegment) ? pathSegment.length > 0 : routeSegment === pathSegment;
  });
  if (!matched) {
    return null;
  }
  const staticCount = parsedRoute.segments.filter((segment) => !isTemplateSegment(segment)).length;
  return { route, staticCount };
};

export const matchApiRoute = (params: {
  readonly routes: readonly string[];
  readonly path: string;
}): string | null => {
  const withoutQuery = stripQueryString(params.path);
  if (withoutQuery.length === 0) {
    return null;
  }
  const target = splitSegments(stripTrailingSlash(withoutQuery));
  const candidates = params.routes.flatMap((route) => {
    const match = matchRouteCandidate(route, target);
    return match === null ? [] : [match];
  });
  const best = candidates.toSorted(
    (left, right) =>
      right.staticCount - left.staticCount || compareStrings(left.route, right.route),
  )[0];
  return best === undefined ? null : best.route;
};

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json',
);

const decodeBase64Utf8 = (body: string): Result<string, 'invalid_base64'> => {
  const compact = body.replace(/\s+/g, '');
  if (compact.length === 0 || compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) {
    return err('invalid_base64');
  }
  return ok(Buffer.from(compact, 'base64').toString('utf8'));
};

const normalizeReportPath = (path: string, cwd: DirectoryPath): string => {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  const relativePath = relative(cwd, absolute);
  return (relativePath.startsWith('..') ? absolute : relativePath).split(sep).join('/');
};

const resolveSpecFile = (
  report: QaPlaywrightReport,
  spec: PlaywrightSpec,
  cwd: DirectoryPath,
): string =>
  normalizeReportPath(
    report.rootDir === null ? spec.file : resolve(report.rootDir, spec.file),
    cwd,
  );

const readObservationAttachment = (
  attachment: PlaywrightAttachment,
): readonly QaApiObservationAttachmentEntry[] => {
  if (attachment.body === undefined) {
    return [];
  }
  return decodeBase64Utf8(attachment.body)
    .andThen(parseJsonText)
    .andThen((raw) =>
      validateZodSchema(QaApiObservationAttachmentSchema, raw).mapErr(() => 'invalid_schema'),
    )
    .match(
      (entries) => entries,
      () => [],
    );
};

export const extractQaObservedCalls = (params: {
  readonly report: QaPlaywrightReport;
  readonly cwd: DirectoryPath;
}): readonly QaObservedCall[] =>
  params.report.specs.flatMap((spec) => {
    const file = resolveSpecFile(params.report, spec, params.cwd);
    const caseKey = `${file}:${spec.line}:${spec.title}`;
    const parsedTitle = parseQaTestTitle(spec.title, spec.tags);
    const testId = parsedTitle.match(
      (title) => title.testId,
      () => null,
    );
    const category = parsedTitle.match(
      (title) => title.category,
      () => null,
    );
    return spec.tests.flatMap((test) =>
      test.results.flatMap((result) =>
        result.attachments
          .filter((attachment) => attachment.name === API_OBSERVATIONS_ATTACHMENT)
          .flatMap((attachment) =>
            readObservationAttachment(attachment).map(
              (entry): QaObservedCall => ({
                caseKey,
                testId,
                category,
                method: entry.method,
                path: entry.path,
                status: entry.status,
                role: entry.actor?.role ?? null,
                tenant: entry.actor?.tenant ?? null,
              }),
            ),
          ),
      ),
    );
  });

const is2xxStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 200 && status <= 299;

const normalizeConcretePath = (path: string): string => stripTrailingSlash(stripQueryString(path));

const concretePathKey = (caseKey: string, path: string): string =>
  JSON.stringify([caseKey, normalizeConcretePath(path)]);

const buildExistingTenantsIndex = (
  observations: readonly QaObservedCall[],
): ReadonlyMap<string, ReadonlySet<string>> =>
  observations.reduce((index, observation) => {
    if (observation.tenant === null || !is2xxStatus(observation.status)) {
      return index;
    }
    const key = concretePathKey(observation.caseKey, observation.path);
    const current = index.get(key) ?? new Set<string>();
    current.add(observation.tenant);
    index.set(key, current);
    return index;
  }, new Map<string, Set<string>>());

const hasCrossTenantEvidence = (
  observation: QaObservedCall,
  existingTenantsByCasePath: ReadonlyMap<string, ReadonlySet<string>>,
): boolean => {
  if (observation.tenant === null) {
    return false;
  }
  const tenants = existingTenantsByCasePath.get(
    concretePathKey(observation.caseKey, observation.path),
  );
  return tenants !== undefined && [...tenants].some((tenant) => tenant !== observation.tenant);
};

const isCandidateForObligation = (
  obligation: QaObligation,
  observation: QaObservedCall,
  existingTenantsByCasePath: ReadonlyMap<string, ReadonlySet<string>>,
): boolean => {
  switch (obligation.kind) {
    case 'role_allow':
    case 'role_deny':
      return observation.role === obligation.role;
    case 'unauthenticated':
      return observation.role === null;
    case 'cross_tenant':
      return hasCrossTenantEvidence(observation, existingTenantsByCasePath);
  }
};

const satisfiesCandidate = (obligation: QaObligation, observation: QaObservedCall): boolean => {
  switch (obligation.kind) {
    case 'role_allow':
      return is2xxStatus(observation.status);
    case 'role_deny':
      return observation.status === 403;
    case 'unauthenticated':
      return observation.status === 401;
    case 'cross_tenant':
      return observation.status === 404;
  }
};

const normalizeObservedTestId = (testId: string | null): string | null =>
  testId === null || testId.length === 0 ? null : testId;

const compareObservedStatuses = (left: QaObservedStatus, right: QaObservedStatus): number =>
  left.status - right.status || compareNullableStrings(left.testId, right.testId);

const collectMismatchedObserved = (
  candidates: readonly QaObservedCall[],
): readonly QaObservedStatus[] => {
  const entries = candidates.map(
    (candidate): QaObservedStatus => ({
      status: candidate.status,
      testId: normalizeObservedTestId(candidate.testId),
    }),
  );
  return [
    ...new Map(
      entries.map((entry) => [JSON.stringify([entry.status, entry.testId]), entry]),
    ).values(),
  ].toSorted(compareObservedStatuses);
};

export const evaluateQaCoverage = (params: {
  readonly obligations: readonly QaObligation[];
  readonly observations: readonly QaObservedCall[];
}): QaCoverageReport => {
  const routes = [...new Set(params.obligations.map((obligation) => obligation.route))];
  const existingTenantsByCasePath = buildExistingTenantsIndex(params.observations);
  const resolvedObservations = params.observations.flatMap((observation) => {
    const matchedRoute = matchApiRoute({ routes, path: observation.path });
    return matchedRoute === null
      ? []
      : [{ observation, method: observation.method.toUpperCase(), route: matchedRoute }];
  });

  const evaluated = params.obligations.map((obligation) => {
    const expectedMethod = obligation.method.toUpperCase();
    const candidates = resolvedObservations
      .filter(
        (entry) =>
          entry.method === expectedMethod &&
          entry.route === obligation.route &&
          isCandidateForObligation(obligation, entry.observation, existingTenantsByCasePath),
      )
      .map((entry) => entry.observation);
    if (candidates.length === 0) {
      return { kind: 'untested' as const, obligation };
    }
    const satisfied = candidates.filter((observation) =>
      satisfiesCandidate(obligation, observation),
    );
    if (satisfied.length === 0) {
      const mismatched: QaMismatchedObligation = {
        obligation,
        observed: collectMismatchedObserved(candidates),
      };
      return { kind: 'mismatched' as const, mismatched };
    }
    const testIds = [
      ...new Set(
        satisfied.flatMap((observation) => {
          const id = normalizeObservedTestId(observation.testId);
          return id === null ? [] : [id];
        }),
      ),
    ].toSorted(compareStrings);
    const covered: QaCoveredObligation = { id: obligation.id, testIds };
    return { kind: 'covered' as const, covered };
  });

  return {
    total: params.obligations.length,
    covered: evaluated.flatMap((item) => (item.kind === 'covered' ? [item.covered] : [])),
    mismatched: evaluated.flatMap((item) => (item.kind === 'mismatched' ? [item.mismatched] : [])),
    untested: evaluated.flatMap((item) => (item.kind === 'untested' ? [item.obligation] : [])),
  };
};
