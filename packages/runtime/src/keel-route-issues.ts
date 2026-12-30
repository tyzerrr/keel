import { z } from 'zod';
import { isKeelDefinition } from './keel-route.ts';
import type { RegisteredRoute, RouteFinding, RouteIssue, RouteLabel } from './keel-route.type.ts';
import { listResponseFindings } from './keel-route-response.ts';
import { listInputKinds, readSchemaDef, readSchemaKind } from './keel-route-schema.ts';
import { RecordIdValueSchema } from './record-id.type.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const PARAM_SEGMENT_PATTERN = /^\{([\w-]+)\}$/;

const RESERVED_SEGMENT_PATTERN = /[{}:*?#]/;

const PATH_REMEDY = 'path の {名前} と params のキーを一致させてください';

const SEGMENT_REMEDY =
  "path は、固定の文字列か {名前} だけを '/' で区切って書いてください（:名前・*・{名前}.csv は使えません）";

const PARAM_REMEDY = 'newRecordIdSchema(テーブル名) か z.enum で検証してください';

const QUERY_REMEDY = 'z.lazy と z.intersection を使わずに書いてください';

const DUPLICATE_REMEDY = 'どちらかを消すか、メソッドかパスを変えてください';

const FORGED_REMEDY = 'ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください';

const AMBIGUOUS_QUERY_KINDS: readonly string[] = [Kind.ZodLazy, Kind.ZodIntersection];

const newRouteLabel = ({ method, path }: RegisteredRoute): RouteLabel => `${method} ${path}`;

const newRouteKey = ({ method, path }: RegisteredRoute): string =>
  `${method} ${path.replaceAll(/\{[^/]*\}/g, '{}')}`;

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

const BrandDefSchema = z.object({ typeName: z.literal(Kind.ZodBranded), type: z.unknown() });

const isRecordIdSchema = (schema: unknown): boolean => {
  if (schema === RecordIdValueSchema) {
    return true;
  }
  const brand = BrandDefSchema.safeParse(readSchemaDef(schema));
  return brand.success && isRecordIdSchema(brand.data.type);
};

const listParamFindings = (params: z.AnyZodObject | undefined): readonly RouteFinding[] =>
  newFindings(
    PARAM_REMEDY,
    Object.entries(params?.shape ?? {})
      .filter(([, schema]) => !isRecordIdSchema(schema) && readSchemaKind(schema) !== Kind.ZodEnum)
      .map(
        ([key, schema]) =>
          `params の ${key} は、ID のスキーマでも z.enum でもありません (${readSchemaKind(schema)})`,
      ),
  );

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
  ...listParamFindings(definition.request.params),
  ...listQueryFindings(definition.request.query),
  ...(definition.response.status === 200 ? listResponseFindings(definition.response.schema) : []),
];

const listDuplicateFindings = (
  route: RegisteredRoute,
  index: number,
  routes: readonly RegisteredRoute[],
): readonly RouteFinding[] => {
  const key = newRouteKey(route);
  const firstIndex = routes.findIndex((other) => newRouteKey(other) === key);
  const first = routes[firstIndex];
  const sameRoutes = routes.filter((other) => newRouteKey(other) === key);
  return first === undefined ||
    firstIndex === index ||
    sameRoutes.every(({ definition }) => definition === undefined)
    ? []
    : newFindings(DUPLICATE_REMEDY, [`先に登録した ${newRouteLabel(first)} と重複しています`]);
};

export const listRouteIssues = (routes: readonly RegisteredRoute[]): readonly RouteIssue[] =>
  routes.flatMap((route, index) =>
    [
      ...listDuplicateFindings(route, index, routes),
      ...(route.definition === undefined
        ? []
        : listDefinitionFindings(route.path, route.definition)),
    ].map((finding): RouteIssue => ({ route: newRouteLabel(route), ...finding })),
  );
