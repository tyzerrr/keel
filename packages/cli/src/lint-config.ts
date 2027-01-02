import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  findDependencySourceProblems,
  findForbiddenSourceFiles,
  findWorkspaceFileProblems,
} from './lint-config-dependency-sources.ts';
import { findEntryProblems } from './lint-config-entry.ts';
import {
  findExtraConfigs,
  findPackageNameProblems,
  KEEL_SCOPE,
  listProjectFiles,
  readManifest,
} from './lint-config-files.ts';
import {
  findExtraLoaderEntries,
  findWebEntryContentProblems,
  PLAYWRIGHT_CONFIG_PATH,
  WEB_ENTRY_NOT_REGULAR_PROBLEM,
  WEB_ENTRY_PATH,
} from './lint-config-loader-entries.ts';
import type { ProjectTemplates } from './lint-config-loader-entries.type.ts';
import { findPathCaseProblems } from './lint-config-path-case.ts';
import { listPathSpellings } from './lint-config-path-listing.ts';
import { findTrackedFileProblems } from './lint-config-tracked.ts';
import { findLooseTsconfigs } from './lint-config-tsconfig.ts';
import {
  type ConfigTemplate,
  FileContentSchema,
  type PathListing,
  type ProjectPath,
  ProjectPathSchema,
  RootPackageJsonSchema,
} from './lint-config.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  type ExecRunner,
} from './runner.type.ts';

const CONFIG_CHECK = 'config';
const KEEL_ITSELF_REASON = 'keel 自身は設定テンプレートの配布元のため対象外です';
const VIOLATION_EXIT_CODE = 1;
const MISSING_REQUIREMENT_EXIT_CODE = 2;
const TEMPLATE_SUFFIX = '.template';
const PACKAGE_JSON = 'package.json';
const INSTALLED_KEEL_TOOLS = ['cli', 'config'];
const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readText = Result.fromThrowable((path: string) => readFileSync(path, 'utf8'), describeCause);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  describeCause,
);

const readRealPath = Result.fromThrowable((path: string) => realpathSync(path), describeCause);

const listFileNames = Result.fromThrowable((path: string) => readdirSync(path), describeCause);

const readStats = Result.fromThrowable(
  (path: string) => lstatSync(path, { throwIfNoEntry: false }),
  describeCause,
);

const writeText = Result.fromThrowable(
  ({ path, content }: { readonly path: string; readonly content: string }) => {
    writeFileSync(path, content);
  },
  describeCause,
);

export const isKeelItself = (cwd: DirectoryPath): boolean =>
  Result.combine([readRealPath(cwd), readRealPath(cliRoot)]).match(
    ([root, runningCli]) => runningCli === join(root, 'packages', 'cli'),
    () => false,
  );

const declaresKeel = (cwd: DirectoryPath): boolean => {
  const path = join(cwd, PACKAGE_JSON);
  return (
    existsSync(path) &&
    readJson(path)
      .andThen((raw) => validateZodSchema(RootPackageJsonSchema, raw))
      .match(
        (manifest) =>
          Object.values(manifest).some((names) =>
            Object.keys(names ?? {}).some((name) => name.startsWith(KEEL_SCOPE)),
          ),
        () => true,
      )
  );
};

const isKeelProject = (cwd: DirectoryPath): boolean =>
  declaresKeel(cwd) ||
  INSTALLED_KEEL_TOOLS.some((name) => existsSync(join(cwd, 'node_modules', '@keel', name)));

const findNearestManifest = (directory: string): string | undefined => {
  const path = join(directory, PACKAGE_JSON);
  if (existsSync(path)) {
    return path;
  }
  const parent = dirname(directory);
  return parent === directory ? undefined : findNearestManifest(parent);
};

const rejectKeelScopedManifest = (path: string): Result<undefined, string> =>
  readManifest(path)
    .mapErr((message) => `${path}: 読み込めません: ${message}`)
    .andThen((manifest) => {
      const problems = findPackageNameProblems(path, manifest);
      return problems.length === 0 ? ok(undefined) : err(problems.join('\n'));
    });

const rejectKeelScopedProject = (cwd: DirectoryPath): Result<DirectoryPath, string> =>
  readRealPath(cwd)
    .mapErr((message) => `${cwd}: 読み込めません: ${message}`)
    .map(findNearestManifest)
    .andThen((path) => (path === undefined ? ok(undefined) : rejectKeelScopedManifest(path)))
    .map(() => cwd);

const newPairUnreadableMessage = (configDir: string, message: string): string =>
  `動いている keel の隣の @keel/config を読めません。いまは、keel のチェックアウトを link: でつなぐ形だけに対応しています。packages/cli と packages/config がそろった keel から実行してください（${configDir}）: ${message}`;

const findPairedConfigDir = (): Result<string, string> =>
  readRealPath(cliRoot)
    .mapErr((message) => newPairUnreadableMessage(join(dirname(cliRoot), 'config'), message))
    .map((root) => join(dirname(root), 'config'))
    .andThen((configDir) =>
      readRealPath(configDir).mapErr((message) => newPairUnreadableMessage(configDir, message)),
    );

const findTrustedConfigDir = (cwd: DirectoryPath): Result<string, string> =>
  Result.combine([
    findPairedConfigDir(),
    readRealPath(join(cwd, 'node_modules', '@keel', 'config')).mapErr(
      (message) =>
        `node_modules/@keel/config を読めません。pnpm install を実行してください: ${message}`,
    ),
  ]).andThen(([paired, installed]) =>
    installed === paired
      ? ok(paired)
      : err(
          [
            'node_modules/@keel/config の実体が、動いている keel の @keel/config と違います。',
            `案件の側: ${installed}`,
            `keel の側: ${paired}`,
            '同じ keel のチェックアウトの packages/cli と packages/config を link: で参照し、@keel/config を差し替える設定（overrides・パッチ・.pnpmfile.cjs など）を外してから、pnpm install を実行してください',
            'keel を案件の外から呼ぶときは、呼ぶ keel と link: の先を、同じ keel のチェックアウトにしてください',
          ].join('\n'),
        ),
  );

const readTemplate = (dir: string, path: string): Result<ConfigTemplate, string> =>
  Result.combine([
    validateZodSchema(ProjectPathSchema, path).mapErr(({ message }) => message),
    readText(join(dir, `${path}${TEMPLATE_SUFFIX}`)).andThen((content) =>
      validateZodSchema(FileContentSchema, content).mapErr(({ message }) => message),
    ),
  ]).map(([templatePath, content]) => ({ path: templatePath, content }));

const readTemplates = (configDir: string): Result<ProjectTemplates, string> => {
  const dir = join(configDir, 'templates');
  return listFileNames(dir)
    .andThen((names) =>
      Result.combine(
        names
          .filter((name) => name.endsWith(TEMPLATE_SUFFIX))
          .toSorted()
          .map((name) => readTemplate(dir, name.slice(0, -TEMPLATE_SUFFIX.length))),
      ),
    )
    .andThen((templates) =>
      templates.length === 0 ? err('テンプレートが 1 つもありません') : ok(templates),
    )
    .andThen((required) =>
      readTemplate(dir, PLAYWRIGHT_CONFIG_PATH).map((playwright) => ({ required, playwright })),
    )
    .mapErr(
      (message) =>
        `動いている keel の @keel/config のテンプレートを読めません。keel のチェックアウトを確かめてください（${configDir}）: ${message}`,
    );
};

const loadTemplates = (cwd: DirectoryPath): Result<ProjectTemplates, string> =>
  rejectKeelScopedProject(cwd).andThen(findTrustedConfigDir).andThen(readTemplates);

const normalizeEnding = (content: string): string => content.replace(/\n+$/u, '');

const isUnderSymbolicLink = (cwd: DirectoryPath, path: string): boolean => {
  const names = path.split('/').slice(0, -1);
  return names.some((_, index) =>
    readStats(join(cwd, ...names.slice(0, index + 1))).match(
      (stats) => stats?.isSymbolicLink() === true,
      () => true,
    ),
  );
};

const newNotRegularProblem = (path: ProjectPath): string =>
  path === PLAYWRIGHT_CONFIG_PATH
    ? '通常のファイルではありません。削除して同じ場所に空のファイルを作り、keel lint --fix で内容を書いてください'
    : '通常のファイルではありません。削除してから keel lint --fix で作ってください';

const inspectFile = (
  cwd: DirectoryPath,
  template: ConfigTemplate,
): { readonly problem: string; readonly fixable: boolean } | undefined => {
  const path = join(cwd, template.path);
  return readStats(path)
    .andThen((stats) => {
      if (stats === undefined) {
        return ok({ problem: 'ありません。keel lint --fix で作ってください', fixable: true });
      }
      if (!stats.isFile() || isUnderSymbolicLink(cwd, template.path)) {
        return ok({ problem: newNotRegularProblem(template.path), fixable: false });
      }
      return readText(path).map((content) =>
        normalizeEnding(content) === normalizeEnding(template.content)
          ? undefined
          : { problem: 'テンプレートと違います。keel lint --fix で戻してください', fixable: true },
      );
    })
    .match(
      (inspected) => inspected,
      (message) => ({ problem: `読み込めません: ${message}`, fixable: false }),
    );
};

const isAbsent = (cwd: DirectoryPath, { path }: ConfigTemplate): boolean =>
  readStats(join(cwd, path)).match(
    (stats) => stats === undefined,
    () => false,
  );

const listCheckedTemplates = (
  cwd: DirectoryPath,
  { required, playwright }: ProjectTemplates,
): readonly ConfigTemplate[] =>
  isAbsent(cwd, playwright)
    ? required
    : [...required, playwright].toSorted((a, b) => (a.path < b.path ? -1 : 1));

const checkTemplate = (cwd: DirectoryPath, template: ConfigTemplate): readonly string[] => {
  const inspected = inspectFile(cwd, template);
  return inspected === undefined ? [] : [`${template.path}: ${inspected.problem}`];
};

const applyTemplate = (
  cwd: DirectoryPath,
  template: ConfigTemplate,
): { readonly written: readonly string[]; readonly problems: readonly string[] } => {
  if (inspectFile(cwd, template)?.fixable !== true) {
    return { written: [], problems: checkTemplate(cwd, template) };
  }
  return writeText({ path: join(cwd, template.path), content: template.content }).match(
    () => ({ written: [template.path], problems: checkTemplate(cwd, template) }),
    (message) => ({ written: [], problems: [`${template.path}: 書き込めません: ${message}`] }),
  );
};

const findWebEntryProblems = (cwd: DirectoryPath): readonly string[] => {
  const path = join(cwd, WEB_ENTRY_PATH);
  return readStats(path)
    .andThen((stats): Result<readonly string[], string> => {
      if (stats === undefined) {
        return ok([]);
      }
      return stats.isFile() && !isUnderSymbolicLink(cwd, WEB_ENTRY_PATH)
        ? readText(path).map(findWebEntryContentProblems)
        : ok([WEB_ENTRY_NOT_REGULAR_PROBLEM]);
    })
    .match(
      (problems) => problems,
      (message) => [`${WEB_ENTRY_PATH}: 読み込めません: ${message}`],
    );
};

const newConfigResult = (params: {
  readonly exitCode: number;
  readonly written: readonly string[];
  readonly problems: readonly string[];
}): Result<CheckResult, InternalError> => {
  const passed = params.problems.length === 0;
  return validateZodSchema(CheckResultSchema, {
    status: passed ? 'passed' : 'failed',
    ok: passed,
    name: CONFIG_CHECK,
    durationMs: 0,
    exitCode: passed ? 0 : params.exitCode,
    stdout:
      params.written.length === 0
        ? ''
        : `テンプレートの内容で書きました: ${params.written.join(', ')}`,
    stderr: params.problems.join('\n'),
  }).mapErr(newInternalError);
};

const newSkippedForKeelItself = (): Result<CheckResult, InternalError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'skipped',
    ok: true,
    skipped: true,
    reason: KEEL_ITSELF_REASON,
    basis: 'keel-itself',
    name: CONFIG_CHECK,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  }).mapErr(newInternalError);

const findLayoutProblems = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
  readonly templates: readonly ConfigTemplate[];
}): readonly string[] => [
  ...findExtraConfigs({ ...params, allowed: params.templates.map(({ path }) => path) }),
  ...findLooseTsconfigs(params),
  ...findEntryProblems(params),
  ...findDependencySourceProblems(params),
  ...findWorkspaceFileProblems(params.cwd),
];

const checkListing = (params: {
  readonly cwd: DirectoryPath;
  readonly diskFiles: readonly ProjectPath[];
  readonly listing: PathListing;
  readonly exec: ExecRunner;
}): ResultAsync<
  { readonly exitCode: number; readonly problems: readonly string[] },
  InternalError
> =>
  findTrackedFileProblems({ ...params, source: params.listing.source }).map((found) => ({
    exitCode: found.some((problems) => problems.isErr())
      ? MISSING_REQUIREMENT_EXIT_CODE
      : VIOLATION_EXIT_CODE,
    problems: [
      ...findPathCaseProblems(params.listing),
      ...findExtraLoaderEntries([...params.diskFiles, ...params.listing.files]),
      ...findForbiddenSourceFiles([...params.diskFiles, ...params.listing.files]),
      ...found.flatMap((problems) =>
        problems.match(
          (paths) => paths,
          (message) => [message],
        ),
      ),
    ],
  }));

const checkListedPaths = (params: {
  readonly cwd: DirectoryPath;
  readonly diskFiles: readonly ProjectPath[];
  readonly exec: ExecRunner;
}): ResultAsync<
  { readonly exitCode: number; readonly problems: readonly string[] },
  InternalError
> =>
  listPathSpellings(params).andThen((listed) =>
    listed.match(
      (listing) => checkListing({ ...params, listing }),
      (message) => okAsync({ exitCode: MISSING_REQUIREMENT_EXIT_CODE, problems: [message] }),
    ),
  );

const checkFiles = (params: {
  readonly cwd: DirectoryPath;
  readonly exec: ExecRunner;
  readonly templates: readonly ConfigTemplate[];
}): ResultAsync<
  { readonly exitCode: number; readonly problems: readonly string[] },
  InternalError
> =>
  listProjectFiles(params.cwd).match(
    (files) =>
      checkListedPaths({ ...params, diskFiles: files }).map(({ exitCode, problems }) => ({
        exitCode,
        problems: [...findLayoutProblems({ ...params, files }), ...problems],
      })),
    (message) => okAsync({ exitCode: VIOLATION_EXIT_CODE, problems: [message] }),
  );

const checkProject = (params: {
  readonly cwd: DirectoryPath;
  readonly fix: boolean;
  readonly exec: ExecRunner;
}): ResultAsync<CheckResult, InternalError> =>
  loadTemplates(params.cwd).match(
    (templates) => {
      const outcomes = listCheckedTemplates(params.cwd, templates).map((template) =>
        params.fix
          ? applyTemplate(params.cwd, template)
          : { written: [], problems: checkTemplate(params.cwd, template) },
      );
      return checkFiles({ ...params, templates: templates.required }).andThen(
        ({ exitCode, problems }) =>
          newConfigResult({
            exitCode,
            written: outcomes.flatMap(({ written }) => written),
            problems: [
              ...outcomes.flatMap((outcome) => outcome.problems),
              ...findWebEntryProblems(params.cwd),
              ...problems,
            ],
          }),
      );
    },
    (message) =>
      newConfigResult({
        exitCode: MISSING_REQUIREMENT_EXIT_CODE,
        written: [],
        problems: [message],
      }).asyncAndThen((check) => okAsync(check)),
  );

export const runConfigCheck = (params: {
  readonly cwd: DirectoryPath;
  readonly fix: boolean;
  readonly exec: ExecRunner;
}): ResultAsync<readonly CheckResult[], InternalError> => {
  if (isKeelItself(params.cwd)) {
    return newSkippedForKeelItself().asyncAndThen((check) => okAsync([check]));
  }
  return isKeelProject(params.cwd) ? checkProject(params).map((check) => [check]) : okAsync([]);
};
