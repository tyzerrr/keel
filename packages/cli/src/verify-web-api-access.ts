import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type InvalidArgumentError, validateZodSchema } from '@keel/runtime';
import { okAsync, type Result, type ResultAsync } from 'neverthrow';
import type {
  FeatureApiCall,
  FeatureApiEndpoint,
  FeatureMap,
  RoleName,
} from './featuremap.type.ts';
import { extractFeatureMap } from './featuremap.ts';
import type { DirectoryPath } from './runner.type.ts';
import {
  type VerifyCheckResult,
  VerifyCheckResultSchema,
  type VerifyError,
} from './verify.type.ts';

const WEB_API_ACCESS_CHECK = 'web-api-access';
const WEB_DIR = 'apps/web';
const CHECK_FAILURE_EXIT_CODE = 1;
const SETUP_FAILURE_EXIT_CODE = 2;

const VIOLATION_HEADER =
  '画面が呼ぶ API と、画面・API のロールが噛み合っていません。画面の staticData.allowedRoles か、API のルート定義の access を直してください。';

const newEndpointLabel = ({ method, path }: Pick<FeatureApiCall, 'method' | 'path'>): string =>
  `${method} ${path}`;

const newEndpointKey = ({ method, path }: Pick<FeatureApiCall, 'method' | 'path'>): string =>
  `${method} ${path.replaceAll(/\{[^{}/]+\}/g, '{}')}`;

const describePageCall = (
  page: {
    readonly sourceFile: string;
    readonly roles: readonly RoleName[];
  },
  call: FeatureApiCall,
  apisByKey: ReadonlyMap<string, FeatureApiEndpoint>,
): readonly string[] => {
  const label = newEndpointLabel(call);
  const api = apisByKey.get(newEndpointKey(call));
  if (api === undefined) {
    return [
      `- API がない: ${page.sourceFile} が呼ぶ ${label} のルート定義が apps/api にありません`,
    ];
  }
  if (api.roles.length === 0 || page.roles.length === 0) {
    return [];
  }
  const deniedRoles = page.roles.filter((role) => !api.roles.includes(role));
  if (call.kind === 'query' && deniedRoles.length > 0) {
    return [
      `- 読み取れないロールがある: ${page.sourceFile} は ${page.roles.join(', ')} に開かれていますが、${label} は ${deniedRoles.join(', ')} を許可していません`,
    ];
  }
  return call.kind === 'mutation' && deniedRoles.length === page.roles.length
    ? [
        `- 更新できるロールがない: ${page.sourceFile} を開ける ${page.roles.join(', ')} のどれも、${label} (${api.roles.join(', ')}) を実行できません`,
      ]
    : [];
};

export const describeWebApiAccessViolations = (map: FeatureMap): readonly string[] => {
  const apisByKey: ReadonlyMap<string, FeatureApiEndpoint> = new Map(
    map.allApis.map((api) => [newEndpointKey(api), api]),
  );
  const pageRoles: ReadonlySet<RoleName> = new Set(
    map.features.flatMap(({ allowedRoles }) => allowedRoles),
  );
  const pages = [
    ...(map.shell === null
      ? []
      : [{ ...map.shell, roles: map.roles.filter((role) => pageRoles.has(role)) }]),
    ...map.features.map((feature) => ({ ...feature, roles: feature.allowedRoles })),
  ];
  return pages.flatMap((page) =>
    page.calls.flatMap((call) => describePageCall(page, call, apisByKey)),
  );
};

const newPassedCheck = (): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'passed',
    name: WEB_API_ACCESS_CHECK,
    ok: true,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newSkippedCheck = (): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'skipped',
    name: WEB_API_ACCESS_CHECK,
    ok: true,
    skipped: true,
    reason: `${WEB_DIR} ディレクトリが存在しないため対象外です`,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newFailedCheck = (
  exitCode: number,
  stderr: string,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'failed',
    name: WEB_API_ACCESS_CHECK,
    ok: false,
    durationMs: 0,
    exitCode,
    stdout: '',
    stderr,
  });

const describeExtractionError = (error: VerifyError): string =>
  error.kind === 'Internal'
    ? `Feature Map を生成できません: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`
    : `Feature Map を生成できません: ${error.message}`;

const newWebApiAccessCheck = (
  cwd: DirectoryPath,
): Result<VerifyCheckResult, InvalidArgumentError> => {
  if (!existsSync(join(cwd, WEB_DIR))) {
    return newSkippedCheck();
  }
  return extractFeatureMap(cwd).match(
    (map) => {
      const violations = describeWebApiAccessViolations(map);
      return violations.length === 0
        ? newPassedCheck()
        : newFailedCheck(CHECK_FAILURE_EXIT_CODE, [VIOLATION_HEADER, ...violations].join('\n'));
    },
    (error) => newFailedCheck(SETUP_FAILURE_EXIT_CODE, describeExtractionError(error)),
  );
};

export const runWebApiAccessCheck = (
  cwd: DirectoryPath,
): ResultAsync<VerifyCheckResult, VerifyError> =>
  newWebApiAccessCheck(cwd).asyncAndThen((check) => okAsync(check));
