import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { type QaSha, QaShaSchema } from './qa.type.ts';
import { classifyQaDelta, readQaDelta } from './qa-delta.ts';
import { QaChangedFileSchema, type QaDelta } from './qa-delta.type.ts';
import { QaUnverifiedDeltaSchema } from './qa-mark.type.ts';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const REGULAR = '100644';
const EXECUTABLE = '100755';
const ABSENT = '000000';
const LINK = '120000';
const SUBMODULE = '160000';
const SUITE_FILE = 'e2e/qa/clients.list.qa.spec.ts';
const APP_FILE = 'apps/api/src/index.ts';

const newChange = (path: string, oldMode = REGULAR, newMode = REGULAR) =>
  QaChangedFileSchema.parse({ path, oldMode, newMode });

const classifyChanges = (...changes: readonly ReturnType<typeof newChange>[]): QaDelta =>
  classifyQaDelta({ relation: 'ahead', changes });

describe('classifyQaDelta', () => {
  it('同じコミットは none', () => {
    expect(classifyQaDelta({ relation: 'same' })).toEqual({ kind: 'none' });
  });

  it('スイートのファイルの追加・変更・削除だけなら suite', () => {
    expect(
      classifyChanges(
        newChange(SUITE_FILE),
        newChange('e2e/qa/a.qa.spec.ts', ABSENT, REGULAR),
        newChange('e2e/qa/b.qa.spec.ts', EXECUTABLE, ABSENT),
      ),
    ).toEqual({ kind: 'suite' });
  });

  it('コミットは違うが変わったファイルが無いときは、none ではなく suite', () => {
    expect(classifyChanges()).toEqual({ kind: 'suite' });
  });

  it('スイートの外のファイルが 1 つでもあれば other で、そのパスだけを返す', () => {
    expect(
      classifyChanges(newChange(SUITE_FILE), newChange(APP_FILE), newChange('e2e/fixtures.ts')),
    ).toEqual({ kind: 'other', reason: 'not_suite_file', paths: [APP_FILE, 'e2e/fixtures.ts'] });
  });

  it.each([
    ['リンクの追加', ABSENT, LINK],
    ['リンクの削除', LINK, ABSENT],
    ['ファイルからリンクへの変更', REGULAR, LINK],
    ['サブモジュールの追加', ABSENT, SUBMODULE],
    ['サブモジュールの更新', SUBMODULE, SUBMODULE],
  ])('スイートの中でも、%s は other', (_name, oldMode, newMode) => {
    expect(classifyChanges(newChange('e2e/qa/vendor', oldMode, newMode))).toEqual({
      kind: 'other',
      reason: 'not_suite_file',
      paths: ['e2e/qa/vendor'],
    });
  });

  it.each(['644', '1006440', '10064a', '100648'])(
    '6 桁の 8 進でないモード %j は、変更として受けない',
    (mode) => {
      expect(
        QaChangedFileSchema.safeParse({ path: SUITE_FILE, oldMode: mode, newMode: REGULAR })
          .success,
      ).toBe(false);
    },
  );

  it('QA を流したコミットが PR の head を含まないときは other', () => {
    expect(classifyQaDelta({ relation: 'not_descendant' })).toEqual({
      kind: 'other',
      reason: 'not_descendant',
    });
  });
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=keel',
      '-c',
      'user.email=keel@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'protocol.file.allow=always',
      ...args,
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  ).trim();

const commitAll = (cwd: string): QaSha => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'change');
  return QaShaSchema.parse(git(cwd, 'rev-parse', 'HEAD'));
};

const write = (cwd: string, path: string, content = 'export {};\n'): void => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const APP_SOURCE = 'export const listClients = () => ["a", "b", "c"];\n'.repeat(20);

const createRepo = (): { readonly cwd: string; readonly prHeadSha: QaSha } => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-qa-delta-'));
  tempDirs.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  write(cwd, APP_FILE, APP_SOURCE);
  write(cwd, 'e2e/fixtures.ts');
  write(cwd, SUITE_FILE);
  return { cwd, prHeadSha: commitAll(cwd) };
};

const read = (
  params: { readonly cwd: string; readonly prHeadSha: QaSha; readonly testedSha: QaSha },
  exec: ExecRunner = runExec,
) => readQaDelta({ ...params, cwd: DirectoryPathSchema.parse(params.cwd) }, { exec });

const readAfter = async (change: (cwd: string) => void): Promise<QaDelta> => {
  const { cwd, prHeadSha } = createRepo();
  change(cwd);
  return (await read({ cwd, prHeadSha, testedSha: commitAll(cwd) }))._unsafeUnwrap();
};

const OID_BYTES = 20;
const COMMIT_DATA_BYTES = 36;

const readChunkOffset = (graph: Buffer, id: string): number => {
  const entries = Array.from({ length: graph.readUInt8(6) + 1 }, (_, index) => 8 + index * 12);
  const at = entries.find((entry) => graph.toString('latin1', entry, entry + 4) === id) ?? 0;
  return Number(graph.readBigUInt64BE(at + 4));
};

const forgeParentInCommitGraph = (cwd: string, child: QaSha, parent: QaSha): void => {
  git(cwd, '-c', 'commitGraph.generationVersion=1', 'commit-graph', 'write', '--reachable');
  const file = join(cwd, '.git/objects/info/commit-graph');
  const graph = readFileSync(file);
  const names = readChunkOffset(graph, 'OIDL');
  const data = readChunkOffset(graph, 'CDAT');
  const indexOf = (sha: QaSha): number =>
    graph.subarray(names, data).indexOf(Buffer.from(sha, 'hex')) / OID_BYTES;
  const entry = data + indexOf(child) * COMMIT_DATA_BYTES;
  graph.writeUInt32BE(indexOf(parent), entry + OID_BYTES);
  graph.writeUInt32BE(8 + (graph.readUInt32BE(entry + OID_BYTES + 8) % 4), entry + OID_BYTES + 8);
  chmodSync(file, 0o644);
  writeFileSync(file, graph);
};

const outside = (...paths: readonly string[]) => ({
  kind: 'other',
  reason: 'not_suite_file',
  paths,
});

describe('readQaDelta（実際の git）', () => {
  it('同じコミットは none で、git を呼ばない', async () => {
    const { cwd, prHeadSha } = createRepo();
    const result = await read({ cwd, prHeadSha, testedSha: prHeadSha }, () =>
      errAsync(newInternalError('git を呼んだ')),
    );
    expect(result._unsafeUnwrap()).toEqual({ kind: 'none' });
  });

  it('スイートだけを足したコミットは suite で、印の delta に使える値になる', async () => {
    const delta = await readAfter((cwd) => {
      write(cwd, 'e2e/qa/請求書 一覧.qa.spec.ts');
      write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    });
    expect(delta).toEqual({ kind: 'suite' });
    expect(QaUnverifiedDeltaSchema.safeParse(delta.kind).success).toBe(true);
  });

  it('空のコミットは suite', async () => {
    expect(await readAfter(() => undefined)).toEqual({ kind: 'suite' });
  });

  it('変更して元に戻した後のコミットは、途中の変更を数えずに suite', async () => {
    const delta = await readAfter((cwd) => {
      write(cwd, APP_FILE, 'export {};\n');
      commitAll(cwd);
      write(cwd, APP_FILE, APP_SOURCE);
    });
    expect(delta).toEqual({ kind: 'suite' });
  });

  it('アプリの変更とスイートの変更が混ざれば other', async () => {
    const delta = await readAfter((cwd) => {
      write(cwd, SUITE_FILE, 'export const changed = 1;\n');
      write(cwd, APP_FILE, 'export {};\n');
      write(cwd, 'e2e/fixtures.ts', 'export const changed = 1;\n');
    });
    expect(delta).toEqual(outside(APP_FILE, 'e2e/fixtures.ts'));
  });

  it('アプリのファイルをスイートへ移した変更は、元のパスを見て other', async () => {
    const delta = await readAfter((cwd) => {
      git(cwd, 'config', 'diff.renames', 'copies');
      renameSync(join(cwd, APP_FILE), join(cwd, 'e2e/qa/moved.ts'));
    });
    expect(delta).toEqual(outside(APP_FILE));
  });

  it('スイートのファイルをアプリへ移した変更は、先のパスを見て other', async () => {
    const delta = await readAfter((cwd) => {
      git(cwd, 'config', 'diff.renames', 'copies');
      renameSync(join(cwd, SUITE_FILE), join(cwd, 'apps/api/src/moved.ts'));
    });
    expect(delta).toEqual(outside('apps/api/src/moved.ts'));
  });

  it('アプリのファイルの実行の権限だけの変更も other', async () => {
    const delta = await readAfter((cwd) => {
      chmodSync(join(cwd, APP_FILE), 0o755);
    });
    expect(delta).toEqual(outside(APP_FILE));
  });

  it('スイートの中のリンクは other', async () => {
    const delta = await readAfter((cwd) => {
      symlinkSync('../../apps', join(cwd, 'e2e/qa/apps'));
    });
    expect(delta).toEqual(outside('e2e/qa/apps'));
  });

  it('サブモジュールの更新は、無視する設定があっても other', async () => {
    const library = createRepo();
    const { cwd } = createRepo();
    git(cwd, 'submodule', 'add', '-q', library.cwd, 'packages/library');
    git(cwd, 'config', '-f', '.gitmodules', 'submodule.packages/library.ignore', 'all');
    git(cwd, 'config', 'submodule.packages/library.ignore', 'all');
    git(cwd, 'config', 'diff.ignoreSubmodules', 'all');
    const prHeadSha = commitAll(cwd);
    write(library.cwd, APP_FILE, 'export {};\n');
    const updated = commitAll(library.cwd);
    git(cwd, 'update-index', '--cacheinfo', `${SUBMODULE},${updated},packages/library`);
    git(cwd, 'commit', '-q', '-m', 'bump');
    const testedSha = QaShaSchema.parse(git(cwd, 'rev-parse', 'HEAD'));

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual(
      outside('packages/library'),
    );
  });

  it('下のディレクトリから呼んでも、相対表示の設定があっても、リポジトリ全体の変更を見る', async () => {
    const { cwd, prHeadSha } = createRepo();
    git(cwd, 'config', 'diff.relative', 'true');
    write(cwd, APP_FILE, 'export {};\n');
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);

    expect((await read({ cwd: join(cwd, 'e2e'), prHeadSha, testedSha }))._unsafeUnwrap()).toEqual(
      outside(APP_FILE),
    );
  });

  it('git replace でコミットを差し替えても、元のコミットの変更を見る', async () => {
    const { cwd, prHeadSha } = createRepo();
    write(cwd, APP_FILE, 'export {};\n');
    const testedSha = commitAll(cwd);
    git(cwd, 'replace', testedSha, prHeadSha);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual(outside(APP_FILE));
  });

  it('PR の head が QA のコミットより先へ進んでいれば other', async () => {
    const { cwd, prHeadSha: testedSha } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const prHeadSha = commitAll(cwd);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({
      kind: 'other',
      reason: 'not_descendant',
    });
  });

  it('履歴が分かれていれば、スイートだけの差でも other', async () => {
    const { cwd, prHeadSha: base } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);
    git(cwd, 'checkout', '-q', '-b', 'side', base);
    const prHeadSha = commitAll(cwd);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({
      kind: 'other',
      reason: 'not_descendant',
    });
  });

  it('コミットと同じ名前のファイルがあっても、コミットとして比べる', async () => {
    const { cwd, prHeadSha } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);
    write(cwd, prHeadSha);
    write(cwd, testedSha);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({ kind: 'suite' });
  });

  it('.git/info/grafts で親を書き足しても、元の履歴で比べる', async () => {
    const { cwd, prHeadSha } = createRepo();
    git(cwd, 'checkout', '-q', '--orphan', 'unrelated');
    write(cwd, 'e2e/qa/added.qa.spec.ts');
    const testedSha = commitAll(cwd);
    mkdirSync(join(cwd, '.git/info'), { recursive: true });
    writeFileSync(join(cwd, '.git/info/grafts'), `${testedSha} ${prHeadSha}\n`);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({
      kind: 'other',
      reason: 'not_descendant',
    });
  });

  it('コミットグラフのファイルで親を書き足しても、元の履歴で比べる', async () => {
    const { cwd, prHeadSha } = createRepo();
    git(cwd, 'checkout', '-q', '--orphan', 'unrelated');
    write(cwd, 'e2e/qa/added.qa.spec.ts');
    const testedSha = commitAll(cwd);
    forgeParentInCommitGraph(cwd, testedSha, prHeadSha);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({
      kind: 'other',
      reason: 'not_descendant',
    });
  });

  it('ID の桁数が違えば、その名前のタグがあっても、コミットと読まずに失敗を返す', async () => {
    const { cwd, prHeadSha } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);
    const tag = QaShaSchema.parse('f'.repeat(64));
    git(cwd, 'update-ref', `refs/tags/${tag}`, testedSha);
    const forged = await read({ cwd, prHeadSha, testedSha: tag });
    git(cwd, 'update-ref', `refs/tags/${tag}`, prHeadSha);
    const reversed = await read({ cwd, prHeadSha: tag, testedSha });

    expect([forged, reversed].map((result) => result._unsafeUnwrapErr())).toEqual([
      { code: 'commits_not_comparable' },
      { code: 'commits_not_comparable' },
    ]);
  });

  it('手元に無いコミットは、other と決めずに失敗を返す', async () => {
    const { cwd, prHeadSha } = createRepo();
    const missing = QaShaSchema.parse('1'.repeat(40));

    expect((await read({ cwd, prHeadSha, testedSha: missing }))._unsafeUnwrapErr()).toEqual({
      code: 'commits_not_comparable',
    });
  });
});

const HEAD = QaShaSchema.parse('a'.repeat(40));
const TESTED = QaShaSchema.parse('b'.repeat(40));

const newFakeGit =
  (diff: { readonly exitCode?: number; readonly stdout?: string }): ExecRunner =>
  (params) => {
    const exitCode = params.args.some((arg) => arg === 'merge-base') ? 0 : (diff.exitCode ?? 0);
    return okAsync(
      CheckResultSchema.parse({
        status: exitCode === 0 ? 'passed' : 'failed',
        ok: exitCode === 0,
        name: params.name,
        durationMs: 1,
        exitCode,
        stdout: diff.stdout ?? '',
        stderr: '',
      }),
    );
  };

const OBJECTS = `${'c'.repeat(40)} ${'d'.repeat(40)}`;

const newRawChange = (oldObject: string, newObject: string): string =>
  `:100644 100644 ${oldObject} ${newObject} M\0${SUITE_FILE}\0`;

describe('readQaDelta（git の失敗と、読めない出力）', () => {
  const request = { cwd: '/repo', prHeadSha: HEAD, testedSha: TESTED };

  it('祖先の関係も差分も、設定と手元の書き換えに左右されない引数で調べる', async () => {
    const calls: ExecParams[] = [];
    await read(request, (params) => {
      calls.push(params);
      return newFakeGit({})(params);
    });
    const isolated = [
      'GIT_GRAFT_FILE=/dev/null',
      'git',
      '--no-pager',
      '--no-replace-objects',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.commitGraph=false',
    ];
    const shared = { name: 'git', command: 'env', cwd: '/repo', timeoutMs: 60_000 };

    expect(calls).toEqual([
      { ...shared, args: [...isolated, 'merge-base', '--is-ancestor', HEAD, TESTED] },
      {
        ...shared,
        args: [
          ...isolated,
          'diff-tree',
          '-r',
          '-z',
          '--raw',
          '--no-abbrev',
          '--no-renames',
          '--no-relative',
          '--ignore-submodules=none',
          HEAD,
          TESTED,
          '--',
        ],
      },
    ]);
  });

  it('git を実行できなければ git_unavailable', async () => {
    const result = await read(request, () => errAsync(newInternalError('spawn failed')));
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'git_unavailable' });
  });

  it('git が見つからなければ、コミットが無いとは言わずに git_unavailable', async () => {
    const result = await read(request, (params) =>
      newFakeGit({ exitCode: 127 })({ ...params, args: [] }),
    );
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'git_unavailable' });
  });

  it('差分を取れなければ diff_unavailable', async () => {
    const result = await read(request, newFakeGit({ exitCode: 128 }));
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'diff_unavailable' });
  });

  it('64 桁の ID の差分も読める', async () => {
    const stdout = newRawChange('c'.repeat(64), 'd'.repeat(64));
    const long = {
      cwd: '/repo',
      prHeadSha: QaShaSchema.parse('a'.repeat(64)),
      testedSha: QaShaSchema.parse('b'.repeat(64)),
    };
    expect((await read(long, newFakeGit({ stdout })))._unsafeUnwrap()).toEqual({ kind: 'suite' });
  });

  it('ファイルの種類の変更（状態 T）も読める', async () => {
    const stdout = `:100644 120000 ${OBJECTS} T\0${SUITE_FILE}\0`;
    expect((await read(request, newFakeGit({ stdout })))._unsafeUnwrap()).toEqual(
      outside(SUITE_FILE),
    );
  });

  it.each([
    ['パスが無い', `:100644 100644 ${OBJECTS} M\0`],
    ['空のパス', `:100644 100644 ${OBJECTS} M\0\0`],
    ['見出しの形が違う', `${SUITE_FILE}\0${SUITE_FILE}\0`],
    ['見出しの前に余分な文字がある', `x:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['ID が大文字', newRawChange('C'.repeat(40), 'D'.repeat(40))],
    ['状態の文字を知らない', `:100644 100644 ${OBJECTS} X\0${SUITE_FILE}\0`],
    ['状態に数が付く', `:100644 100644 ${OBJECTS} M100\0${SUITE_FILE}\0`],
    ['元の ID が 16 進でない', newRawChange('z'.repeat(40), 'd'.repeat(40))],
    ['先の ID が 16 進でない', newRawChange('c'.repeat(40), 'z'.repeat(40))],
    ['元の ID が 1 桁足りない', newRawChange('c'.repeat(39), 'd'.repeat(40))],
    ['先の ID が 1 桁多い', newRawChange('c'.repeat(40), 'd'.repeat(41))],
    ['終わりの区切りが無い', `:100644 100644 ${OBJECTS} M\0${SUITE_FILE}`],
    [
      '途中の見出しで切れた',
      `:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0:100644 100644 ${OBJECTS} M`,
    ],
    [
      '名前の変更の形（パスが 2 つ）',
      `:100644 100644 ${OBJECTS} R100\0${APP_FILE}\0${SUITE_FILE}\0`,
    ],
  ])('%s 出力は、suite と読まずに diff_malformed', async (_name, stdout) => {
    const result = await read(request, newFakeGit({ stdout }));
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'diff_malformed' });
  });
});
