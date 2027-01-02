import type { InternalError, InvalidArgumentError } from '@keel/runtime';
import type { Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import {
  ApiPathSchema,
  FeatureIdSchema,
  FeatureKeySchema,
  type FeatureMap,
  HttpMethodSchema,
  type Port,
  RoleNameSchema,
} from './featuremap.type.ts';
import {
  CommandArgSchema,
  CommandNameSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type DurationMs,
  DurationMsSchema,
  type ExecRunner,
  type ExitCode,
  type ProcessOutput,
} from './runner.type.ts';

export const QaExitCodeSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(130),
]);

export type QaExitCode = z.infer<typeof QaExitCodeSchema>;

export const QaFailureExitCodeSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(130),
]);

export type QaFailureExitCode = z.infer<typeof QaFailureExitCodeSchema>;

export const QaCategorySchema = z.enum([
  'ok',
  'check_failed',
  'usage_error',
  'infra_error',
  'app_setup_error',
  'lock_unavailable',
  'guard_violation',
  'interrupted',
]);

export type QaCategory = z.infer<typeof QaCategorySchema>;

export const QaFailureCategorySchema = QaCategorySchema.exclude(['ok']);

export type QaFailureCategory = z.infer<typeof QaFailureCategorySchema>;

export const QaPhaseNameSchema = z.enum([
  'PREFLIGHT',
  'DB_PREPARE',
  'SCHEMA_PUSH',
  'WEB_BUILD',
  'APP_BOOT',
  'READINESS',
  'OBSERVE',
  'LIST',
  'TEST',
  'GUARD',
  'COLLECT',
  'TEARDOWN',
]);

export type QaPhaseName = z.infer<typeof QaPhaseNameSchema>;

export const QaErrorCodeSchema = z.enum([
  'invalid_options',
  'cwd_invalid',
  'qa_sha_invalid',
  'qa_sha_subset_forbidden',
  'config_invalid',
  'backend_unsupported',
  'lane_busy',
  'lock_io_failed',
  'evidence_dir_unavailable',
  'project_not_at_git_root',
  'qa_sha_not_ancestor',
  'tracked_link_or_submodule',
  'protected_e2e_modified',
  'protected_config_modified',
  'forbidden_qa_artifact_tracked',
  'git_failed',
  'port_in_use',
  'port_check_failed',
  'docker_unavailable',
  'database_port_mismatch',
  'db_recreate_failed',
  'schema_push_failed',
  'web_build_failed',
  'app_boot_failed',
  'daemon_crashed',
  'readiness_timeout',
  'playwright_list_failed',
  'playwright_report_invalid',
  'test_failed',
  'post_run_guard_failed',
  'featuremap_extract_failed',
  'seed_reset_failed',
  'seed_request_failed',
  'seed_http_error',
  'seed_response_invalid',
  'seed_status_unstable',
  'seed_output_write_failed',
  'interrupted',
  'internal_error',
]);

export type QaErrorCode = z.infer<typeof QaErrorCodeSchema>;

export const QaGuardErrorCodeSchema = QaErrorCodeSchema.extract([
  'project_not_at_git_root',
  'qa_sha_not_ancestor',
  'tracked_link_or_submodule',
  'protected_e2e_modified',
  'protected_config_modified',
  'forbidden_qa_artifact_tracked',
  'post_run_guard_failed',
]);

export type QaGuardErrorCode = z.infer<typeof QaGuardErrorCodeSchema>;

export type QaOtherErrorCode = Exclude<QaErrorCode, QaGuardErrorCode>;

export type QaFailureCause =
  | { readonly category: 'guard_violation'; readonly code: QaGuardErrorCode }
  | {
      readonly category: Exclude<QaFailureCategory, 'guard_violation'>;
      readonly code: QaOtherErrorCode;
    };

export const QaRunIdSchema = z
  .string()
  .regex(/^qr_\d{8}_\d{6}_[0-9a-f]{4,32}$/)
  .brand<'QaRunId'>();

export type QaRunId = z.infer<typeof QaRunIdSchema>;

export const QaShaSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  .brand<'QaSha'>();

export type QaSha = z.infer<typeof QaShaSchema>;

export const ProcessIdSchema = z.number().int().positive().brand<'ProcessId'>();

export type ProcessId = z.infer<typeof ProcessIdSchema>;

export const QaUrlSchema = z.string().url().brand<'QaUrl'>();

export type QaUrl = z.infer<typeof QaUrlSchema>;

export const QaFilePathSchema = z.string().min(1).brand<'QaFilePath'>();

export type QaFilePath = z.infer<typeof QaFilePathSchema>;

export const QA_ASSUMPTION_ID_SOURCE = '(?:[A-Z][A-Z0-9]*-)?A\\d+';

export const QA_ASSUMPTION_ID_PATTERN = new RegExp(`^${QA_ASSUMPTION_ID_SOURCE}$`);

export const QaAssumptionIdSchema = z.string().regex(QA_ASSUMPTION_ID_PATTERN);

export type QaAssumptionId = z.infer<typeof QaAssumptionIdSchema>;

export const QaTestCategorySchema = z.enum(['H', 'V', 'B', 'R', 'T', 'S', 'C', 'G']);

export type QaTestCategory = z.infer<typeof QaTestCategorySchema>;

export const QaB2bOracleIdSchema = z.enum([
  'tax-floor',
  'pagination-20',
  'soft-delete',
  'utc-store-jst-display',
  'optimistic-lock',
  'toast-field-error',
  'tenant-isolation',
  'error-order-401-403-400-404',
  'strict-body-400',
  'idempotency',
]);

export type QaB2bOracleId = z.infer<typeof QaB2bOracleIdSchema>;

export const QaOracleKindSchema = z.enum(['spec', 'b2b', 'assumption', 'unknown']);

export type QaOracleKind = z.infer<typeof QaOracleKindSchema>;

export const QaTitleWarningReasonSchema = z.enum([
  'malformed_title',
  'unknown_b2b_oracle',
  'invalid_oracle',
  'invalid_pending',
  'duplicate_test_id',
]);

export type QaTitleWarningReason = z.infer<typeof QaTitleWarningReasonSchema>;

export const QaParsedTitleSchema = z
  .object({
    testId: z.string().min(1),
    featureId: z.string().min(1),
    category: QaTestCategorySchema,
    oracle: z.string().min(1),
    oracleKind: QaOracleKindSchema,
    expectation: z.string().min(1),
    pending: z.array(QaAssumptionIdSchema).readonly(),
    warnings: z.array(QaTitleWarningReasonSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaParsedTitle = z.infer<typeof QaParsedTitleSchema>;

export const QaDisqualificationKindSchema = z.enum([
  'console_error',
  'page_error',
  'server_error',
  'undeclared_client_error',
  'unconsumed_expectation',
  'expectation_overflow',
  'retry_storm',
  'leak_detected',
  'rule_violation',
]);

export type QaDisqualificationKind = z.infer<typeof QaDisqualificationKindSchema>;

export const QaFailureKindSchema = z.enum([
  'assertion_failed',
  'timed_out',
  'interrupted',
  'disqualified',
  'disqualified_console_error',
  'disqualified_page_error',
  'disqualified_server_error',
  'disqualified_undeclared_client_error',
  'disqualified_unconsumed_expectation',
  'disqualified_expectation_overflow',
  'disqualified_retry_storm',
  'disqualified_leak_detected',
  'disqualified_rule_violation',
]);

export type QaFailureKind = z.infer<typeof QaFailureKindSchema>;

export const QaDisqualificationAttachmentSchema = z
  .array(z.object({ kind: QaDisqualificationKindSchema }))
  .min(1)
  .readonly();

export const QaCountSchema = z.number().int().min(0);

export const QaTitleWarningSchema = z
  .object({
    file: z.string(),
    line: QaCountSchema,
    title: z.string(),
    reason: QaTitleWarningReasonSchema,
  })
  .strict()
  .readonly();

export type QaTitleWarning = z.infer<typeof QaTitleWarningSchema>;

export const QaTestFailureSchema = z
  .object({
    testId: z.string().min(1),
    oracle: z.string().nullable(),
    file: z.string(),
    line: QaCountSchema,
    kind: QaFailureKindSchema,
    fingerprint: z.string().regex(/^sha1:[0-9a-f]{12}$/),
    message: z.string(),
    artifacts: z
      .object({
        trace: z.string().nullable(),
        screenshots: z.array(z.string()).readonly(),
      })
      .strict()
      .readonly(),
    reproduce: z.string().min(1),
  })
  .strict()
  .readonly();

export type QaTestFailure = z.infer<typeof QaTestFailureSchema>;

export const QaCaseStatusSchema = z.enum(['passed', 'failed', 'skipped', 'not_run']);

export type QaCaseStatus = z.infer<typeof QaCaseStatusSchema>;

export const QaTestIdSchema = z.string().min(1).brand<'QaTestId'>();

export type QaTestId = z.infer<typeof QaTestIdSchema>;

export const QaTestTitleSchema = z.string().brand<'QaTestTitle'>();

export type QaTestTitle = z.infer<typeof QaTestTitleSchema>;

export const QaOracleSchema = z.string().brand<'QaOracle'>();

export type QaOracle = z.infer<typeof QaOracleSchema>;

export const QaExpectationSchema = z.string().brand<'QaExpectation'>();

export type QaExpectation = z.infer<typeof QaExpectationSchema>;

export const QaSpecFileSchema = z.string().brand<'QaSpecFile'>();

export type QaSpecFile = z.infer<typeof QaSpecFileSchema>;

export const PlaywrightSpecIdSchema = z.string().min(1).brand<'PlaywrightSpecId'>();

export type PlaywrightSpecId = z.infer<typeof PlaywrightSpecIdSchema>;

export const PlaywrightDurationMsSchema = z.number().brand<'PlaywrightDurationMs'>();

export type PlaywrightDurationMs = z.infer<typeof PlaywrightDurationMsSchema>;

export const QaTestCaseSchema = z
  .object({
    testId: QaTestIdSchema,
    title: QaTestTitleSchema,
    featureId: FeatureIdSchema.nullable(),
    category: QaTestCategorySchema.nullable(),
    oracle: QaOracleSchema.nullable(),
    oracleKind: QaOracleKindSchema.nullable(),
    expectation: QaExpectationSchema.nullable(),
    pending: z.array(QaAssumptionIdSchema).readonly(),
    file: QaSpecFileSchema,
    line: QaCountSchema,
    status: QaCaseStatusSchema,
    durationMs: DurationMsSchema.nullable(),
  })
  .strict()
  .readonly();

export type QaTestCase = z.infer<typeof QaTestCaseSchema>;

export const QaTestsReportSchema = z
  .object({
    listed: QaCountSchema,
    executed: QaCountSchema,
    passed: QaCountSchema,
    failed: QaCountSchema,
    skipped: QaCountSchema,
    failedIds: z.array(z.string().min(1)).readonly(),
    pending: z.array(QaAssumptionIdSchema).readonly(),
    titleWarnings: z.array(QaTitleWarningSchema).readonly(),
    failures: z.array(QaTestFailureSchema).readonly(),
    cases: z.array(QaTestCaseSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaTestsReport = z.infer<typeof QaTestsReportSchema>;

export const QaObligationIdSchema = z.string().min(1).brand<'QaObligationId'>();

export type QaObligationId = z.infer<typeof QaObligationIdSchema>;

export const QaCaseKeySchema = z.string().min(1).brand<'QaCaseKey'>();

export type QaCaseKey = z.infer<typeof QaCaseKeySchema>;

export const QaHttpStatusSchema = z.number().int().min(100).max(999).brand<'QaHttpStatus'>();

export type QaHttpStatus = z.infer<typeof QaHttpStatusSchema>;

export const QaObligationKindSchema = z.enum([
  'unauthenticated',
  'role_allow',
  'role_deny',
  'cross_tenant',
]);

export type QaObligationKind = z.infer<typeof QaObligationKindSchema>;

export const QaObligationCategorySchema = z.enum(['R', 'T']);

export type QaObligationCategory = z.infer<typeof QaObligationCategorySchema>;

export const QaRoleAllowExpectSchema = z
  .object({
    status: z.literal('2xx'),
  })
  .strict()
  .readonly();

export const QaUnauthenticatedExpectSchema = z
  .object({
    status: z.literal(401),
    code: z.literal('UNAUTHENTICATED'),
  })
  .strict()
  .readonly();

export const QaRoleDenyExpectSchema = z
  .object({
    status: z.literal(403),
    code: z.literal('PERMISSION_DENIED'),
  })
  .strict()
  .readonly();

export const QaCrossTenantExpectSchema = z
  .object({
    status: z.literal(404),
    code: z.literal('NOT_FOUND'),
  })
  .strict()
  .readonly();

export const QaObligationExpectSchema = z.union([
  QaRoleAllowExpectSchema,
  QaUnauthenticatedExpectSchema,
  QaRoleDenyExpectSchema,
  QaCrossTenantExpectSchema,
]);

export type QaObligationExpect = z.infer<typeof QaObligationExpectSchema>;

const qaObligationBaseFields = {
  id: QaObligationIdSchema,
  featureIds: z.array(FeatureIdSchema).readonly(),
  apiFeature: FeatureKeySchema,
  method: HttpMethodSchema,
  route: ApiPathSchema,
};

export const QaObligationSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('unauthenticated'),
        category: z.literal('R'),
        role: z.null(),
        expect: QaUnauthenticatedExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('role_allow'),
        category: z.literal('R'),
        role: RoleNameSchema,
        expect: QaRoleAllowExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('role_deny'),
        category: z.literal('R'),
        role: RoleNameSchema,
        expect: QaRoleDenyExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('cross_tenant'),
        category: z.literal('T'),
        role: z.null(),
        expect: QaCrossTenantExpectSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaObligation = z.infer<typeof QaObligationSchema>;

export const QaUnreadableObservationReasonSchema = z.enum([
  'invalid_base64',
  'invalid_json',
  'schema_mismatch',
]);

export type QaUnreadableObservationReason = z.infer<typeof QaUnreadableObservationReasonSchema>;

export const QaUnreadableObservationSchema = z
  .object({
    caseKey: QaCaseKeySchema,
    testId: QaTestIdSchema.nullable(),
    reason: QaUnreadableObservationReasonSchema,
  })
  .strict()
  .readonly();

export type QaUnreadableObservation = z.infer<typeof QaUnreadableObservationSchema>;

export const QaCoveredObligationSchema = z
  .object({
    id: QaObligationIdSchema,
    testIds: z.array(QaTestIdSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaCoveredObligation = z.infer<typeof QaCoveredObligationSchema>;

export const QaObservedStatusSchema = z
  .object({
    status: QaHttpStatusSchema,
    testId: QaTestIdSchema.nullable(),
  })
  .strict()
  .readonly();

export type QaObservedStatus = z.infer<typeof QaObservedStatusSchema>;

export const QaMismatchedObligationSchema = z
  .object({
    obligation: QaObligationSchema,
    observed: z.array(QaObservedStatusSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaMismatchedObligation = z.infer<typeof QaMismatchedObligationSchema>;

const qaCoverageReportFields = {
  total: QaCountSchema,
  covered: z.array(QaCoveredObligationSchema).readonly(),
  mismatched: z.array(QaMismatchedObligationSchema).readonly(),
  untested: z.array(QaObligationSchema).readonly(),
};

export const QaCoverageReportSchema = z
  .object({
    ...qaCoverageReportFields,
  })
  .strict()
  .readonly();

export type QaCoverageReport = z.infer<typeof QaCoverageReportSchema>;

export const QaCoverageUnavailableReasonSchema = z.enum([
  'tests_not_run',
  'featuremap_unavailable',
]);

export type QaCoverageUnavailableReason = z.infer<typeof QaCoverageUnavailableReasonSchema>;

export const QaCoverageUnavailableMessageSchema = z
  .string()
  .min(1)
  .brand<'QaCoverageUnavailableMessage'>();

export type QaCoverageUnavailableMessage = z.infer<typeof QaCoverageUnavailableMessageSchema>;

export const QaRunCoverageSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        status: z.literal('evaluated'),
        ...qaCoverageReportFields,
        unreadable: z.array(QaUnreadableObservationSchema).readonly(),
      })
      .strict(),
    z
      .object({
        status: z.literal('unavailable'),
        reason: QaCoverageUnavailableReasonSchema,
        message: QaCoverageUnavailableMessageSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaRunCoverage = z.infer<typeof QaRunCoverageSchema>;

export const QaPhaseResultSchema = z
  .object({
    name: QaPhaseNameSchema,
    ok: z.boolean(),
    durationMs: DurationMsSchema,
  })
  .strict()
  .readonly();

export type QaPhaseResult = z.infer<typeof QaPhaseResultSchema>;

export const QaGuardReportSchema = z
  .object({
    ok: z.boolean(),
    qaSha: QaShaSchema.nullable(),
    protectedDiff: z.array(z.string().min(1)).readonly(),
    executedEqualsListed: z.boolean(),
    allExpectedPassed: z.boolean(),
    skipped: QaCountSchema,
  })
  .strict()
  .readonly();

export type QaGuardReport = z.infer<typeof QaGuardReportSchema>;

export const QaRunErrorSchema = z
  .object({
    phase: QaPhaseNameSchema,
    code: QaErrorCodeSchema,
    message: z.string().min(1),
    logPath: z.string().min(1).optional(),
  })
  .strict()
  .readonly();

export type QaRunError = z.infer<typeof QaRunErrorSchema>;

const qaRunReportHeadFields = {
  schema: z.literal('keel.qa.run/v1'),
  command: z.literal('keel qa run'),
};

const qaRunReportBodyFields = {
  runId: QaRunIdSchema,
  git: z
    .object({
      sha: z.string().min(1).nullable(),
      dirty: z.boolean(),
    })
    .strict()
    .readonly(),
  env: z
    .object({
      webUrl: z.string().min(1),
      apiUrl: z.string().min(1),
      databaseUrl: z.string().min(1),
    })
    .strict()
    .readonly(),
  phases: z.array(QaPhaseResultSchema).readonly(),
  guard: QaGuardReportSchema,
  tests: QaTestsReportSchema,
  coverage: QaRunCoverageSchema,
};

const qaRunReportTailFields = {
  teardown: z.object({ ok: z.boolean() }).strict().readonly(),
};

export const QaRunReportSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ...qaRunReportHeadFields,
        ok: z.literal(true),
        exitCode: z.literal(0),
        category: z.literal('ok'),
        ...qaRunReportBodyFields,
        error: z.null(),
        ...qaRunReportTailFields,
      })
      .strict(),
    z
      .object({
        ...qaRunReportHeadFields,
        ok: z.literal(false),
        exitCode: QaFailureExitCodeSchema,
        category: QaFailureCategorySchema,
        ...qaRunReportBodyFields,
        error: QaRunErrorSchema,
        ...qaRunReportTailFields,
      })
      .strict(),
  ])
  .readonly();

export type QaRunReport = z.infer<typeof QaRunReportSchema>;

export const QaFailureSchema = z
  .object({
    exitCode: QaFailureExitCodeSchema,
    category: QaFailureCategorySchema,
    code: QaErrorCodeSchema,
    phase: QaPhaseNameSchema,
    message: z.string().min(1),
    protectedDiff: z.array(z.string().min(1)).readonly(),
    logPath: z.string().min(1).optional(),
  })
  .strict()
  .readonly();

export type QaFailure = z.infer<typeof QaFailureSchema>;

export const QaRunOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
    qaSha: z.string().optional(),
    spec: z.string().optional(),
    grep: z.string().optional(),
  })
  .strict()
  .readonly();

export type QaRunOptionsInput = z.input<typeof QaRunOptionsSchema>;

export type QaRunOptions = z.infer<typeof QaRunOptionsSchema>;

export const QaRunArgsSchema = z
  .object({
    cwd: DirectoryPathSchema,
    qaSha: QaShaSchema.nullable(),
    spec: z.string().min(1).nullable(),
    grep: z.string().min(1).nullable(),
  })
  .strict()
  .readonly();

export type QaRunArgs = z.infer<typeof QaRunArgsSchema>;

export const QaLockFileSchema = z
  .object({
    pid: ProcessIdSchema,
    pgids: z.array(ProcessIdSchema).readonly(),
    runId: QaRunIdSchema,
    acquiredAt: z.string().min(1),
  })
  .strict()
  .readonly();

export type QaLockFile = z.infer<typeof QaLockFileSchema>;

export const ErrnoLikeSchema = z.object({ code: z.string() });

export const QaSignalSchema = z.enum(['SIGTERM', 'SIGKILL']);

export type QaSignal = z.infer<typeof QaSignalSchema>;

export const QaServiceNameSchema = z.enum(['api', 'web']);

export type QaServiceName = z.infer<typeof QaServiceNameSchema>;

export const QaBackendSchema = z.enum(['docker', 'nix']);

export type QaBackend = z.infer<typeof QaBackendSchema>;

export const QaHealthProbeSchema = z
  .object({
    status: z.number().int(),
    runId: z.string().nullable(),
  })
  .strict()
  .readonly();

export type QaHealthProbe = z.infer<typeof QaHealthProbeSchema>;

export const QaPostRunViolationSchema = z.enum([
  'executed_not_equal_listed',
  'skipped_tests',
  'expected_status_not_passed',
  'forbidden_annotations',
  'no_tests_listed',
  'title_contract_violated',
]);

export type QaPostRunViolation = z.infer<typeof QaPostRunViolationSchema>;

export const QaPostRunGuardSummarySchema = z
  .object({
    listed: QaCountSchema,
    executed: QaCountSchema,
    skipped: QaCountSchema,
    executedEqualsListed: z.boolean(),
    allExpectedPassed: z.boolean(),
    violations: z.array(QaPostRunViolationSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaPostRunGuardSummary = z.infer<typeof QaPostRunGuardSummarySchema>;

export type QaPostRunGuardResult = {
  readonly summary: QaPostRunGuardSummary;
  readonly failure: QaFailure | null;
};

export const PlaywrightTestStatusSchema = z.enum([
  'passed',
  'failed',
  'timedOut',
  'skipped',
  'interrupted',
]);

export type PlaywrightTestStatus = z.infer<typeof PlaywrightTestStatusSchema>;

export const PlaywrightAnnotationSchema = z
  .object({
    type: z.string(),
    description: z.string().optional(),
  })
  .readonly();

export const PlaywrightAttachmentSchema = z
  .object({
    name: z.string(),
    contentType: z.string().optional(),
    path: z.string().optional(),
    body: z.string().optional(),
  })
  .readonly();

export type PlaywrightAttachment = z.infer<typeof PlaywrightAttachmentSchema>;

const PlaywrightErrorSchema = z.object({ message: z.string().optional() }).readonly();

export const PlaywrightTestResultSchema = z
  .object({
    status: PlaywrightTestStatusSchema.optional(),
    duration: PlaywrightDurationMsSchema.optional(),
    errors: z.array(PlaywrightErrorSchema).readonly().default([]),
    error: PlaywrightErrorSchema.optional(),
    attachments: z.array(PlaywrightAttachmentSchema).readonly().default([]),
    annotations: z.array(PlaywrightAnnotationSchema).readonly().default([]),
  })
  .readonly();

export type PlaywrightTestResult = z.infer<typeof PlaywrightTestResultSchema>;

export const PlaywrightTestSchema = z
  .object({
    expectedStatus: PlaywrightTestStatusSchema,
    status: z.enum(['expected', 'unexpected', 'flaky', 'skipped']).optional(),
    annotations: z.array(PlaywrightAnnotationSchema).readonly().default([]),
    results: z.array(PlaywrightTestResultSchema).readonly().default([]),
  })
  .readonly();

export type PlaywrightTest = z.infer<typeof PlaywrightTestSchema>;

export const PlaywrightSpecSchema = z
  .object({
    id: PlaywrightSpecIdSchema.optional(),
    title: z.string(),
    file: z.string(),
    line: QaCountSchema,
    tags: z.array(z.string()).readonly().default([]),
    describeTitles: z.array(z.string()).readonly().default([]),
    tests: z.array(PlaywrightTestSchema).readonly().default([]),
  })
  .readonly();

export type PlaywrightSpec = z.infer<typeof PlaywrightSpecSchema>;

export const PlaywrightSuiteSchema = z
  .object({
    title: z.string().default(''),
    specs: z.array(PlaywrightSpecSchema).readonly().default([]),
    suites: z.array(z.unknown()).readonly().default([]),
  })
  .readonly();

export const PlaywrightJsonReportSchema = z
  .object({
    config: z.object({ rootDir: z.string().optional() }).optional(),
    suites: z.array(z.unknown()).readonly().default([]),
    errors: z.array(PlaywrightErrorSchema).readonly().default([]),
  })
  .readonly();

export const QaPlaywrightReportSchema = z
  .object({
    rootDir: z.string().nullable(),
    specs: z.array(PlaywrightSpecSchema).readonly(),
    errors: z.array(z.string()).readonly(),
  })
  .strict()
  .readonly();

export type QaPlaywrightReport = z.infer<typeof QaPlaywrightReportSchema>;

export const PackageJsonProtectedSourceSchema = z.object({
  scripts: z.unknown().optional(),
  pnpm: z.unknown().optional(),
  resolutions: z.unknown().optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
});

export type PackageJsonProtectedSource = z.infer<typeof PackageJsonProtectedSourceSchema>;

const PackageEntryConditionsSchema = z.object({
  import: z.string().min(1).optional(),
  default: z.string().min(1).optional(),
});

export const KeelE2ePackageManifestSchema = z.object({
  main: z.string().min(1).optional(),
  exports: z
    .union([
      z.string().min(1),
      PackageEntryConditionsSchema.extend({
        '.': z.union([z.string().min(1), PackageEntryConditionsSchema]).optional(),
      }),
    ])
    .optional(),
});

export type KeelE2ePackageManifest = z.infer<typeof KeelE2ePackageManifestSchema>;

export const QaDaemonParamsSchema = z
  .object({
    name: QaServiceNameSchema,
    command: CommandNameSchema,
    args: z.array(CommandArgSchema).readonly(),
    cwd: DirectoryPathSchema,
    env: z.record(z.string(), z.string()).readonly(),
    logPath: QaFilePathSchema,
  })
  .strict()
  .readonly();

export type QaDaemonParams = z.infer<typeof QaDaemonParamsSchema>;

export type QaEnv = Readonly<Record<string, string | undefined>>;

export type QaNow = () => number;

export type QaNewRunId = () => QaRunId;

export type QaCurrentPid = () => ProcessId;

export type QaIsProcessAlive = (pid: ProcessId) => boolean;

export type QaKillRequest = {
  readonly pgid: ProcessId;
  readonly signal: QaSignal;
};

export type QaKillProcessGroup = (request: QaKillRequest) => void;

export type QaDaemonExitProbe = () => ExitCode | null;

export type QaDaemonHandle = {
  readonly name: QaServiceName;
  readonly pid: ProcessId;
  readonly logPath: QaFilePath;
  readonly exitCode: QaDaemonExitProbe;
};

export type QaSpawnDaemon = (params: QaDaemonParams) => Result<QaDaemonHandle, InternalError>;

export type QaProbeHealth = (url: QaUrl) => ResultAsync<QaHealthProbe, InternalError>;

export type QaCheckPortAvailable = (port: Port) => ResultAsync<boolean, InternalError>;

export type QaSleep = (durationMs: DurationMs) => ResultAsync<void, never>;

export type QaIsInterrupted = () => boolean;

export type QaOnNotice = (message: string) => void;

export type QaExtractFeatureMap = (
  cwd: DirectoryPath,
) => Result<FeatureMap, InvalidArgumentError | InternalError>;

export type QaLockDeps = {
  readonly now: QaNow;
  readonly currentPid: QaCurrentPid;
  readonly isProcessAlive: QaIsProcessAlive;
  readonly killProcessGroup: QaKillProcessGroup;
};

export type QaLaneLock = {
  readonly path: QaFilePath;
  readonly runId: QaRunId;
  readonly updatePgids: (pgids: readonly ProcessId[]) => Result<void, QaFailure>;
  readonly release: () => void;
};

export type QaGuardDeps = {
  readonly exec: ExecRunner;
};

export type QaGitFileSelection =
  | readonly []
  | readonly ['--others', '--exclude=node_modules', '--', ...string[]]
  | readonly ['--others', '--exclude-standard', '--', ...string[]]
  | readonly ['--others', '--ignored', '--exclude-standard', '--', ...string[]];

export type QaGitDiffRange = readonly [QaSha, '--', ...string[]];

export type QaGitListingArgs =
  | readonly ['ls-tree', '-r', '-z', QaSha | 'HEAD']
  | readonly ['ls-tree', '-r', '-z', QaSha, '--', ...string[]]
  | readonly ['ls-files', '-z', '-t', ...QaGitFileSelection]
  | readonly ['ls-files', '-z', '-v', '--', ...string[]]
  | readonly ['ls-files', '-s', '-z']
  | readonly ['diff', '-z', '--name-only', '--no-renames', '--line-prefix=/', ...QaGitDiffRange]
  | readonly ['check-attr', '-z', 'filter', '--', ...string[]];

export type QaScatteredConfigs = {
  readonly paths: readonly QaFilePath[];
  readonly notFrozen: readonly QaFilePath[];
  readonly frozenAliases: readonly QaFilePath[];
  readonly addedAliases: readonly QaFilePath[];
  readonly listingWarning: ProcessOutput;
};

export type QaShaGuardReport = {
  readonly qaSha: QaSha;
  readonly protectedDiff: readonly QaFilePath[];
};

export type QaDeps = {
  readonly now?: QaNow;
  readonly newRunId?: QaNewRunId;
  readonly env?: QaEnv;
  readonly homeDir?: DirectoryPath;
  readonly exec?: ExecRunner;
  readonly checkPortAvailable?: QaCheckPortAvailable;
  readonly spawnDaemon?: QaSpawnDaemon;
  readonly probeHealth?: QaProbeHealth;
  readonly currentPid?: QaCurrentPid;
  readonly isProcessAlive?: QaIsProcessAlive;
  readonly killProcessGroup?: QaKillProcessGroup;
  readonly sleep?: QaSleep;
  readonly isInterrupted?: QaIsInterrupted;
  readonly onNotice?: QaOnNotice;
  readonly lockWaitMs?: DurationMs;
  readonly readinessTimeoutMs?: DurationMs;
  readonly readinessIntervalMs?: DurationMs;
  readonly teardownGraceMs?: DurationMs;
  readonly extractFeatureMap?: QaExtractFeatureMap;
};

export type QaRunDeps = QaDeps & {
  readonly now: QaNow;
  readonly newRunId: QaNewRunId;
  readonly env: QaEnv;
  readonly homeDir: DirectoryPath;
};
