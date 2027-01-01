import type { InternalError } from '@keel/runtime';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { PortSchema } from './featuremap.type.ts';
import type {
  QaCheckPortAvailable,
  QaCurrentPid,
  QaEnv,
  QaExtractFeatureMap,
  QaFailure,
  QaFilePath,
  QaIsInterrupted,
  QaIsProcessAlive,
  QaKillProcessGroup,
  QaNewRunId,
  QaNow,
  QaOnNotice,
  QaPhaseName,
  QaPhaseResult,
  QaProbeHealth,
  QaRunId,
  QaSleep,
  QaSpawnDaemon,
  QaUrl,
} from './qa.type.ts';
import { QaUrlSchema } from './qa.type.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import type {
  CheckResult,
  CommandArg,
  CommandName,
  DirectoryPath,
  DurationMs,
  ExecRunner,
} from './runner.type.ts';

export const QaEnvModeSchema = z.enum(['full', 'api']);

export type QaEnvMode = z.infer<typeof QaEnvModeSchema>;

export const QaDatabaseUrlSchema = z.string().min(1).brand<'QaDatabaseUrl'>();

export type QaDatabaseUrl = z.infer<typeof QaDatabaseUrlSchema>;

export const QaDatabaseUserSchema = z.string().min(1).brand<'QaDatabaseUser'>();

export type QaDatabaseUser = z.infer<typeof QaDatabaseUserSchema>;

export const QaGitShaSchema = z.string().min(1).brand<'QaGitSha'>();

export type QaGitSha = z.infer<typeof QaGitShaSchema>;

export const QaStepNameSchema = z.string().min(1).brand<'QaStepName'>();

export type QaStepName = z.infer<typeof QaStepNameSchema>;

export const QaEnvMapSchema = z.record(z.string(), z.string()).readonly();

export type QaEnvMap = z.infer<typeof QaEnvMapSchema>;

export const QaPortConfigSchema = z
  .object({
    apiPort: PortSchema,
    webPort: PortSchema,
  })
  .strict()
  .readonly();

export type QaPortConfig = z.infer<typeof QaPortConfigSchema>;

export const QaDatabaseConfigSchema = z
  .object({
    url: QaDatabaseUrlSchema,
    user: QaDatabaseUserSchema,
  })
  .strict()
  .readonly();

export type QaDatabaseConfig = z.infer<typeof QaDatabaseConfigSchema>;

export const QaGitStateSchema = z
  .object({
    sha: QaGitShaSchema.nullable(),
    dirty: z.boolean(),
  })
  .strict()
  .readonly();

export type QaGitState = z.infer<typeof QaGitStateSchema>;

export const QaEnvUrlsSchema = z
  .object({
    apiUrl: QaUrlSchema,
    webUrl: QaUrlSchema,
    databaseUrl: QaDatabaseUrlSchema,
  })
  .strict()
  .readonly();

export type QaEnvUrls = z.infer<typeof QaEnvUrlsSchema>;

export type ResolvedQaDeps = {
  readonly now: QaNow;
  readonly newRunId: QaNewRunId;
  readonly env: QaEnv;
  readonly homeDir: DirectoryPath;
  readonly exec: ExecRunner;
  readonly checkPortAvailable: QaCheckPortAvailable;
  readonly spawnDaemon: QaSpawnDaemon;
  readonly probeHealth: QaProbeHealth;
  readonly currentPid: QaCurrentPid;
  readonly isProcessAlive: QaIsProcessAlive;
  readonly killProcessGroup: QaKillProcessGroup;
  readonly sleep: QaSleep;
  readonly isInterrupted: QaIsInterrupted;
  readonly onNotice: QaOnNotice;
  readonly lockWaitMs: DurationMs;
  readonly readinessTimeoutMs: DurationMs;
  readonly readinessIntervalMs: DurationMs;
  readonly teardownGraceMs: DurationMs;
  readonly extractFeatureMap: QaExtractFeatureMap;
};

export type QaEnvStepParams = {
  readonly name: QaStepName;
  readonly command: CommandName;
  readonly args: readonly CommandArg[];
  readonly env?: QaEnvMap;
  readonly timeoutMs?: DurationMs;
};

export type QaEnvStepOutcome = {
  readonly result: CheckResult;
  readonly logPath: QaFilePath | null;
};

export type QaEnvPreflightOptions = {
  readonly cwd: DirectoryPath;
  readonly onConfigured?: () => void;
  readonly afterLock?: () => ResultAsync<void, QaFailure>;
};

export type QaEnvPhaseEntry = readonly [QaPhaseName, () => ResultAsync<void, QaFailure>];

export type QaEnvState = {
  readonly cwd: DirectoryPath | null;
  readonly runId: QaRunId;
  readonly runDir: DirectoryPath | null;
  readonly lockAcquired: boolean;
  readonly apiUrl: QaUrl;
  readonly webUrl: QaUrl;
  readonly databaseUrl: QaDatabaseUrl;
  readonly git: QaGitState;
  readonly phases: readonly QaPhaseResult[];
  readonly failure: QaFailure | null;
  readonly teardownOk: boolean;
};

export type QaRedactStepOutput = (output: string) => string;

export type QaOpenRunDir = (git: QaGitState) => ResultAsync<DirectoryPath, QaFailure>;

export type QaEnvRunDirParams =
  | { readonly runDirSubdir: 'qa-seed-runs' }
  | { readonly runDirSubdir: 'qa-runs'; readonly openRunDir: QaOpenRunDir };

export type QaEnvSessionParams = QaEnvRunDirParams & {
  readonly mode: QaEnvMode;
  readonly runId: QaRunId;
  readonly deps: ResolvedQaDeps;
  readonly localPaths: QaLocalPaths;
  readonly redactStepOutput?: QaRedactStepOutput;
};

export type QaEnvSession = {
  readonly state: () => QaEnvState;
  readonly qaAppEnv: () => QaEnvMap;
  readonly relativeToCwd: (path: QaFilePath) => QaFilePath;
  readonly recordFailure: (next: QaFailure) => void;
  readonly runStep: (params: QaEnvStepParams) => ResultAsync<QaEnvStepOutcome, InternalError>;
  readonly preparePreflight: (options: QaEnvPreflightOptions) => ResultAsync<void, QaFailure>;
  readonly dbPrepare: () => ResultAsync<void, QaFailure>;
  readonly schemaPush: () => ResultAsync<void, QaFailure>;
  readonly webBuild: () => ResultAsync<void, QaFailure>;
  readonly appBoot: () => ResultAsync<void, QaFailure>;
  readonly restartApi: (nextRunId: QaRunId) => ResultAsync<void, QaFailure>;
  readonly readiness: () => ResultAsync<void, QaFailure>;
  readonly teardown: () => ResultAsync<void, QaFailure>;
  readonly timed: (
    name: QaPhaseName,
    run: () => ResultAsync<void, QaFailure>,
  ) => ResultAsync<void, never>;
  readonly runPhases: (
    entries: readonly QaEnvPhaseEntry[],
    shouldRun: (name: QaPhaseName, failure: QaFailure | null) => boolean,
  ) => ResultAsync<void, never>;
};
