export type KeelRouteStaticData<
  TRole extends string = string,
  TFeatureId extends string = string,
  TTitle extends string = string,
  TSeedScenario extends string = string,
> = {
  readonly featureId: TFeatureId;
  readonly title: TTitle;
  readonly allowedRoles: readonly TRole[];
  readonly seedScenario: TSeedScenario;
};
