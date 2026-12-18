import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type {
  KeelRouteStaticData,
  KeelRouteStaticDataForSchema,
  RouteRoleLiteral,
} from './route-static-data.type.js';

const AppRoleSchema = z.enum(['admin', 'accounting', 'viewer']).brand<'AppRole'>();

describe('KeelRouteStaticData', () => {
  it('ブランド付きロールスキーマから静的リテラルの非空タプル型を導出する', () => {
    type Meta = KeelRouteStaticDataForSchema<typeof AppRoleSchema>;
    expectTypeOf<{
      readonly featureId: 'invoice.list';
      readonly title: '請求書一覧';
      readonly allowedRoles: readonly ['admin', 'viewer'];
      readonly seedScenario: 'default';
    }>().toExtend<Meta>();
    expectTypeOf<readonly []>().not.toExtend<Meta['allowedRoles']>();
    expectTypeOf<'guest'>().not.toExtend<Meta['allowedRoles'][number]>();
  });

  it('ワイドな string や空文字を含むロール指定を never に落とす', () => {
    expectTypeOf<RouteRoleLiteral<string>>().toBeNever();
    expectTypeOf<RouteRoleLiteral<'admin' | ''>>().toBeNever();
    expectTypeOf<KeelRouteStaticData<string>['allowedRoles'][number]>().toBeNever();
  });

  it('空文字の featureId・title・seedScenario を never に落とす', () => {
    expectTypeOf<KeelRouteStaticData<'admin', ''>['featureId']>().toBeNever();
    expectTypeOf<KeelRouteStaticData<'admin', 'f', ''>['title']>().toBeNever();
    expectTypeOf<KeelRouteStaticData<'admin', 'f', 't', ''>['seedScenario']>().toBeNever();
  });
});
