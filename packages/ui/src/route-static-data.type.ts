import type { z } from 'zod';

export type RouteRoleLiteral<TRole extends string> = string extends TRole
  ? never
  : '' extends TRole
    ? never
    : TRole;

export type KeelRouteStaticData<
  TRole extends string,
  TFeatureId extends string = string,
  TTitle extends string = string,
  TSeedScenario extends string = string,
> = {
  readonly featureId: TFeatureId;
  readonly title: TTitle;
  readonly allowedRoles: readonly [RouteRoleLiteral<TRole>, ...RouteRoleLiteral<TRole>[]];
  readonly seedScenario: TSeedScenario;
};

export type KeelRouteStaticDataForSchema<
  TRoleSchema extends z.ZodType<string, z.ZodTypeDef, string>,
> = KeelRouteStaticData<z.input<TRoleSchema>>;
