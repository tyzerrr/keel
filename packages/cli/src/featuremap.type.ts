import { z } from 'zod';

export const TestIdSchema = z.string().min(1).brand<'TestId'>();

export type TestId = z.infer<typeof TestIdSchema>;

export const UiComponentKindSchema = z.string().min(1).brand<'UiComponentKind'>();

export type UiComponentKind = z.infer<typeof UiComponentKindSchema>;

export const UiLabelSchema = z.string().min(1).brand<'UiLabel'>();

export type UiLabel = z.infer<typeof UiLabelSchema>;

export const HttpMethodSchema = z
  .enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE'])
  .brand<'HttpMethod'>();

export type HttpMethod = z.infer<typeof HttpMethodSchema>;

export const ApiPathSchema = z.string().min(1).brand<'ApiPath'>();

export type ApiPath = z.infer<typeof ApiPathSchema>;

export const RoleNameSchema = z.string().min(1).brand<'RoleName'>();

export type RoleName = z.infer<typeof RoleNameSchema>;

export const FeatureKeySchema = z.string().min(1).brand<'FeatureKey'>();

export type FeatureKey = z.infer<typeof FeatureKeySchema>;

export const FeatureIdSchema = z.string().min(1).brand<'FeatureId'>();

export type FeatureId = z.infer<typeof FeatureIdSchema>;

export const FeatureTitleSchema = z.string().min(1).brand<'FeatureTitle'>();

export type FeatureTitle = z.infer<typeof FeatureTitleSchema>;

export const RoutePathSchema = z.string().min(1).brand<'RoutePath'>();

export type RoutePath = z.infer<typeof RoutePathSchema>;

export const SeedScenarioSchema = z.string().min(1).brand<'SeedScenario'>();

export type SeedScenario = z.infer<typeof SeedScenarioSchema>;

export const RelativeFilePathSchema = z.string().min(1).brand<'RelativeFilePath'>();

export type RelativeFilePath = z.infer<typeof RelativeFilePathSchema>;

export const RouteVarNameSchema = z.string().min(1).brand<'RouteVarName'>();

export type RouteVarName = z.infer<typeof RouteVarNameSchema>;

export const FeatureUiElementSchema = z
  .object({
    testId: TestIdSchema,
    kind: UiComponentKindSchema,
    label: UiLabelSchema.optional(),
  })
  .readonly();

export type FeatureUiElement = z.infer<typeof FeatureUiElementSchema>;

export const FeatureApiEndpointSchema = z
  .object({
    method: HttpMethodSchema,
    path: ApiPathSchema,
    roles: z.array(RoleNameSchema).readonly(),
    feature: FeatureKeySchema,
  })
  .readonly();

export type FeatureApiEndpoint = z.infer<typeof FeatureApiEndpointSchema>;

export const FeatureEntrySchema = z
  .object({
    id: FeatureIdSchema,
    title: FeatureTitleSchema,
    route: RoutePathSchema,
    allowedRoles: z.array(RoleNameSchema).readonly(),
    deniedRoles: z.array(RoleNameSchema).readonly(),
    seedScenario: SeedScenarioSchema,
    sourceFile: RelativeFilePathSchema,
    ui: z.array(FeatureUiElementSchema).readonly(),
    apis: z.array(FeatureApiEndpointSchema).readonly(),
  })
  .readonly();

export type FeatureEntry = z.infer<typeof FeatureEntrySchema>;

export const FeatureMapSchema = z
  .object({
    schemaVersion: z.literal(1),
    roles: z.array(RoleNameSchema).readonly(),
    features: z.array(FeatureEntrySchema).readonly(),
    allApis: z.array(FeatureApiEndpointSchema).readonly(),
  })
  .readonly();

export type FeatureMap = z.infer<typeof FeatureMapSchema>;

export const KeelProjectConfigSchema = z
  .object({
    roles: z.array(RoleNameSchema).min(1).readonly().optional(),
  })
  .strict()
  .readonly();

export type KeelProjectConfig = z.infer<typeof KeelProjectConfigSchema>;

export const ExtractedRouteEntrySchema = z
  .object({
    id: FeatureIdSchema,
    title: FeatureTitleSchema,
    route: RoutePathSchema,
    allowedRoles: z.array(RoleNameSchema).readonly(),
    seedScenario: SeedScenarioSchema,
    sourceFile: RelativeFilePathSchema,
    ui: z.array(FeatureUiElementSchema).readonly(),
  })
  .readonly();

export type ExtractedRouteEntry = z.infer<typeof ExtractedRouteEntrySchema>;

export type ExtractedSources = {
  readonly allApis: readonly FeatureApiEndpoint[];
  readonly routeEntries: readonly ExtractedRouteEntry[];
};

export const ApiRouteDefinitionSchema = z
  .object({
    method: HttpMethodSchema,
    path: ApiPathSchema,
  })
  .readonly();

export type ApiRouteDefinition = z.infer<typeof ApiRouteDefinitionSchema>;

export type OpenApiRegistration =
  | {
      readonly kind: 'reference';
      readonly routeVarName: RouteVarName;
      readonly roles: readonly RoleName[];
    }
  | {
      readonly kind: 'inline';
      readonly definition: ApiRouteDefinition;
      readonly roles: readonly RoleName[];
    };
