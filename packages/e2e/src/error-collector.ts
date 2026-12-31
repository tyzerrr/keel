import { type InvalidArgumentError, validateZodSchema } from '@keel/runtime';
import { Result } from 'neverthrow';
import { z } from 'zod';
import {
  type ApiErrorCode,
  type ConsoleErrorMessage,
  ConsoleErrorMessageSchema,
  type ConsoleErrorRecord,
  type ErrorCollector,
  type ErrorCollectorOptions,
  type ErrorCollectorReport,
  type ErrorCollectorState,
  ErrorLikeSchema,
  ExpectableErrorCodeSchema,
  ExpectableStatusSchema,
  type ExpectedResponseRule,
  ExpectedResponseRuleSchema,
  type ObservedResponse,
  ObservedResponseSchema,
  type OpenApiPathTemplate,
  OpenApiPathTemplateSchema,
  type PageErrorMessage,
  PageErrorMessageSchema,
  type QaApiObservation,
  type QaDisqualification,
  type QaResponseId,
  QaResponseIdSchema,
  type RequestUrl,
  RequestUrlSchema,
  type RuleViolationMessage,
  RuleViolationMessageSchema,
  type ServerErrorMessage,
  ServerErrorMessageSchema,
} from './error-collector.type.ts';
import {
  EMPTY_LEAK_DETECTOR_CONTEXT,
  inspectApiResponseLeaks,
  isApiPathname,
} from './leak-detector.ts';
import { type LeakDetectorContext, StrictApiErrorBodySchema } from './leak-detector.type.ts';

const UNSERIALIZABLE_PAGE_ERROR = '[unserializable page error]';
const RETRY_STORM_THRESHOLD = 3;
const MAX_RESPONSE_ID_COUNT = 1_000;
const MAX_RESPONSE_ID_BODY_LENGTH = 1_048_576;
const CHROMIUM_HTTP_CONSOLE_ERROR_PATTERN =
  /^Failed to load resource: the server responded with a status of (\d{3})\b/;

const parseJsonSafely = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json',
);

const stringifyAsJson = Result.fromThrowable(
  (value: unknown): string => JSON.stringify(value) ?? String(value),
  () => UNSERIALIZABLE_PAGE_ERROR,
);

const stringifyAsPrimitive = Result.fromThrowable(
  (value: unknown): string => String(value),
  () => UNSERIALIZABLE_PAGE_ERROR,
);

const newInitialState = (leakContext: LeakDetectorContext): ErrorCollectorState => ({
  consoleErrors: [],
  pageErrors: [],
  responses: [],
  expectedRules: [],
  ruleViolations: [],
  leakContext,
});

export const newConsoleErrorMessage = (text: string): ConsoleErrorMessage =>
  ConsoleErrorMessageSchema.parse(text);

export const newRuleViolationMessage = (text: string): RuleViolationMessage =>
  RuleViolationMessageSchema.parse(text);

export const parseRequestUrl = (input: unknown): Result<RequestUrl, InvalidArgumentError> =>
  validateZodSchema(RequestUrlSchema, input);

export const parseOpenApiPathTemplate = (
  input: unknown,
): Result<OpenApiPathTemplate, InvalidArgumentError> =>
  validateZodSchema(OpenApiPathTemplateSchema, input);

export const parseExpectedResponseRule = (
  input: unknown,
): Result<ExpectedResponseRule, InvalidArgumentError> =>
  validateZodSchema(ExpectedResponseRuleSchema, input);

export const parseObservedResponse = (
  input: unknown,
): Result<ObservedResponse, InvalidArgumentError> =>
  validateZodSchema(ObservedResponseSchema, input);

const describeUnknownPageError = (error: unknown): string => {
  const asString = z.string().safeParse(error);
  return asString.success
    ? asString.data
    : stringifyAsJson(error)
        .orElse(() => stringifyAsPrimitive(error))
        .match(
          (text) => text,
          () => UNSERIALIZABLE_PAGE_ERROR,
        );
};

const newPageErrorMessage = (error: unknown): PageErrorMessage => {
  const errorLike = ErrorLikeSchema.safeParse(error);
  if (!errorLike.success) {
    return PageErrorMessageSchema.parse(describeUnknownPageError(error));
  }
  const { name, message } = errorLike.data;
  return PageErrorMessageSchema.parse(name.length > 0 ? `${name}: ${message}` : message);
};

const newServerErrorMessage = (response: ObservedResponse): ServerErrorMessage =>
  ServerErrorMessageSchema.parse(`${response.status} ${response.method} ${response.url}`);

const extractPathname = (rawUrl: string): string | undefined => {
  if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
    return URL.parse(rawUrl, 'http://localhost')?.pathname;
  }
  return URL.parse(rawUrl)?.pathname;
};

const isTemplateParamSegment = (segment: string): boolean =>
  segment.startsWith('{') && segment.endsWith('}');

const splitPathSegments = (pathname: string): readonly string[] => pathname.slice(1).split('/');

const countLiteralSegments = (route: OpenApiPathTemplate): number =>
  splitPathSegments(route).filter((segment) => !isTemplateParamSegment(segment)).length;

const matchesRouteTemplate = (pathname: string, route: OpenApiPathTemplate): boolean => {
  const routeSegments = splitPathSegments(route);
  const pathSegments = splitPathSegments(pathname);
  if (routeSegments.length !== pathSegments.length) {
    return false;
  }
  return routeSegments.every((routeSegment, index) => {
    const pathSegment = pathSegments[index];
    if (pathSegment === undefined || pathSegment.length === 0) {
      return false;
    }
    return isTemplateParamSegment(routeSegment) || routeSegment === pathSegment;
  });
};

const extractResponseErrorCode = (bodyText: string): ApiErrorCode | undefined => {
  const parsedJson = parseJsonSafely(bodyText);
  if (parsedJson.isErr()) {
    return undefined;
  }
  const strictBody = StrictApiErrorBodySchema.safeParse(parsedJson.value);
  if (!strictBody.success) {
    return undefined;
  }
  const parsedCode = ExpectableErrorCodeSchema.safeParse(strictBody.data.error.code);
  return parsedCode.success ? parsedCode.data : undefined;
};

export const collectIdValuesWithoutRecursion = (json: unknown): readonly QaResponseId[] => {
  const ids = new Set<QaResponseId>();
  const pending: object[] = typeof json === 'object' && json !== null ? [json] : [];
  for (const node of pending) {
    if (ids.size > MAX_RESPONSE_ID_COUNT) {
      break;
    }
    if ('id' in node) {
      const parsedId = QaResponseIdSchema.safeParse(node.id);
      if (parsedId.success) {
        ids.add(parsedId.data);
      }
    }
    const children: readonly unknown[] = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (typeof child === 'object' && child !== null) {
        pending.push(child);
      }
    }
  }
  return [...ids];
};

const omitEmptyOrOversizedResponseIds = (
  ids: readonly QaResponseId[],
): readonly QaResponseId[] | undefined =>
  ids.length === 0 || ids.length > MAX_RESPONSE_ID_COUNT ? undefined : ids;

const omitResponseIdsOfUnparseableBody = (_error: string): undefined => undefined;

const extractResponseIds = (response: ObservedResponse): readonly QaResponseId[] | undefined => {
  if (
    response.status < 200 ||
    response.status > 299 ||
    response.bodyText.length > MAX_RESPONSE_ID_BODY_LENGTH
  ) {
    return undefined;
  }
  return parseJsonSafely(response.bodyText)
    .map(collectIdValuesWithoutRecursion)
    .match(omitEmptyOrOversizedResponseIds, omitResponseIdsOfUnparseableBody);
};

const buildSortedRuleTrackers = (rules: readonly ExpectedResponseRule[]) =>
  rules
    .map((rule, index) => ({
      rule,
      index,
      literalCount: countLiteralSegments(rule.route),
      matchedCount: 0,
    }))
    .sort((left, right) => right.literalCount - left.literalCount || left.index - right.index);

const hasRemainingCapacity = (tracker: {
  readonly rule: ExpectedResponseRule;
  readonly matchedCount: number;
}): boolean => 'atLeast' in tracker.rule.count || tracker.matchedCount < tracker.rule.count.exactly;

const needsMoreMatches = (tracker: {
  readonly rule: ExpectedResponseRule;
  readonly matchedCount: number;
}): boolean =>
  'atLeast' in tracker.rule.count
    ? tracker.matchedCount < tracker.rule.count.atLeast
    : tracker.matchedCount < tracker.rule.count.exactly;

const filterSuppressedConsoleErrors = (
  consoleErrors: readonly ConsoleErrorRecord[],
  consumedTokens: ReadonlyMap<string, number>,
): readonly ConsoleErrorMessage[] => {
  const remaining = new Map(consumedTokens);
  const unsuppressed: ConsoleErrorMessage[] = [];

  for (const record of consoleErrors) {
    const match = CHROMIUM_HTTP_CONSOLE_ERROR_PATTERN.exec(record.text);
    const statusText = match?.[1];
    if (statusText !== undefined && record.locationUrl !== undefined) {
      const parsedStatus = ExpectableStatusSchema.safeParse(Number(statusText));
      if (parsedStatus.success) {
        const key = `${String(parsedStatus.data)}\0${record.locationUrl}`;
        const available = remaining.get(key) ?? 0;
        if (available > 0) {
          remaining.set(key, available - 1);
          continue;
        }
      }
    }
    unsuppressed.push(record.text);
  }

  return unsuppressed;
};

const formatRuleDescription = (rule: ExpectedResponseRule): string => {
  const countText =
    'atLeast' in rule.count
      ? `atLeast=${String(rule.count.atLeast)}`
      : `exactly=${String(rule.count.exactly)}`;
  return `${rule.method} ${rule.route} status=${String(rule.status)} code=${rule.code} (${countText})`;
};

export const evaluateErrorCollectorReport = (state: ErrorCollectorState): ErrorCollectorReport => {
  const trackers = buildSortedRuleTrackers(state.expectedRules);
  const consumedTokens = new Map<string, number>();
  const observations: QaApiObservation[] = [];
  const serverErrors: ServerErrorMessage[] = [];
  const disqualifications: QaDisqualification[] = [];

  let streakKey = '';
  let streakCount = 0;
  let streakReported = false;

  const resetRetryStreak = (): void => {
    streakKey = '';
    streakCount = 0;
    streakReported = false;
  };

  for (const violation of state.ruleViolations) {
    disqualifications.push({
      kind: 'rule_violation',
      message: violation,
    });
  }

  for (const response of state.responses) {
    const pathname = extractPathname(response.url);
    const apiResponse = isApiPathname(pathname);

    if (response.status >= 500) {
      const serverMessage = newServerErrorMessage(response);
      serverErrors.push(serverMessage);
      disqualifications.push({
        kind: 'server_error',
        message: `予期しない 5xx レスポンスを検出しました: ${serverMessage}`,
        method: response.method,
        url: response.url,
        ...(pathname !== undefined ? { path: pathname } : {}),
        status: response.status,
      });
    }

    if (!apiResponse || pathname === undefined) {
      continue;
    }

    let declared = false;

    if (response.status >= 400 && response.status < 500) {
      const responseCode = extractResponseErrorCode(response.bodyText);
      const matchingTrackers = trackers.filter(
        (tracker) =>
          tracker.rule.method === response.method &&
          tracker.rule.status === response.status &&
          responseCode !== undefined &&
          tracker.rule.code === responseCode &&
          matchesRouteTemplate(pathname, tracker.rule.route),
      );

      const selectedTracker =
        matchingTrackers.find(needsMoreMatches) ?? matchingTrackers.find(hasRemainingCapacity);

      if (selectedTracker !== undefined) {
        selectedTracker.matchedCount += 1;
        declared = true;
        const tokenKey = `${String(response.status)}\0${response.url}`;
        consumedTokens.set(tokenKey, (consumedTokens.get(tokenKey) ?? 0) + 1);
      } else {
        const overflowTracker = matchingTrackers.find((tracker) => 'exactly' in tracker.rule.count);
        if (overflowTracker !== undefined) {
          overflowTracker.matchedCount += 1;
        } else {
          disqualifications.push({
            kind: 'undeclared_client_error',
            message: `未宣言の 4xx API レスポンスを検出しました: ${String(response.status)} ${response.method} ${response.url}`,
            method: response.method,
            url: response.url,
            path: pathname,
            status: response.status,
          });
        }
      }

      if (response.via === 'page') {
        if (declared) {
          resetRetryStreak();
        } else {
          const nextKey = `${response.method}\0${response.url}\0${String(response.status)}`;
          if (nextKey === streakKey) {
            streakCount += 1;
          } else {
            streakKey = nextKey;
            streakCount = 1;
            streakReported = false;
          }
          if (streakCount >= RETRY_STORM_THRESHOLD && !streakReported) {
            streakReported = true;
            disqualifications.push({
              kind: 'retry_storm',
              message: `ブラウザからの未宣言 4xx リトライストームを検出しました: ${String(response.status)} ${response.method} ${response.url}`,
              method: response.method,
              url: response.url,
              path: pathname,
              status: response.status,
            });
          }
        }
      }
    } else if (response.via === 'page') {
      resetRetryStreak();
    }

    const responseIds = extractResponseIds(response);
    observations.push({
      method: response.method,
      path: pathname,
      status: response.status,
      via: response.via,
      actor: response.actor,
      declared,
      ...(responseIds === undefined ? {} : { responseIds }),
    });

    const leakFindings = inspectApiResponseLeaks({
      method: response.method,
      url: response.url,
      status: response.status,
      bodyText: response.bodyText,
      actorTenantId: response.actor?.tenant ?? null,
      context: state.leakContext,
    });

    for (const finding of leakFindings) {
      disqualifications.push({
        kind: 'leak_detected',
        leakKind: finding.kind,
        message: finding.message,
        method: finding.method,
        url: finding.url,
        path: pathname,
        status: finding.status,
      });
    }
  }

  for (const tracker of trackers) {
    const { rule, matchedCount } = tracker;
    if ('atLeast' in rule.count) {
      if (matchedCount < rule.count.atLeast) {
        disqualifications.push({
          kind: 'unconsumed_expectation',
          message: `期待レスポンスが消費されませんでした: ${formatRuleDescription(rule)} (actual=${String(matchedCount)})`,
          method: rule.method,
          path: rule.route,
          status: rule.status,
        });
      }
    } else {
      if (matchedCount < rule.count.exactly) {
        disqualifications.push({
          kind: 'unconsumed_expectation',
          message: `期待レスポンスの回数が不足しています: ${formatRuleDescription(rule)} (actual=${String(matchedCount)})`,
          method: rule.method,
          path: rule.route,
          status: rule.status,
        });
      } else if (matchedCount > rule.count.exactly) {
        disqualifications.push({
          kind: 'expectation_overflow',
          message: `期待レスポンスの回数を超過しました: ${formatRuleDescription(rule)} (actual=${String(matchedCount)})`,
          method: rule.method,
          path: rule.route,
          status: rule.status,
        });
      }
    }
  }

  for (const pageError of state.pageErrors) {
    disqualifications.push({
      kind: 'page_error',
      message: pageError,
    });
  }

  const unsuppressedConsoleErrors = filterSuppressedConsoleErrors(
    state.consoleErrors,
    consumedTokens,
  );

  for (const consoleError of unsuppressedConsoleErrors) {
    disqualifications.push({
      kind: 'console_error',
      message: consoleError,
    });
  }

  return {
    consoleErrors: unsuppressedConsoleErrors,
    pageErrors: state.pageErrors,
    serverErrors,
    disqualifications,
    observations,
    disqualified: disqualifications.length > 0,
  };
};

export const createErrorCollector = (options: ErrorCollectorOptions = {}): ErrorCollector => {
  let state = newInitialState(options.leakContext ?? EMPTY_LEAK_DETECTOR_CONTEXT);

  return {
    recordConsoleError: (message, locationUrl) => {
      const record: ConsoleErrorRecord =
        locationUrl !== undefined ? { text: message, locationUrl } : { text: message };
      state = {
        ...state,
        consoleErrors: [...state.consoleErrors, record],
      };
    },

    recordPageError: (error) => {
      state = {
        ...state,
        pageErrors: [...state.pageErrors, newPageErrorMessage(error)],
      };
    },

    recordResponse: (response) => {
      state = {
        ...state,
        responses: [...state.responses, response],
      };
    },

    expectResponse: (ruleInput) => {
      const parsed = ExpectedResponseRuleSchema.safeParse(ruleInput);
      if (!parsed.success) {
        const detail = parsed.error.issues[0]?.message ?? '期待レスポンスの指定が不正です';
        state = {
          ...state,
          ruleViolations: [
            ...state.ruleViolations,
            newRuleViolationMessage(`expectResponse の指定が不正です: ${detail}`),
          ],
        };
        return;
      }
      state = {
        ...state,
        expectedRules: [...state.expectedRules, parsed.data],
      };
    },

    recordRuleViolation: (message) => {
      state = {
        ...state,
        ruleViolations: [...state.ruleViolations, message],
      };
    },

    setLeakTenantContext: (context) => {
      state = {
        ...state,
        leakContext: context,
      };
    },

    report: () => evaluateErrorCollectorReport(state),
  };
};
