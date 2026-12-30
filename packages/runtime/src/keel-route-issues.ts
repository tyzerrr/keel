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

const OVERLAP_REMEDY = 'どちらを優先するか決められないので、パスを変えてください';

const LEGACY_ORDER_REMEDY =
  'app.openapi のルートは routes の後に登録されます。keelRoute に移して先に登録するか、パスを変えてください';

const FORGED_REMEDY = 'ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください';

const FORGED_MUTATION_REMEDY = 'ルートを複製・変更せず、keelMutationRoute で定義し直してください';

const LEGACY_MUTATION_ORDER_REMEDY =
  'app.openapi のルートは routes の後に登録されます。keelMutationRoute に移して先に登録するか、パスを変えてください';

const isReadMethod = (method: string): boolean => method.toUpperCase() === 'GET';

const AMBIGUOUS_QUERY_KINDS: readonly string[] = [Kind.ZodLazy, Kind.ZodIntersection];

const isParamSegment = (segment: string): boolean => PARAM_SEGMENT_PATTERN.test(segment);

const matchesSegment = (pattern: string, segment: string): boolean =>
  pattern === segment || (isParamSegment(pattern) && segment !== '');

const newSpecificityKey = (path: string): string =>
  path
    .split('/')
    .map((segment) => (isParamSegment(segment) ? '1' : '0'))
    .join('');

const countFixedSegments = (path: string): number =>
  path.split('/').filter((segment) => !isParamSegment(segment)).length;

export const sortRoutesBySpecificity = <TRoute extends Pick<RegisteredRoute, 'path'>>(
  routes: readonly TRoute[],
): readonly TRoute[] =>
  routes.toSorted(
    (left, right) =>
      countFixedSegments(right.path) - countFixedSegments(left.path) ||
      newSpecificityKey(left.path).localeCompare(newSpecificityKey(right.path)),
  );

const isMalformedSegment = (segment: string): boolean =>
  RESERVED_SEGMENT_PATTERN.test(segment) && !isParamSegment(segment);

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
  const malformed = segments.filter(isMalformedSegment);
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

const listForgedFindings = (method: string, definition: object): readonly RouteFinding[] => {
  if (isKeelDefinition(definition)) {
    return [];
  }
  return isReadMethod(method)
    ? newFindings(FORGED_REMEDY, ['keelRoute・keelPublicRoute が作った定義ではありません'])
    : newFindings(FORGED_MUTATION_REMEDY, ['keelMutationRoute が作った定義ではありません']);
};

const listDefinitionFindings = (
  { method, path }: RegisteredRoute,
  definition: NonNullable<RegisteredRoute['definition']>,
): readonly RouteFinding[] => [
  ...listForgedFindings(method, definition),
  ...listPathFindings(path, definition.request.params),
  ...listParamFindings(definition.request.params),
  ...listQueryFindings(definition.request.query),
  ...(definition.response.status === 204 ? [] : listResponseFindings(definition.response.schema)),
];

const listDuplicateFindings = (
  route: RegisteredRoute,
  index: number,
  routes: readonly RegisteredRoute[],
): readonly RouteFinding[] => {
  const key = newRouteKey(route);
  const firstIndex = routes.findIndex((other) => newRouteKey(other) === key);
  const first = routes[firstIndex];
  return first === undefined ||
    firstIndex === index ||
    routes.every((other) => newRouteKey(other) !== key || other.definition === undefined)
    ? []
    : newFindings(DUPLICATE_REMEDY, [`先に登録した ${newRouteLabel(first)} と重複しています`]);
};

const newShadowFindings = (
  earlier: RegisteredRoute,
  later: RegisteredRoute,
): readonly RouteFinding[] => {
  const earlierSegments = earlier.path.split('/');
  const laterSegments = later.path.split('/');
  if (
    earlier.method !== later.method ||
    earlierSegments.length !== laterSegments.length ||
    [...earlierSegments, ...laterSegments].some(isMalformedSegment)
  ) {
    return [];
  }
  const pairs = laterSegments.map((segment, index) => {
    const other = earlierSegments[index] ?? segment;
    return {
      sharedSegment: [segment, other].find((candidate) => !isParamSegment(candidate)) ?? segment,
      overlaps: matchesSegment(other, segment) || matchesSegment(segment, other),
      paramFirst: isParamSegment(other) && !isParamSegment(segment),
      fixedFirst: isParamSegment(segment) && !isParamSegment(other),
    };
  });
  if (!pairs.every(({ overlaps }) => overlaps) || !pairs.some(({ paramFirst }) => paramFirst)) {
    return [];
  }
  const sharedPath = pairs.map(({ sharedSegment }) => sharedSegment).join('/');
  if (pairs.some(({ fixedFirst }) => fixedFirst)) {
    return newFindings(OVERLAP_REMEDY, [
      `${later.method} ${sharedPath} への要求が、先に登録した ${newRouteLabel(earlier)} にも届きます`,
    ]);
  }
  if (earlier.definition !== undefined && later.definition !== undefined) {
    return [];
  }
  const orderRemedy =
    later.definition === undefined
      ? isReadMethod(later.method)
        ? LEGACY_ORDER_REMEDY
        : LEGACY_MUTATION_ORDER_REMEDY
      : `${newRouteLabel(later)} を ${newRouteLabel(earlier)} より先に登録するか、パスを変えてください`;
  return newFindings(orderRemedy, [
    `${later.method} ${sharedPath} への要求が、先に登録した ${newRouteLabel(earlier)} に届きます`,
  ]);
};

const listShadowFindings = (
  route: RegisteredRoute,
  earlierRoutes: readonly RegisteredRoute[],
): readonly RouteFinding[] =>
  earlierRoutes
    .filter(({ definition }) => definition !== undefined || route.definition !== undefined)
    .flatMap((earlier) => newShadowFindings(earlier, route));

export const listRouteIssues = (routes: readonly RegisteredRoute[]): readonly RouteIssue[] =>
  routes.flatMap((route, index) =>
    [
      ...listDuplicateFindings(route, index, routes),
      ...listShadowFindings(route, routes.slice(0, index)),
      ...(route.definition === undefined ? [] : listDefinitionFindings(route, route.definition)),
    ].map((finding): RouteIssue => ({ route: newRouteLabel(route), ...finding })),
  );
