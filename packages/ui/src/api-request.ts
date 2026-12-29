import { err, Result, ResultAsync } from 'neverthrow';
import { newNetworkError, parseApiResponse } from './api-error.ts';
import type { ApiError, NetworkApiError } from './api-error.type.ts';
import type {
  ApiGetRequest,
  ApiPath,
  ApiPathParamValue,
  ApiQueryParams,
  ApiRequestContent,
} from './api-request.type.ts';

const PATH_PARAM_PATTERN = /\{([^{}]*)\}/g;

const PATH_CHANGING_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

const encodeSegment = Result.fromThrowable(
  (segment: string): string => encodeURIComponent(segment),
  newNetworkError,
);

const newPathSegment = (value: ApiPathParamValue | undefined): Result<string, NetworkApiError> => {
  const segment = String(value ?? '');
  return PATH_CHANGING_SEGMENTS.has(segment) ? err(newNetworkError()) : encodeSegment(segment);
};

const newRequestPath = ({
  path,
  params = {},
}: Pick<ApiRequestContent<unknown>, 'path' | 'params'>): Result<string, NetworkApiError> => {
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

const newRequestUrl = (content: ApiRequestContent<unknown>): Result<string, NetworkApiError> =>
  newRequestPath(content).map((path) => `${path}${newQueryString(content.query ?? {})}`);

const sendApiRequest = <TData>(content: ApiRequestContent<TData>): ResultAsync<TData, ApiError> =>
  newRequestUrl(content).asyncAndThen((url) =>
    ResultAsync.fromPromise(
      fetch(url, { method: content.method, credentials: 'same-origin' }),
      newNetworkError,
    ).andThen((response) => parseApiResponse(response, content.schema)),
  );

export const apiGet = <const TPath extends ApiPath, TData>({
  path,
  params,
  query,
  schema,
}: ApiGetRequest<TPath, TData>): ResultAsync<TData, ApiError> =>
  sendApiRequest({ method: 'GET', path, params, query, schema });
