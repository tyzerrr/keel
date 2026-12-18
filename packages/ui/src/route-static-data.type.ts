import type { z } from 'zod';

export type RouteRoleLiteral<TRole extends string> = string extends TRole
  ? never
  : '' extends TRole
    ? never
    : TRole;

export type NonEmptyRouteText<TText extends string> = TText extends '' ? never : TText;

export type KeelRouteStaticData<
  TRole extends string,
  TFeatureId extends string = string,
  TTitle extends string = string,
  TSeedScenario extends string = string,
> = {
  readonly featureId: NonEmptyRouteText<TFeatureId>;
  readonly title: NonEmptyRouteText<TTitle>;
  readonly allowedRoles: readonly [RouteRoleLiteral<TRole>, ...RouteRoleLiteral<TRole>[]];
  readonly seedScenario: NonEmptyRouteText<TSeedScenario>;
};

export type KeelRouteStaticDataForSchema<
  TRoleSchema extends z.ZodType<string, z.ZodTypeDef, string>,
> = KeelRouteStaticData<z.input<TRoleSchema>>;
