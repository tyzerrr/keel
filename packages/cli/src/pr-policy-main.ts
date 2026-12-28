import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { err, ok, Result } from 'neverthrow';
import { checkPrPolicy, parseGitDiffNameStatus, parseGitHubPullRequestEvent } from './pr-policy.ts';
import type { GitSha, PrPolicyError } from './pr-policy.type.ts';

const newEntrypointError = (message: string): PrPolicyError => ({
  kind: 'InvalidArgument',
  message,
});

const readEventPath = (env: NodeJS.ProcessEnv): Result<string, PrPolicyError> => {
  const eventPath = env['GITHUB_EVENT_PATH'];
  return eventPath === undefined || eventPath.trim() === ''
    ? err(newEntrypointError('環境変数 GITHUB_EVENT_PATH が設定されていません'))
    : ok(eventPath);
};

const readEventFile = Result.fromThrowable(
  (eventPath: string): string => readFileSync(eventPath, 'utf8'),
  (error) =>
    newEntrypointError(
      `GITHUB_EVENT_PATH の読み込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    ),
);

const runGitDiffNameStatus = Result.fromThrowable(
  (baseSha: GitSha): string =>
    execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'diff', '--name-status', `${baseSha}...HEAD`],
      { encoding: 'utf8' },
    ),
  (error) =>
    newEntrypointError(
      `git diff --name-status の実行に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    ),
);

const outcome = readEventPath(process.env)
  .andThen(readEventFile)
  .andThen(parseGitHubPullRequestEvent)
  .andThen((event) =>
    runGitDiffNameStatus(event.baseSha)
      .andThen(parseGitDiffNameStatus)
      .andThen((files) =>
        checkPrPolicy({
          title: event.title,
          body: event.body,
          files,
        }),
      ),
  );

outcome.match(
  (report) => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.ok ? 0 : 1;
  },
  (error) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error }, null, 2)}\n`);
    process.exitCode = 1;
  },
);
