import { validate, type InvalidArgumentError } from '@keel/runtime';
import { Result } from 'neverthrow';
import { z } from 'zod';
import {
  MAX_TOTAL_SERVER_ERROR_ALLOWANCE,
  ConsoleErrorMessageSchema,
  ErrorLikeSchema,
  ObservedResponseSchema,
  PageErrorMessageSchema,
  ServerErrorAllowanceRuleSchema,
  ServerErrorMessageSchema,
  type ConsoleErrorMessage,
  type ErrorCollector,
  type ErrorCollectorReport,
  type ErrorCollectorState,
  type ObservedResponse,
  type PageErrorMessage,
  type ServerErrorAllowanceRule,
  type ServerErrorClassification,
  type ServerErrorMessage,
} from './error-collector.type.js';

const UNSERIALIZABLE_PAGE_ERROR = '[unserializable page error]';

const INITIAL_STATE: ErrorCollectorState = {
  consoleErrors: [],
  pageErrors: [],
  serverResponses: [],
  allowanceRules: [],
};

export const newConsoleErrorMessage = (text: string): ConsoleErrorMessage =>
  ConsoleErrorMessageSchema.parse(text);

export const parseServerErrorAllowanceRule = (
  input: unknown,
): Result<ServerErrorAllowanceRule, InvalidArgumentError> =>
  validate(ServerErrorAllowanceRuleSchema, input);

export const parseObservedResponse = (
  input: unknown,
): Result<ObservedResponse, InvalidArgumentError> => validate(ObservedResponseSchema, input);

const stringifyAsJson = Result.fromThrowable(
  (value: unknown): string => JSON.stringify(value) ?? String(value),
  () => UNSERIALIZABLE_PAGE_ERROR,
);

const stringifyAsPrimitive = Result.fromThrowable(
  (value: unknown): string => String(value),
  () => UNSERIALIZABLE_PAGE_ERROR,
);

const describeUnknownPageError = (error: unknown): string => {
  const asString = z.string().safeParse(error);
  return asString.success
    ? asString.data
    : stringifyAsJson(error)
        .orElse(() => stringifyAsPrimitive(error))
        .match(
          (text) => text,
          (fallback) => fallback,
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

const isServerError = (response: ObservedResponse): boolean => response.status >= 500;

const matchesPathPrefix = (url: string, prefix: string): boolean => {
  const pathname = URL.parse(url)?.pathname;
  return pathname !== undefined && (pathname === prefix || pathname.startsWith(`${prefix}/`));
};

const matchesAllowance = (
  response: ObservedResponse,
  rule: ServerErrorAllowanceRule,
): boolean =>
  matchesPathPrefix(response.url, rule.pathPrefix) &&
  (rule.method === undefined || rule.method === response.method);

const compareSpecificity = (
  left: ServerErrorAllowanceRule,
  right: ServerErrorAllowanceRule,
): number =>
  right.pathPrefix.length - left.pathPrefix.length ||
  Number(right.method !== undefined) - Number(left.method !== undefined);

const expandAllowanceSlots = (
  rules: readonly ServerErrorAllowanceRule[],
): readonly ServerErrorAllowanceRule[] =>
  [...rules]
    .sort(compareSpecificity)
    .flatMap((rule) => Array.from({ length: rule.count }, () => rule));

const totalAllowance = (rules: readonly ServerErrorAllowanceRule[]): number =>
  rules.reduce((sum, rule) => sum + rule.count, 0);

const classifyServerError = (
  classification: ServerErrorClassification,
  response: ObservedResponse,
): ServerErrorClassification => {
  const message = newServerErrorMessage(response);
  const slotIndex = classification.remainingAllowances.findIndex((rule) =>
    matchesAllowance(response, rule),
  );
  return slotIndex === -1
    ? { ...classification, serverErrors: [...classification.serverErrors, message] }
    : {
        remainingAllowances: classification.remainingAllowances.filter(
          (_, index) => index !== slotIndex,
        ),
        allowedServerErrors: [...classification.allowedServerErrors, message],
        serverErrors: classification.serverErrors,
      };
};

export const evaluateErrorCollectorReport = (
  state: ErrorCollectorState,
): ErrorCollectorReport => {
  const { allowedServerErrors, serverErrors } = state.serverResponses.reduce(
    classifyServerError,
    {
      remainingAllowances: expandAllowanceSlots(state.allowanceRules),
      allowedServerErrors: [],
      serverErrors: [],
    },
  );
  const allowanceOverflow =
    totalAllowance(state.allowanceRules) > MAX_TOTAL_SERVER_ERROR_ALLOWANCE;
  return {
    consoleErrors: state.consoleErrors,
    pageErrors: state.pageErrors,
    serverErrors,
    allowedServerErrors,
    allowanceOverflow,
    disqualified:
      allowanceOverflow ||
      state.consoleErrors.length > 0 ||
      state.pageErrors.length > 0 ||
      serverErrors.length > 0,
  };
};

const appendConsoleError = (
  state: ErrorCollectorState,
  message: ConsoleErrorMessage,
): ErrorCollectorState => ({ ...state, consoleErrors: [...state.consoleErrors, message] });

const appendPageError = (state: ErrorCollectorState, error: unknown): ErrorCollectorState => ({
  ...state,
  pageErrors: [...state.pageErrors, newPageErrorMessage(error)],
});

const appendResponse = (
  state: ErrorCollectorState,
  response: ObservedResponse,
): ErrorCollectorState =>
  isServerError(response)
    ? { ...state, serverResponses: [...state.serverResponses, response] }
    : state;

const appendAllowanceRule = (
  state: ErrorCollectorState,
  rule: ServerErrorAllowanceRule,
): ErrorCollectorState => ({ ...state, allowanceRules: [...state.allowanceRules, rule] });

export const createErrorCollector = (): ErrorCollector => {
  let state = INITIAL_STATE;

  return {
    recordConsoleError: (message) => {
      state = appendConsoleError(state, message);
    },

    recordPageError: (error) => {
      state = appendPageError(state, error);
    },

    recordResponse: (response) => {
      state = appendResponse(state, response);
    },

    allowServerErrors: (rule) => {
      state = appendAllowanceRule(state, rule);
    },

    report: () => evaluateErrorCollectorReport(state),
  };
};
