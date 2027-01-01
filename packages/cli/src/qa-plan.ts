import { isAbsolute, relative, resolve, sep } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import type {
  ApiPath,
  FeatureApiEndpoint,
  FeatureId,
  FeatureMap,
  HttpMethod,
  RoleName,
} from './featuremap.type.ts';
import {
  type PlaywrightAttachment,
  type PlaywrightSpec,
  type QaPlaywrightReport,
  type QaTestCategory,
  type QaTestId,
  QaTestIdSchema,
} from './qa.type.ts';
import { parseQaTestTitle } from './qa-guard.ts';
import {
  type QaApiObservationAttachmentEntry,
  QaApiObservationAttachmentSchema,
  type QaCaseKey,
  QaCaseKeySchema,
  type QaCoverageReport,
  type QaCoveredObligation,
  type QaMismatchedObligation,
  type QaObligation,
  type QaObligationId,
  QaObligationIdSchema,
  type QaObligationKind,
  type QaObservationExtraction,
  type QaObservedCall,
  type QaObservedStatus,
  type QaUnreadableObservationReason,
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
  readonly method: HttpMethod;
  readonly route: ApiPath;
  readonly role: RoleName | null;
}): QaObligationId =>
  QaObligationIdSchema.parse(
    params.role === null
      ? `${params.kind}:${params.method} ${params.route}`
      : `${params.kind}:${params.method} ${params.route}:${params.role}`,
  );

const newCaseKey = (params: {
  readonly file: string;
  readonly line: number;
  readonly title: string;
}): QaCaseKey => QaCaseKeySchema.parse(`${params.file}:${params.line}:${params.title}`);

const collectFeatureIdsForApi = (params: {
  readonly featureMap: FeatureMap;
  readonly method: HttpMethod;
  readonly route: ApiPath;
}): readonly FeatureId[] =>
  [
    ...new Set(
      params.featureMap.features
        .filter((feature) =>
          feature.apis.some(
            (featureApi) => featureApi.method === params.method && featureApi.path === params.route,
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

const newObligationsForApi = (params: {
  readonly featureMap: FeatureMap;
  readonly roles: readonly RoleName[];
  readonly api: FeatureApiEndpoint;
}): readonly QaObligation[] => {
  const { featureMap, roles, api } = params;
  if (api.roles.length === 0) {
    return [];
  }
  const method = api.method;
  const route = api.path;
  const featureIds = collectFeatureIdsForApi({ featureMap, method, route });
  const apiFeature = api.feature;
  const allowedRoles: ReadonlySet<RoleName> = new Set(api.roles);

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
    .flatMap((api) => newObligationsForApi({ featureMap, roles, api }))
    .toSorted(compareObligations);
};

const matchRouteCandidate = <TRoute extends string>(
  route: TRoute,
  target: { readonly hasLeadingSlash: boolean; readonly segments: readonly string[] },
): { readonly route: TRoute; readonly staticCount: number } | null => {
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

export const matchApiRoute = <TRoute extends string>(params: {
  readonly routes: readonly TRoute[];
  readonly path: string;
}): TRoute | null => {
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
  (): QaUnreadableObservationReason => 'invalid_json',
);

const decodeBase64Utf8 = (body: string): Result<string, QaUnreadableObservationReason> => {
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

const unparsedTitleIdentity = (): {
  readonly testId: QaTestId | null;
  readonly category: QaTestCategory | null;
} => ({
  testId: null,
  category: null,
});

const readParsedTitleIdentity = (
  spec: PlaywrightSpec,
): { readonly testId: QaTestId | null; readonly category: QaTestCategory | null } =>
  parseQaTestTitle(spec.title, spec.tags).match((title) => {
    const parsedTestId = QaTestIdSchema.safeParse(title.testId);
    return {
      testId: parsedTestId.success ? parsedTestId.data : null,
      category: title.category,
    };
  }, unparsedTitleIdentity);

const readObservationAttachment = (
  attachment: PlaywrightAttachment,
): Result<readonly QaApiObservationAttachmentEntry[], QaUnreadableObservationReason> =>
  decodeBase64Utf8(attachment.body ?? '')
    .andThen(parseJsonText)
    .andThen((raw) =>
      validateZodSchema(QaApiObservationAttachmentSchema, raw).mapErr(
        (): QaUnreadableObservationReason => 'schema_mismatch',
      ),
    );

export const extractQaObservedCalls = (params: {
  readonly report: QaPlaywrightReport;
  readonly cwd: DirectoryPath;
}): QaObservationExtraction => {
  const outcomes = params.report.specs.flatMap((spec) => {
    const file = resolveSpecFile(params.report, spec, params.cwd);
    const caseKey = newCaseKey({ file, line: spec.line, title: spec.title });
    const { testId, category } = readParsedTitleIdentity(spec);
    return spec.tests.flatMap((test) =>
      test.results.flatMap((result) =>
        result.attachments
          .filter((attachment) => attachment.name === API_OBSERVATIONS_ATTACHMENT)
          .map((attachment) =>
            readObservationAttachment(attachment).match<QaObservationExtraction>(
              (entries) => ({
                calls: entries.map(
                  (entry): QaObservedCall => ({
                    caseKey,
                    testId,
                    category,
                    method: entry.method,
                    path: entry.path,
                    status: entry.status,
                    role: entry.actor?.role ?? null,
                    tenant: entry.actor?.tenant ?? null,
                    ...(entry.responseIds === undefined ? {} : { responseIds: entry.responseIds }),
                  }),
                ),
                unreadable: [],
              }),
              (reason) => ({
                calls: [],
                unreadable: [{ caseKey, testId, reason }],
              }),
            ),
          ),
      ),
    );
  });

  return {
    calls: outcomes.flatMap((outcome) => outcome.calls),
    unreadable: outcomes.flatMap((outcome) => outcome.unreadable),
  };
};

const is2xxStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 200 && status <= 299;

const isSuccessfulDelete = (call: QaObservedCall): boolean =>
  call.method.toUpperCase() === 'DELETE' && is2xxStatus(call.status);

const normalizeConcretePath = (path: string): string => stripTrailingSlash(stripQueryString(path));

const isSuccessfulCallByOtherTenant = (
  call: QaObservedCall,
  observation: QaObservedCall,
): boolean =>
  call.tenant !== null &&
  call.tenant !== observation.tenant &&
  is2xxStatus(call.status) &&
  call.method.toUpperCase() !== 'DELETE';

const hasSamePathEvidence = (params: {
  readonly observation: QaObservedCall;
  readonly priorCalls: readonly QaObservedCall[];
}): boolean => {
  const { observation, priorCalls } = params;
  const targetPath = normalizeConcretePath(observation.path);
  const sameResource = priorCalls.filter((call) => normalizeConcretePath(call.path) === targetPath);
  return sameResource
    .slice(sameResource.findLastIndex(isSuccessfulDelete) + 1)
    .some((call) => isSuccessfulCallByOtherTenant(call, observation));
};

const dropLastSegment = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

const isSamePathOrAncestor = (path: string, targetPath: string): boolean =>
  path === targetPath || targetPath.startsWith(`${path}/`);

const collectChildListingPaths = (params: {
  readonly route: ApiPath;
  readonly targetPath: string;
}): readonly string[] => {
  const [child = '', collection = '', parent = ''] = splitSegments(
    stripTrailingSlash(params.route),
  ).segments.toReversed();
  if (!isTemplateSegment(child)) {
    return [];
  }
  const collectionPath = dropLastSegment(params.targetPath);
  const belongsToSingleParent = !isTemplateSegment(collection) && isTemplateSegment(parent);
  return belongsToSingleParent
    ? [collectionPath, dropLastSegment(collectionPath)]
    : [collectionPath];
};

const hasAncestorResponseEvidence = (params: {
  readonly route: ApiPath;
  readonly nonDeleteRoutes: readonly ApiPath[];
  readonly observation: QaObservedCall;
  readonly priorCalls: readonly QaObservedCall[];
}): boolean => {
  const { route, nonDeleteRoutes, observation, priorCalls } = params;
  const targetPath = normalizeConcretePath(observation.path);
  if (matchApiRoute({ routes: nonDeleteRoutes, path: targetPath }) !== null) {
    return false;
  }
  const [childId, ...ancestorSegments] = splitSegments(targetPath).segments.toReversed();
  if (childId === undefined || ancestorSegments.includes(childId)) {
    return false;
  }
  const listingPaths = collectChildListingPaths({ route, targetPath });
  const lastRemovalIndex = priorCalls.findLastIndex(
    (call) =>
      isSuccessfulDelete(call) &&
      isSamePathOrAncestor(normalizeConcretePath(call.path), targetPath),
  );
  return priorCalls
    .slice(lastRemovalIndex + 1)
    .some(
      (call) =>
        isSuccessfulCallByOtherTenant(call, observation) &&
        listingPaths.includes(normalizeConcretePath(call.path)) &&
        (call.responseIds ?? []).some((responseId) => responseId === childId),
    );
};

const hasCrossTenantEvidence = (params: {
  readonly route: ApiPath;
  readonly nonDeleteRoutes: readonly ApiPath[];
  readonly observation: QaObservedCall;
  readonly index: number;
  readonly observations: readonly QaObservedCall[];
}): boolean => {
  const { route, nonDeleteRoutes, observation, index, observations } = params;
  if (observation.tenant === null) {
    return false;
  }
  const priorCalls = observations
    .slice(0, index)
    .filter((call) => call.caseKey === observation.caseKey);
  return (
    hasSamePathEvidence({ observation, priorCalls }) ||
    hasAncestorResponseEvidence({ route, nonDeleteRoutes, observation, priorCalls })
  );
};

const isCandidateForObligation = (params: {
  readonly obligation: QaObligation;
  readonly nonDeleteRoutes: readonly ApiPath[];
  readonly observation: QaObservedCall;
  readonly index: number;
  readonly observations: readonly QaObservedCall[];
}): boolean => {
  const { obligation, nonDeleteRoutes, observation, index, observations } = params;
  switch (obligation.kind) {
    case 'role_allow':
    case 'role_deny':
      return observation.role === obligation.role;
    case 'unauthenticated':
      return observation.role === null;
    case 'cross_tenant':
      return hasCrossTenantEvidence({
        route: obligation.route,
        nonDeleteRoutes,
        observation,
        index,
        observations,
      });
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

const compareObservedStatuses = (left: QaObservedStatus, right: QaObservedStatus): number =>
  left.status - right.status || compareNullableStrings(left.testId, right.testId);

const collectMismatchedObserved = (
  candidates: readonly QaObservedCall[],
): readonly QaObservedStatus[] => {
  const entries = candidates.map(
    (candidate): QaObservedStatus => ({
      status: candidate.status,
      testId: candidate.testId,
    }),
  );
  return [
    ...new Map(
      entries.map((entry) => [JSON.stringify([entry.status, entry.testId]), entry]),
    ).values(),
  ].toSorted(compareObservedStatuses);
};

export const evaluateQaCoverage = (params: {
  readonly endpoints: readonly FeatureApiEndpoint[];
  readonly obligations: readonly QaObligation[];
  readonly observations: readonly QaObservedCall[];
}): QaCoverageReport => {
  const routesByMethod = new Map<string, readonly ApiPath[]>(
    [...new Set(params.endpoints.map((endpoint) => endpoint.method))].map((method) => [
      method,
      [
        ...new Set(
          params.endpoints
            .filter((endpoint) => endpoint.method === method)
            .map((endpoint) => endpoint.path),
        ),
      ],
    ]),
  );

  const nonDeleteRoutes = params.endpoints
    .filter((endpoint) => endpoint.method !== 'DELETE')
    .map((endpoint) => endpoint.path);

  const resolvedObservations = params.observations.flatMap((observation, index) => {
    const method = observation.method.toUpperCase();
    const routes = routesByMethod.get(method) ?? [];
    const matchedRoute = matchApiRoute({ routes, path: observation.path });
    return matchedRoute === null ? [] : [{ observation, index, method, route: matchedRoute }];
  });

  const evaluated = params.obligations.map((obligation) => {
    const candidates = resolvedObservations
      .filter(
        (entry) =>
          entry.method === obligation.method &&
          entry.route === obligation.route &&
          isCandidateForObligation({
            obligation,
            nonDeleteRoutes,
            observation: entry.observation,
            index: entry.index,
            observations: params.observations,
          }),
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
    const testIds: readonly QaTestId[] = [
      ...new Set(
        satisfied.flatMap((observation) =>
          observation.testId === null ? [] : [observation.testId],
        ),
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
