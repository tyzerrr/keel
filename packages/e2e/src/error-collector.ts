import { validate, type InvalidArgumentError } from '@keel/runtime';
import type { Result } from 'neverthrow';
import {
  ConsoleErrorMessageSchema,
  ObservedResponseSchema,
  PageErrorMessageSchema,
  ServerErrorAllowanceSchema,
  ServerErrorMessageSchema,
  type ConsoleErrorMessage,
  type ErrorCollector,
  type ErrorCollectorReport,
  type ObservedResponse,
  type PageErrorMessage,
  type ServerErrorAllowance,
  type ServerErrorMessage,
} from './error-collector.type.js';

const ZERO_SERVER_ERROR_ALLOWANCE: ServerErrorAllowance = ServerErrorAllowanceSchema.parse(0);

export const DEFAULT_SERVER_ERROR_ALLOWANCE: ServerErrorAllowance =
  ServerErrorAllowanceSchema.parse(1);

export const newConsoleErrorMessage = (text: string): ConsoleErrorMessage =>
  ConsoleErrorMessageSchema.parse(text);

export const parseServerErrorAllowance = (
  value: unknown,
): Result<ServerErrorAllowance, InvalidArgumentError> =>
  validate(ServerErrorAllowanceSchema, value);

export const parseObservedResponse = (
  input: unknown,
): Result<ObservedResponse, InvalidArgumentError> => validate(ObservedResponseSchema, input);

export const createErrorCollector = (): ErrorCollector => {
  const consoleErrors: ConsoleErrorMessage[] = [];
  const pageErrors: PageErrorMessage[] = [];
  const serverErrors: ServerErrorMessage[] = [];
  let allowedServerErrorCount: ServerErrorAllowance = ZERO_SERVER_ERROR_ALLOWANCE;

  return {
    recordConsoleError: (message) => {
      consoleErrors.push(message);
    },

    recordPageError: (error) => {
      pageErrors.push(PageErrorMessageSchema.parse(`${error.name}: ${error.message}`));
    },

    recordResponse: (response) => {
      if (response.status >= 500) {
        serverErrors.push(
          ServerErrorMessageSchema.parse(`${response.status} ${response.method} ${response.url}`),
        );
      }
    },

    allowServerErrors: (count = DEFAULT_SERVER_ERROR_ALLOWANCE) => {
      allowedServerErrorCount = ServerErrorAllowanceSchema.parse(
        Math.min(Number.MAX_SAFE_INTEGER, allowedServerErrorCount + count),
      );
    },

    report: (): ErrorCollectorReport => {
      const consoleSnapshot = [...consoleErrors];
      const pageSnapshot = [...pageErrors];
      const serverSnapshot = [...serverErrors];
      return {
        consoleErrors: consoleSnapshot,
        pageErrors: pageSnapshot,
        serverErrors: serverSnapshot,
        allowedServerErrorCount,
        disqualified:
          consoleSnapshot.length > 0 ||
          pageSnapshot.length > 0 ||
          serverSnapshot.length > allowedServerErrorCount,
      };
    },
  };
};
