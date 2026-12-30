import { z } from 'zod';
import { isKeelDefinition } from './keel-route.ts';
import type { RegisteredRoute, RouteFinding, RouteIssue } from './keel-route.type.ts';
import { listInputKinds } from './keel-route-schema.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const PARAM_SEGMENT_PATTERN = /^\{([\w-]+)\}$/;

const RESERVED_SEGMENT_PATTERN = /[{}:*?#]/;

const PATH_REMEDY = 'path の {名前} と params のキーを一致させてください';

const SEGMENT_REMEDY =
  "path は、固定の文字列か {名前} だけを '/' で区切って書いてください（:名前・*・{名前}.csv は使えません）";

const QUERY_REMEDY = 'z.lazy と z.intersection を使わずに書いてください';

const FORGED_REMEDY = 'ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください';

const AMBIGUOUS_QUERY_KINDS: readonly string[] = [Kind.ZodLazy, Kind.ZodIntersection];

const newFindings = (remedy: string, problems: readonly string[]): readonly RouteFinding[] =>
  problems.map((problem) => ({ problem, remedy }));

const listPathFindings = (
  path: string,
  params: z.AnyZodObject | undefined,
): readonly RouteFinding[] => {
  const segments = path.split('/');
  const malformed = segments.filter(
    (segment) => RESERVED_SEGMENT_PATTERN.test(segment) && !PARAM_SEGMENT_PATTERN.test(segment),
  );
  const names = segments.flatMap((segment) => PARAM_SEGMENT_PATTERN.exec(segment)?.[1] ?? []);
  const uniqueNames = [...new Set(names)];
  const keys = Object.keys(params?.shape ?? {});
  return [
    ...newFindings(
      SEGMENT_REMEDY,
      malformed.map((segment) => `path の '${segment}' は書けない形です`),
    ),
    ...newFindings(PATH_REMEDY, [
      ...uniqueNames
        .filter((name) => names.indexOf(name) !== names.lastIndexOf(name))
        .map((name) => `path に {${name}} が 2 回以上あります`),
      ...uniqueNames
        .filter((name) => !keys.includes(name))
        .map((name) => `path の {${name}} が params にありません`),
      ...keys
        .filter((key) => !names.includes(key))
        .map((key) => `params の ${key} が path にありません`),
    ]),
  ];
};

const listQueryFindings = (query: z.AnyZodObject | undefined): readonly RouteFinding[] =>
  newFindings(
    QUERY_REMEDY,
    Object.entries(query?.shape ?? {}).flatMap(([key, schema]) =>
      listInputKinds(schema)
        .filter((kind) => AMBIGUOUS_QUERY_KINDS.includes(kind))
        .map((kind) => `query の ${key} は、配列かどうかを判定できない ${kind} を含みます`),
    ),
  );

const listDefinitionFindings = (
  path: string,
  definition: NonNullable<RegisteredRoute['definition']>,
): readonly RouteFinding[] => [
  ...newFindings(
    FORGED_REMEDY,
    isKeelDefinition(definition) ? [] : ['keelRoute・keelPublicRoute が作った定義ではありません'],
  ),
  ...listPathFindings(path, definition.request.params),
  ...listQueryFindings(definition.request.query),
];

export const listRouteIssues = (routes: readonly RegisteredRoute[]): readonly RouteIssue[] =>
  routes.flatMap(({ method, path, definition }) =>
    (definition === undefined ? [] : listDefinitionFindings(path, definition)).map(
      (finding): RouteIssue => ({ route: `${method} ${path}`, ...finding }),
    ),
  );
