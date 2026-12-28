import { IDEMPOTENCY_KEY_HEADER, type IdempotencyKey } from '@keel/runtime/idempotency';
import { err, ok, Result, ResultAsync } from 'neverthrow';
import { newNetworkError, parseApiResponse, parseNoContentResponse } from './api-error.ts';
import type { ApiError, NotSentApiError } from './api-error.type.ts';
import {
  API_MUTATION_REQUEST,
  type ApiGetRequest,
  type ApiMutationContent,
  type ApiMutationDefinition,
  type ApiMutationMethod,
  type ApiMutationRequest,
  type ApiPath,
  type ApiPathParamValue,
  type ApiQueryParams,
  type ApiRequestContent,
  type ApiResponseData,
  type ApiResponseDeclaration,
  type ApiResponseReader,
  type JsonValue,
} from './api-request.type.ts';

const newInvalidRequestError = (): NotSentApiError => ({
  kind: 'NotSent',
  reason: 'InvalidRequest',
});

const PATH_PARAM_PATTERN = /\{([^{}]*)\}/g;

const PATH_CHANGING_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

const encodeSegment = Result.fromThrowable(
  (segment: string): string => encodeURIComponent(segment),
  newInvalidRequestError,
);

const newPathSegment = (value: ApiPathParamValue | undefined): Result<string, NotSentApiError> => {
  const segment = String(value ?? '');
  return PATH_CHANGING_SEGMENTS.has(segment)
    ? err(newInvalidRequestError())
    : encodeSegment(segment);
};

const newRequestPath = ({
  path,
  params = {},
}: Pick<ApiRequestContent<unknown>, 'path' | 'params'>): Result<string, NotSentApiError> => {
  const names = [...path.matchAll(PATH_PARAM_PATTERN)].map(([, name = '']) => name);
  const isMalformed = /[{}]/.test(path.replaceAll(/\{[^{}]+\}/g, ''));
  const encoded = isMalformed
    ? [newPathSegment(undefined)]
    : names.map((name) => newPathSegment(params[name]));
  return Result.combine(encoded).map((segments) =>
    segments.reduce(
      (built, segment, index) => built.replace(`{${names[index]}}`, () => segment),
      path,
    ),
  );
};

const newQueryString = (query: ApiQueryParams): string => {
  const pairs = Object.entries(query).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().map((item) => [name, String(item)]),
  );
  return pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`;
};

const newRequestUrl = (content: ApiRequestContent<unknown>): Result<string, NotSentApiError> =>
  newRequestPath(content).map((path) => `${path}${newQueryString(content.query ?? {})}`);

const sortByName = <TValue>(
  record: Readonly<Record<string, TValue>>,
): Readonly<Record<string, TValue>> =>
  Object.fromEntries(Object.entries(record).toSorted(([left], [right]) => (left < right ? -1 : 1)));

const sortJsonNames = (_name: string, value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? sortByName({ ...value })
    : value;

const encodeJson = Result.fromThrowable(
  (body: JsonValue): string => JSON.stringify(body, sortJsonNames),
  newInvalidRequestError,
);

const newRequestBody = (
  body: JsonValue | undefined,
): Result<string | undefined, NotSentApiError> =>
  body === undefined ? ok(body) : encodeJson(body);

function newResponseReader<TResponse extends ApiResponseDeclaration>(
  declaration: TResponse,
): ApiResponseReader<ApiResponseData<TResponse>>;
function newResponseReader(declaration: ApiResponseDeclaration): ApiResponseReader<unknown> {
  return declaration === 'noContent'
    ? parseNoContentResponse
    : (response) => parseApiResponse(response, declaration);
}

const sendApiRequest = <TData>(
  content: ApiRequestContent<TData>,
  headers: Readonly<Record<string, string>> = {},
): ResultAsync<TData, ApiError> =>
  Result.combine([newRequestUrl(content), newRequestBody(content.body)]).asyncAndThen(
    ([url, body]) =>
      ResultAsync.fromPromise(
        fetch(url, {
          method: content.method,
          headers:
            body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
          body,
          credentials: 'same-origin',
        }),
        newNetworkError,
      ).andThen(content.read),
  );

export const apiGet = <
  const TPath extends ApiPath,
  const TResponse extends ApiResponseDeclaration,
>({
  path,
  params,
  query,
  schema,
}: ApiGetRequest<TPath, TResponse>): ResultAsync<ApiResponseData<TResponse>, ApiError> =>
  sendApiRequest({ method: 'GET', path, params, query, read: newResponseReader(schema) });

export const apiMutation = <
  const TPath extends ApiPath,
  const TResponse extends ApiResponseDeclaration,
  const TMethod extends ApiMutationMethod,
>({
  method,
  path,
  params,
  query = {},
  body,
  schema,
}: ApiMutationDefinition<TPath, TResponse, TMethod>): ApiMutationRequest<
  ApiResponseData<TResponse>,
  TMethod
> => ({
  [API_MUTATION_REQUEST]: {
    method,
    path,
    params,
    query: sortByName(query),
    body,
    read: newResponseReader(schema),
  },
});

export const sendApiMutation = <TData>(
  { [API_MUTATION_REQUEST]: content }: ApiMutationRequest<TData, ApiMutationMethod>,
  idempotencyKey: IdempotencyKey,
): ResultAsync<TData, ApiError> =>
  sendApiRequest(content, { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey });

export const readApiMutationContent = <TData>({
  [API_MUTATION_REQUEST]: content,
}: ApiMutationRequest<TData, ApiMutationMethod>): ApiMutationContent | null =>
  Result.combine([newRequestUrl(content), newRequestBody(content.body)]).match(
    ([url, body]) => JSON.stringify([content.method, url, body]),
    () => null,
  );
