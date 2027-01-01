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

export const PortSchema = z.number().int().min(1).max(65_535).brand<'Port'>();

export type Port = z.infer<typeof PortSchema>;

export const DiagnosticReasonSchema = z.string().min(1).brand<'DiagnosticReason'>();

export type DiagnosticReason = z.infer<typeof DiagnosticReasonSchema>;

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

export const FeatureApiCallKindSchema = z.enum(['query', 'mutation']);

export type FeatureApiCallKind = z.infer<typeof FeatureApiCallKindSchema>;

export const FeatureApiCallSchema = z
  .object({
    method: HttpMethodSchema,
    path: ApiPathSchema,
    kind: FeatureApiCallKindSchema,
  })
  .readonly();

export type FeatureApiCall = z.infer<typeof FeatureApiCallSchema>;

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
    calls: z.array(FeatureApiCallSchema).readonly().default([]),
  })
  .readonly();

export type FeatureEntry = z.infer<typeof FeatureEntrySchema>;

export const FeatureAuthMissingDiagnosticSchema = z
  .object({
    method: HttpMethodSchema,
    path: ApiPathSchema,
    feature: FeatureKeySchema,
    sourceFile: RelativeFilePathSchema,
  })
  .readonly();

export type FeatureAuthMissingDiagnostic = z.infer<typeof FeatureAuthMissingDiagnosticSchema>;

export const FeatureMissingSeedScenarioDiagnosticSchema = z
  .object({
    featureId: FeatureIdSchema,
    seedScenario: SeedScenarioSchema,
    sourceFile: RelativeFilePathSchema,
  })
  .readonly();

export type FeatureMissingSeedScenarioDiagnostic = z.infer<
  typeof FeatureMissingSeedScenarioDiagnosticSchema
>;

export const FeatureUnmappedRouteDiagnosticSchema = z
  .object({
    sourceFile: RelativeFilePathSchema,
    reason: DiagnosticReasonSchema,
  })
  .readonly();

export type FeatureUnmappedRouteDiagnostic = z.infer<typeof FeatureUnmappedRouteDiagnosticSchema>;

export const FeatureMapDiagnosticsSchema = z
  .object({
    authMissing: z.array(FeatureAuthMissingDiagnosticSchema).readonly(),
    missingSeedScenarios: z.array(FeatureMissingSeedScenarioDiagnosticSchema).readonly(),
    unmapped: z.array(FeatureUnmappedRouteDiagnosticSchema).readonly(),
  })
  .readonly();

export type FeatureMapDiagnostics = z.infer<typeof FeatureMapDiagnosticsSchema>;

export const FeatureShellSchema = z
  .object({
    sourceFile: RelativeFilePathSchema,
    ui: z.array(FeatureUiElementSchema).readonly(),
    calls: z.array(FeatureApiCallSchema).readonly().default([]),
  })
  .strict()
  .readonly();

export type FeatureShell = z.infer<typeof FeatureShellSchema>;

export const FeatureMapSchema = z
  .object({
    schemaVersion: z.literal(1),
    roles: z.array(RoleNameSchema).readonly(),
    shell: FeatureShellSchema.nullable(),
    features: z.array(FeatureEntrySchema).readonly(),
    allApis: z.array(FeatureApiEndpointSchema).readonly(),
    diagnostics: FeatureMapDiagnosticsSchema,
  })
  .readonly();

export type FeatureMap = z.infer<typeof FeatureMapSchema>;

export const AppNameSchema = z.enum(['api', 'web'], {
  message: 'apps に書けるのは api と web だけです（パスは書けません）',
});

export type AppName = z.infer<typeof AppNameSchema>;

export const KeelProjectConfigSchema = z
  .object({
    roles: z.array(RoleNameSchema).min(1).readonly().optional(),
    apps: z
      .array(AppNameSchema, { message: 'apps は ["api"] のような一覧で書いてください' })
      .min(1, { message: 'apps には api か web を 1 つ以上書いてください' })
      .refine((apps) => new Set(apps).size === apps.length, {
        message: 'apps に同じ名前を 2 回書けません',
      })
      .readonly()
      .optional(),
    qa: z
      .object({
        backend: z.enum(['docker', 'nix']).optional(),
        apiPort: PortSchema.optional(),
        webPort: PortSchema.optional(),
        publicEvidence: z
          .enum(['text'], { message: 'qa.publicEvidence に書ける値は "text" だけです' })
          .optional(),
      })
      .strict()
      .readonly()
      .optional(),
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
    calls: z.array(FeatureApiCallSchema).readonly(),
  })
  .readonly();

export type ExtractedRouteEntry = z.infer<typeof ExtractedRouteEntrySchema>;

export type ExtractedSources = {
  readonly allApis: readonly FeatureApiEndpoint[];
  readonly routeEntries: readonly ExtractedRouteEntry[];
};

export type ApiExtraction = {
  readonly allApis: readonly FeatureApiEndpoint[];
  readonly authMissing: readonly FeatureAuthMissingDiagnostic[];
};

export type ApiEndpointRecord = {
  readonly endpoint: FeatureApiEndpoint;
  readonly isPublic: boolean;
};

export type RouteExtraction = {
  readonly shell: FeatureShell | null;
  readonly routeEntries: readonly ExtractedRouteEntry[];
  readonly unmapped: readonly FeatureUnmappedRouteDiagnostic[];
};

export type RouteCallOutcome =
  | { readonly kind: 'mapped'; readonly entry: ExtractedRouteEntry }
  | { readonly kind: 'unmapped'; readonly diagnostic: FeatureUnmappedRouteDiagnostic };

export type SeedScenarioRegistryScan =
  | { readonly kind: 'absent' }
  | { readonly kind: 'registered'; readonly names: readonly SeedScenario[] };

export type ExtractedFeatureSources = ApiExtraction &
  RouteExtraction & {
    readonly seedScenarios: SeedScenarioRegistryScan;
  };

export const FeatureMapCheckReasonSchema = z.enum([
  'featuremap_missing',
  'featuremap_invalid_json',
  'featuremap_schema_invalid',
  'featuremap_drifted',
  'auth_missing',
  'missing_seed_scenarios',
  'unmapped_routes',
]);

export type FeatureMapCheckReason = z.infer<typeof FeatureMapCheckReasonSchema>;

export const FeatureMapRemediationSchema = z.string().min(1).brand<'FeatureMapRemediation'>();

export type FeatureMapRemediation = z.infer<typeof FeatureMapRemediationSchema>;

export const FeatureMapCheckReportSchema = z
  .union([
    z
      .object({
        command: z.literal('featuremap'),
        ok: z.literal(true),
        exitCode: z.literal(0),
        category: z.literal('ok'),
        drifted: z.literal(false),
        diagnostics: FeatureMapDiagnosticsSchema,
        reasons: z.array(FeatureMapCheckReasonSchema).max(0).readonly(),
      })
      .strict(),
    z
      .object({
        command: z.literal('featuremap'),
        ok: z.literal(false),
        exitCode: z.literal(1),
        category: z.literal('check_failed'),
        drifted: z.literal(true),
        diagnostics: FeatureMapDiagnosticsSchema,
        reasons: z.array(FeatureMapCheckReasonSchema).min(1).readonly(),
        remediation: FeatureMapRemediationSchema,
      })
      .strict(),
    z
      .object({
        command: z.literal('featuremap'),
        ok: z.literal(false),
        exitCode: z.literal(1),
        category: z.literal('check_failed'),
        drifted: z.literal(false),
        diagnostics: FeatureMapDiagnosticsSchema,
        reasons: z.array(FeatureMapCheckReasonSchema).min(1).readonly(),
      })
      .strict(),
  ])
  .readonly();

export type FeatureMapCheckReport = z.infer<typeof FeatureMapCheckReportSchema>;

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
