import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

const SWARM_TEMPLATES_PATH = fileURLToPath(
  new URL('../../../.claude/skills/keel-review-loop/swarm-templates.md', import.meta.url),
);

const SUBPROCESS_TIMEOUT_MS = 30_000;
const TEST_REPO = 'tyzerrr/keel';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_OTHER = 'c'.repeat(40);
const SHA_EXCLUDED = 'd'.repeat(40);

type FakeLabel = {
  readonly name: string;
};

type FakePr = {
  readonly number: number;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly headRefOid: string;
  readonly labels: readonly FakeLabel[];
  readonly mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  readonly isCrossRepository: boolean;
  readonly state?: 'OPEN' | 'MERGED' | 'CLOSED';
};

type FakeComment = {
  readonly body: string;
  readonly createdAt: string;
};

type FakeGhFixture = {
  readonly repo: string;
  readonly prs: readonly FakePr[];
  readonly commentsByPr: Readonly<Record<string, readonly FakeComment[]>>;
};

type PythonRunResult = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type ScriptRunResult = PythonRunResult & {
  readonly ghCalls: readonly (readonly string[])[];
};

type ScriptHarness = {
  readonly root: string;
  readonly fakeBinDir: string;
  readonly auditScriptPath: string;
  readonly mergeScriptPath: string;
};

const sharedFunctionsReportSchema = z
  .object({
    shared: z.array(z.string()),
    mismatches: z.array(
      z
        .object({
          name: z.string(),
          audit: z.string(),
          merge: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

const ghCallSchema = z.array(z.string());

const FAKE_GH_SCRIPT = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');

const args = process.argv.slice(2);
const logPath = process.env.FAKE_GH_LOG;
if (logPath) {
  appendFileSync(logPath, JSON.stringify(args) + '\\n', 'utf8');
}

const fixturePath = process.env.FAKE_GH_FIXTURE;
if (!fixturePath) {
  process.stderr.write('FAKE_GH_FIXTURE is not set; args=' + JSON.stringify(args) + '\\n');
  process.exit(1);
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

const readFlagValue = (flag) => {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) {
    return undefined;
  }
  return args[index + 1];
};

const failUnexpected = () => {
  process.stderr.write('unexpected gh invocation: ' + JSON.stringify(args) + '\\n');
  process.exit(1);
};

const parseJsonFields = (fields) => {
  const keys = fields.split(',');
  if (keys.some((key) => key.length === 0)) {
    failUnexpected();
  }
  return keys;
};

const pickJsonFields = (record, keys) => {
  const selected = {};
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      failUnexpected();
    }
    selected[key] = record[key];
  }
  return selected;
};

if (args[0] === 'pr' && args[1] === 'list') {
  const repo = readFlagValue('--repo');
  const state = readFlagValue('--state');
  const limit = readFlagValue('--limit');
  const fields = readFlagValue('--json');
  if (repo !== fixture.repo || state !== 'open' || limit !== '200' || !fields) {
    failUnexpected();
  }
  const keys = parseJsonFields(fields);
  const projected = fixture.prs.map((pr) => pickJsonFields(pr, keys));
  process.stdout.write(JSON.stringify(projected) + '\\n');
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'view') {
  const number = Number(args[2]);
  const repo = readFlagValue('--repo');
  const fields = readFlagValue('--json');
  if (!Number.isInteger(number) || repo !== fixture.repo || !fields) {
    failUnexpected();
  }
  const keys = parseJsonFields(fields);
  const pr = fixture.prs.find((item) => item.number === number);
  if (!pr) {
    failUnexpected();
  }
  process.stdout.write(JSON.stringify(pickJsonFields({ state: 'OPEN', ...pr }, keys)) + '\\n');
  process.exit(0);
}

if (args[0] === 'api' && args[1] === '--paginate') {
  const endpoint = args[2] ?? '';
  const jqFlag = args[3];
  const jqExpr = args[4];
  const prefix = 'repos/' + fixture.repo + '/issues/';
  const suffix = '/comments';
  if (
    !endpoint.startsWith(prefix) ||
    !endpoint.endsWith(suffix) ||
    jqFlag !== '--jq' ||
    !jqExpr
  ) {
    failUnexpected();
  }
  const numberKey = endpoint.slice(prefix.length, endpoint.length - suffix.length);
  if (!Object.prototype.hasOwnProperty.call(fixture.commentsByPr, numberKey)) {
    failUnexpected();
  }
  const comments = fixture.commentsByPr[numberKey];
  const lines = comments.map((comment) => JSON.stringify(comment)).join('\\n');
  process.stdout.write(lines.length > 0 ? lines + '\\n' : '');
  process.exit(0);
}

failUnexpected();
`;

const SHARED_FUNCTION_CHECKER_PY = [
  'import ast, json, pathlib, sys',
  'def read_top_level_functions(path_str):',
  '    source = pathlib.Path(path_str).read_text(encoding="utf-8")',
  '    tree = ast.parse(source, filename=path_str)',
  '    funcs = {}',
  '    for node in tree.body:',
  '        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):',
  '            segment = ast.get_source_segment(source, node)',
  '            if segment is None:',
  '                raise ValueError("missing source segment for " + node.name)',
  '            funcs[node.name] = segment',
  '    return funcs',
  'audit_funcs = read_top_level_functions(sys.argv[1])',
  'merge_funcs = read_top_level_functions(sys.argv[2])',
  'shared = sorted((set(audit_funcs) & set(merge_funcs)) - {"main"})',
  'mismatches = [',
  '    {"name": name, "audit": audit_funcs[name], "merge": merge_funcs[name]}',
  '    for name in shared',
  '    if audit_funcs[name] != merge_funcs[name]',
  ']',
  'print(json.dumps({"shared": shared, "mismatches": mismatches}, ensure_ascii=False))',
].join('\n');

const extractPythonBlocks = (markdown: string): readonly string[] =>
  [...markdown.matchAll(/^```python\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');

const countPythonOpeningFences = (markdown: string): number =>
  [...markdown.matchAll(/^```python$/gm)].length;

const newApprovedComment = (sha: string): FakeComment => ({
  body: `<!-- keel-review sha=${sha} -->\n## keel Review — ✅ マージ可\n`,
  createdAt: '2026-12-29T00:00:00Z',
});

const newPassingPr = (params: {
  readonly number: number;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly headRefOid: string;
  readonly labels?: readonly FakeLabel[];
  readonly mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
}): FakePr => ({
  number: params.number,
  headRefName: params.headRefName,
  baseRefName: params.baseRefName,
  headRefOid: params.headRefOid,
  labels: params.labels ?? [{ name: 'mergable' }],
  mergeable: params.mergeable ?? 'MERGEABLE',
  isCrossRepository: false,
});

const runPython = (
  args: readonly string[],
  envOverrides: Readonly<Record<string, string>>,
): PythonRunResult => {
  const result = spawnSync('python3', [...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...envOverrides,
    },
    timeout: SUBPROCESS_TIMEOUT_MS - 5_000,
  });

  if (result.error !== undefined) {
    expect.fail(
      `python3 の起動に失敗しました (${result.error.message})。Python 3.9 以上が必要です（Nix 環境では flake.nix の devShell を利用してください）。`,
    );
  }

  if (result.signal !== null) {
    expect.fail(`python3 がシグナル ${result.signal} で終了しました (stderr: ${result.stderr})`);
  }

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

const readGhCalls = (logPath: string): readonly (readonly string[])[] => {
  const raw = readFileSync(logPath, 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const parsed = ghCallSchema.safeParse(JSON.parse(line));
      if (!parsed.success) {
        expect.fail(`フェイク gh のログ形式が不正です: ${line}`);
      }
      return parsed.data;
    });
};

const assertReadOnlyGhCalls = (calls: readonly (readonly string[])[]): void => {
  for (const call of calls) {
    const subcommand = `${call[0] ?? ''} ${call[1] ?? ''}`;
    expect(['pr list', 'pr view', 'api --paginate']).toContain(subcommand);
    expect(call).not.toContain('merge');
    expect(call).not.toContain('edit');
  }
};

const newScriptHarness = (pythonBlocks: readonly string[]): ScriptHarness => {
  const [auditSource, mergeSource] = pythonBlocks;
  if (auditSource === undefined || mergeSource === undefined) {
    expect.fail(`python コードブロックが 2 個抽出できませんでした (件数: ${pythonBlocks.length})`);
  }

  const root = mkdtempSync(join(tmpdir(), 'keel-review-loop-scripts-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const fakeBinDir = join(root, 'bin');
  const scriptsDir = join(root, 'scripts');
  mkdirSync(fakeBinDir, { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });

  const auditScriptPath = join(scriptsDir, 'audit.py');
  const mergeScriptPath = join(scriptsDir, 'merge_stack.py');
  const fakeGhPath = join(fakeBinDir, 'gh');

  writeFileSync(auditScriptPath, auditSource, 'utf8');
  writeFileSync(mergeScriptPath, mergeSource, 'utf8');
  writeFileSync(fakeGhPath, FAKE_GH_SCRIPT, 'utf8');
  chmodSync(fakeGhPath, 0o755);

  return {
    root,
    fakeBinDir,
    auditScriptPath,
    mergeScriptPath,
  };
};

const runEmbeddedScript = (params: {
  readonly harness: ScriptHarness;
  readonly script: 'audit' | 'merge';
  readonly cliArgs: readonly string[];
  readonly fixture: FakeGhFixture;
}): ScriptRunResult => {
  const runDir = mkdtempSync(join(params.harness.root, `${params.script}-run-`));
  const fixturePath = join(runDir, 'fixture.json');
  const logPath = join(runDir, 'gh-calls.jsonl');
  writeFileSync(fixturePath, JSON.stringify(params.fixture), 'utf8');
  writeFileSync(logPath, '', 'utf8');

  const nodeBinDir = dirname(process.execPath);
  const currentPath = process.env.PATH ?? '';
  const scriptPath =
    params.script === 'audit' ? params.harness.auditScriptPath : params.harness.mergeScriptPath;

  const result = runPython([scriptPath, ...params.cliArgs], {
    PATH: `${params.harness.fakeBinDir}:${nodeBinDir}:${currentPath}`,
    FAKE_GH_FIXTURE: fixturePath,
    FAKE_GH_LOG: logPath,
  });

  const ghCalls = readGhCalls(logPath);
  assertReadOnlyGhCalls(ghCalls);

  return {
    ...result,
    ghCalls,
  };
};

describe('keel-review-loop embedded python scripts', () => {
  const markdown = readFileSync(SWARM_TEMPLATES_PATH, 'utf8');
  const pythonBlocks = extractPythonBlocks(markdown);

  it('extracts exactly two python blocks with audit first and merge second', () => {
    expect(countPythonOpeningFences(markdown)).toBe(2);
    expect(pythonBlocks).toHaveLength(2);

    const [auditSource, mergeSource] = pythonBlocks;
    expect(auditSource).toBeDefined();
    expect(mergeSource).toBeDefined();
    if (auditSource === undefined || mergeSource === undefined) {
      return;
    }

    expect(auditSource).not.toMatch(/^```/m);
    expect(mergeSource).not.toMatch(/^```/m);

    expect(auditSource).toContain('verify that every open PR has converged');
    expect(auditSource).toContain('--unknown-retries');
    expect(auditSource).not.toContain('--execute');

    expect(mergeSource).toContain('merge a `mergable` stack bottom-up');
    expect(mergeSource).toContain('--execute');
    expect(mergeSource).not.toContain('--unknown-retries');
  });

  it(
    'compiles both extracted python scripts without syntax errors',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const result = runPython(
        ['-m', 'py_compile', harness.auditScriptPath, harness.mergeScriptPath],
        {},
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'keeps every shared top-level helper function identical between audit and merge scripts',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const result = runPython(
        ['-c', SHARED_FUNCTION_CHECKER_PY, harness.auditScriptPath, harness.mergeScriptPath],
        {},
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);

      const parsed = sharedFunctionsReportSchema.safeParse(JSON.parse(result.stdout));
      if (!parsed.success) {
        expect.fail(`共通関数チェックの出力形式が不正です: ${result.stdout}`);
      }
      expect(parsed.data.shared.length).toBeGreaterThan(0);
      expect(parsed.data.mismatches).toEqual([]);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'returns exit code 1 for both audit and merge dry-run when --head-prefix matches 0 of 1 open PR',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [
          newPassingPr({
            number: 200,
            headRefName: 'improve/a',
            baseRefName: 'main',
            headRefOid: SHA_A,
          }),
        ],
        commentsByPr: {},
      };

      const auditResult = runEmbeddedScript({
        harness,
        script: 'audit',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'imporve/'],
        fixture,
      });
      expect(auditResult.status).toBe(1);
      expect(auditResult.stderr).toBe('');
      expect(auditResult.stdout).toContain('対象外の Open PR: 1 件（--head-prefix=imporve/）');
      expect(auditResult.stdout).toContain('#200 improve/a');
      expect(auditResult.stdout).toContain('対象の Open PR が 0 件（--head-prefix=imporve/）');
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);

      const mergeResult = runEmbeddedScript({
        harness,
        script: 'merge',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'imporve/'],
        fixture,
      });
      expect(mergeResult.status).toBe(1);
      expect(mergeResult.stderr).toBe('');
      expect(mergeResult.stdout).toContain('対象外の Open PR: 1 件（--head-prefix=imporve/）');
      expect(mergeResult.stdout).toContain('#200 improve/a');
      expect(mergeResult.stdout).toContain('対象の Open PR が 0 件（--head-prefix=imporve/）');
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'returns exit code 1 when --head-prefix is specified and there are 0 open PRs',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [],
        commentsByPr: {},
      };

      const auditResult = runEmbeddedScript({
        harness,
        script: 'audit',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(auditResult.status).toBe(1);
      expect(auditResult.stderr).toBe('');
      expect(auditResult.stdout).toContain('対象外の Open PR: 0 件（--head-prefix=improve/）');
      expect(auditResult.stdout).toContain('対象の Open PR が 0 件（--head-prefix=improve/）');
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);

      const mergeResult = runEmbeddedScript({
        harness,
        script: 'merge',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(mergeResult.status).toBe(1);
      expect(mergeResult.stderr).toBe('');
      expect(mergeResult.stdout).toContain('対象外の Open PR: 0 件（--head-prefix=improve/）');
      expect(mergeResult.stdout).toContain('対象の Open PR が 0 件（--head-prefix=improve/）');
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'returns exit code 0 for both audit and merge dry-run when --head-prefix is omitted and there are 0 open PRs',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [],
        commentsByPr: {},
      };

      const auditResult = runEmbeddedScript({
        harness,
        script: 'audit',
        cliArgs: ['--repo', TEST_REPO],
        fixture,
      });
      expect(auditResult.status).toBe(0);
      expect(auditResult.stderr).toBe('');
      expect(auditResult.stdout).toContain(`${TEST_REPO}: Open PR は 0 件。監査対象なし。`);
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);

      const mergeResult = runEmbeddedScript({
        harness,
        script: 'merge',
        cliArgs: ['--repo', TEST_REPO],
        fixture,
      });
      expect(mergeResult.status).toBe(0);
      expect(mergeResult.stderr).toBe('');
      expect(mergeResult.stdout).toContain(`${TEST_REPO}: Open PR は 0 件。マージ対象なし。`);
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'audits and plans only matching stacked PRs in bottom-up order while reporting excluded PRs',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [
          newPassingPr({
            number: 102,
            headRefName: 'improve/b',
            baseRefName: 'improve/a',
            headRefOid: SHA_B,
          }),
          newPassingPr({
            number: 201,
            headRefName: 'qa/x',
            baseRefName: 'main',
            headRefOid: SHA_EXCLUDED,
            labels: [{ name: 'risk/high' }],
            mergeable: 'CONFLICTING',
          }),
          newPassingPr({
            number: 101,
            headRefName: 'improve/a',
            baseRefName: 'main',
            headRefOid: SHA_A,
          }),
        ],
        commentsByPr: {
          '101': [newApprovedComment(SHA_A)],
          '102': [newApprovedComment(SHA_B)],
        },
      };

      const auditResult = runEmbeddedScript({
        harness,
        script: 'audit',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(auditResult.status).toBe(0);
      expect(auditResult.stderr).toBe('');
      expect(auditResult.stdout).toContain('対象外の Open PR: 1 件（--head-prefix=improve/）');
      expect(auditResult.stdout).toContain('- #201 qa/x');
      expect(auditResult.stdout).toContain(`#101 [OK] improve/a <- main head=${SHA_A}`);
      expect(auditResult.stdout).toContain(`#102 [OK] improve/b <- improve/a head=${SHA_B}`);
      expect(auditResult.stdout).toContain('スタック構造 [OK] main -> #101 -> #102');
      expect(auditResult.stdout).toContain(
        '監査結果: OK（対象 Open PR 2 件 / 対象外 1 件、--head-prefix=improve/）',
      );
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual([
        'pr list',
        'api --paginate',
        'api --paginate',
      ]);

      const mergeResult = runEmbeddedScript({
        harness,
        script: 'merge',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(mergeResult.status).toBe(0);
      expect(mergeResult.stderr).toBe('');
      expect(mergeResult.stdout).toContain('対象外の Open PR: 1 件（--head-prefix=improve/）');
      expect(mergeResult.stdout).toContain('- #201 qa/x');
      expect(mergeResult.stdout).toContain(
        '[dry-run] マージ計画（底 -> 最上段、2 件、--head-prefix=improve/）',
      );
      const firstIndex = mergeResult.stdout.indexOf(
        `  1. #101 improve/a <- main head=${SHA_A} mergeable=MERGEABLE [OK]`,
      );
      const secondIndex = mergeResult.stdout.indexOf(
        `  2. #102 improve/b <- improve/a head=${SHA_B} mergeable=MERGEABLE [OK]`,
      );
      expect(firstIndex).toBeGreaterThan(-1);
      expect(secondIndex).toBeGreaterThan(firstIndex);
      expect(mergeResult.stdout).toContain('dry-run のため何も変更していない。');
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual([
        'pr list',
        'pr view',
        'api --paginate',
        'pr view',
        'api --paginate',
      ]);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it.each<{
    readonly name: string;
    readonly pr: Readonly<Partial<Pick<FakePr, 'labels' | 'mergeable'>>>;
    readonly comments: readonly FakeComment[];
    readonly problem: string;
    readonly extraAuditOutputs: readonly string[];
  }>([
    {
      name: 'extra risk label',
      pr: { labels: [{ name: 'mergable' }, { name: 'risk/low' }] },
      comments: [newApprovedComment(SHA_A)],
      problem: "labels=['mergable', 'risk/low']",
      extraAuditOutputs: ['risk/* ラベルが残っている'],
    },
    {
      name: 'conflicting',
      pr: { mergeable: 'CONFLICTING' },
      comments: [newApprovedComment(SHA_A)],
      problem: 'mergeable=CONFLICTING',
      extraAuditOutputs: [],
    },
    {
      name: 'stale marker',
      pr: {},
      comments: [newApprovedComment(SHA_OTHER)],
      problem: `最新マーカー sha=${SHA_OTHER} が headRefOid=${SHA_A} と一致しない`,
      extraAuditOutputs: [],
    },
    {
      name: 'missing marker',
      pr: {},
      comments: [],
      problem: 'keel-review マーカー付きコメントがない',
      extraAuditOutputs: [],
    },
    {
      name: 'approval superseded by rejection of the same head',
      pr: {},
      comments: [
        newApprovedComment(SHA_A),
        {
          body: `<!-- keel-review sha=${SHA_A} -->\n## keel Review — ⛔ 要修正\n`,
          createdAt: '2026-12-29T01:00:00Z',
        },
      ],
      problem: '最新 keel-review の判定が ✅ マージ可 ではない',
      extraAuditOutputs: [],
    },
  ])(
    'rejects an unmergeable target PR in both scripts: $name',
    ({ pr, comments, problem, extraAuditOutputs }) => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [
          newPassingPr({
            number: 101,
            headRefName: 'improve/a',
            baseRefName: 'main',
            headRefOid: SHA_A,
            ...pr,
          }),
        ],
        commentsByPr: { '101': comments },
      };
      const cliArgs = ['--repo', TEST_REPO, '--head-prefix', 'improve/'];

      const auditResult = runEmbeddedScript({ harness, script: 'audit', cliArgs, fixture });
      expect(auditResult.status).toBe(1);
      expect(auditResult.stderr).toBe('');
      expect(auditResult.stdout).toContain(problem);
      for (const extra of extraAuditOutputs) {
        expect(auditResult.stdout).toContain(extra);
      }
      expect(auditResult.stdout).toContain('監査結果: NG');
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual([
        'pr list',
        'api --paginate',
      ]);

      const mergeResult = runEmbeddedScript({ harness, script: 'merge', cliArgs, fixture });
      expect(mergeResult.status).toBe(1);
      expect(mergeResult.stderr).toBe('');
      expect(mergeResult.stdout).toContain(problem);
      expect(mergeResult.stdout).toContain('マージを開始しない');
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual([
        'pr list',
        'pr view',
        'api --paginate',
      ]);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'fails audit and merge dry-run with exit code 1 when a target PR is stacked on an excluded PR',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const fixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [
          newPassingPr({
            number: 101,
            headRefName: 'improve/a',
            baseRefName: 'qa/x',
            headRefOid: SHA_A,
          }),
          newPassingPr({
            number: 201,
            headRefName: 'qa/x',
            baseRefName: 'main',
            headRefOid: SHA_EXCLUDED,
          }),
        ],
        commentsByPr: {
          '101': [newApprovedComment(SHA_A)],
        },
      };

      const auditResult = runEmbeddedScript({
        harness,
        script: 'audit',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(auditResult.status).toBe(1);
      expect(auditResult.stdout).toContain('スタック構造 [NG]');
      expect(auditResult.stdout).toContain(
        '対象外ベース: base qa/x は対象外 Open PR #201 の head である',
      );
      expect(auditResult.stdout).toContain('監査結果: NG');
      expect(auditResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual([
        'pr list',
        'api --paginate',
      ]);

      const mergeResult = runEmbeddedScript({
        harness,
        script: 'merge',
        cliArgs: ['--repo', TEST_REPO, '--head-prefix', 'improve/'],
        fixture,
      });
      expect(mergeResult.status).toBe(1);
      expect(mergeResult.stdout).toContain(
        'スタックが main からの一本線ではないため計画を作れない',
      );
      expect(mergeResult.stdout).toContain(
        '対象外ベース: base qa/x は対象外 Open PR #201 の head である',
      );
      expect(mergeResult.ghCalls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['pr list']);
    },
    SUBPROCESS_TIMEOUT_MS,
  );

  it(
    'returns exit code 2 for invalid --head-prefix arguments without calling gh',
    () => {
      const harness = newScriptHarness(pythonBlocks);
      const emptyFixture: FakeGhFixture = {
        repo: TEST_REPO,
        prs: [],
        commentsByPr: {},
      };

      const invalidCases: readonly {
        readonly prefix: string;
        readonly expectedMessage: string;
      }[] = [
        { prefix: '', expectedMessage: '空でない接頭辞を指定してください' },
        { prefix: 'improve/ a', expectedMessage: '空白を含まない接頭辞を指定してください' },
      ];

      const scripts: readonly ('audit' | 'merge')[] = ['audit', 'merge'];

      for (const script of scripts) {
        for (const testCase of invalidCases) {
          const result = runEmbeddedScript({
            harness,
            script,
            cliArgs: ['--repo', TEST_REPO, '--head-prefix', testCase.prefix],
            fixture: emptyFixture,
          });
          expect(result.status).toBe(2);
          expect(result.stderr).toContain(testCase.expectedMessage);
          expect(result.ghCalls).toEqual([]);
        }
      }
    },
    SUBPROCESS_TIMEOUT_MS,
  );
});
