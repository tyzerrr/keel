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
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { type QaSha, QaShaSchema } from './qa.type.ts';
import { classifyQaDelta, readQaDelta } from './qa-delta.ts';
import {
  QaChangedFileSchema,
  type QaDelta,
  type QaFileMode,
  QaFileModeSchema,
} from './qa-delta.type.ts';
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

const CHARS = Array.from({ length: 0x300 }, (_, code) => String.fromCharCode(code));

const newChange = (path: string, oldMode = REGULAR, newMode = REGULAR) =>
  QaChangedFileSchema.parse({ path, oldMode, newMode });

const classifyChanges = (...changes: readonly ReturnType<typeof newChange>[]): QaDelta =>
  classifyQaDelta({ relation: 'ahead', changes });

const outside = (...paths: readonly string[]) => ({
  kind: 'other',
  reason: 'not_suite_file',
  paths,
});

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
    ['ディレクトリの形', ABSENT, '040000'],
    ['通常のファイルに似た古い形', REGULAR, '100664'],
    ['読み書きだけの古い形', REGULAR, '100600'],
    ['元が通常のファイルに似た古い形', '100664', REGULAR],
  ])('スイートの中でも、%s は other', (_name, oldMode, newMode) => {
    expect(classifyChanges(newChange('e2e/qa/vendor', oldMode, newMode))).toEqual({
      kind: 'other',
      reason: 'not_suite_file',
      paths: ['e2e/qa/vendor'],
    });
  });

  it('スイートの中でも、元か先のモードが、無し・通常・実行できるファイルのどれでもなければ other', () => {
    const digits = Array.from({ length: 8 ** 3 }, (_, index) => index.toString(8).padStart(3, '0'));
    const modes = new Set([
      ...digits.map((permission) => `100${permission}`),
      ...digits.flatMap((type) =>
        ['000', '644', '755'].map((permission) => `${type}${permission}`),
      ),
    ]);
    const listSuiteModes = (toChange: (mode: string) => ReturnType<typeof newChange>) =>
      [...modes].filter((mode) => classifyChanges(toChange(mode)).kind === 'suite');
    const suiteModes = [REGULAR, EXECUTABLE, ABSENT];

    suiteModes.forEach((other) => {
      expect(listSuiteModes((mode) => newChange(SUITE_FILE, mode, other))).toEqual(suiteModes);
      expect(listSuiteModes((mode) => newChange(SUITE_FILE, other, mode))).toEqual(suiteModes);
    });
  });

  it.each([
    'e2e/qa-extra/a.ts',
    'E2E/qa/a.ts',
    'apps/e2e/qa/a.ts',
    'e2e/qa/../../apps/a.ts',
    'e2e/qa/',
    'e2e/qa',
  ])('スイートの置き場所に似ているだけの %j は other', (path) => {
    expect(classifyChanges(newChange(path))).toEqual(outside(path));
  });

  it('スイートの外の変更が何番目にあっても other', () => {
    const suite = Array.from({ length: 4 }, (_, index) => newChange(`e2e/qa/${index}.qa.spec.ts`));
    Array.from({ length: 5 }, (_, at) => at).forEach((at) => {
      expect(
        classifyChanges(...suite.slice(0, at), newChange(APP_FILE), ...suite.slice(at)),
      ).toEqual(outside(APP_FILE));
    });
  });

  it('スイートの外のパスは、数を減らさず、順番も重なりも変えずに返す', () => {
    const paths = Array.from({ length: 1200 }, (_, index) => `apps/${1200 - index}.ts`);
    const all = [...paths, APP_FILE, APP_FILE, 'apps/1200.ts'];
    expect(classifyChanges(...all.map((path) => newChange(path)))).toEqual(outside(...all));
  });

  it('スイートの外のパスは、長くても、文字の組み立て方が違っても、同じ文字のまま返す', () => {
    const paths = [`apps/${'a'.repeat(5000)}.ts`, 'apps/caf\u00e9.ts', 'apps/cafe\u0301.ts'];
    paths.forEach((path) => {
      expect(classifyChanges(newChange(path))).toEqual(outside(path));
    });
    expect(new Set(paths).size).toBe(3);
  });

  it('同じパスの変更が 2 つあれば、どちらの順番でも両方を見る', () => {
    const link = newChange(SUITE_FILE, REGULAR, LINK);
    expect(classifyChanges(link, newChange(SUITE_FILE))).toEqual(outside(SUITE_FILE));
    expect(classifyChanges(newChange(SUITE_FILE), link)).toEqual(outside(SUITE_FILE));
  });

  it.each(['644', '00644', '1006440', '10064a', '100648', 'x100644', '100644\n', 'x\n100644'])(
    '6 桁の 8 進でないモード %j は、変更として受けない',
    (mode) => {
      expect(
        QaChangedFileSchema.safeParse({ path: SUITE_FILE, oldMode: mode, newMode: REGULAR })
          .success,
      ).toBe(false);
    },
  );

  it('モードに使える文字は、どの桁でも 0 から 7 だけで、変更は後から書き換えられない', () => {
    Array.from({ length: 6 }, (_, at) => at).forEach((at) => {
      const accepted = CHARS.filter(
        (char) =>
          QaFileModeSchema.safeParse(`${'1'.repeat(at)}${char}${'1'.repeat(5 - at)}`).success,
      );
      expect(accepted).toEqual([...'01234567']);
    });
    expect(Object.isFrozen(newChange(SUITE_FILE))).toBe(true);
    expectTypeOf<string>().not.toExtend<QaFileMode>();
  });

  it('知らない項目の付いた変更は受けない', () => {
    expect(
      QaChangedFileSchema.safeParse({
        path: SUITE_FILE,
        oldMode: REGULAR,
        newMode: REGULAR,
        status: 'M',
      }).success,
    ).toBe(false);
  });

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

const createRepo = (
  objectFormat: 'sha1' | 'sha256' = 'sha1',
): { readonly cwd: string; readonly prHeadSha: QaSha } => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-qa-delta-'));
  tempDirs.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main', `--object-format=${objectFormat}`);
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

  it('2 つの ID の桁数がどちらもリポジトリと違えば、その名前のタグがあっても失敗を返す', async () => {
    const { cwd, prHeadSha } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);
    const headTag = QaShaSchema.parse('e'.repeat(64));
    const testedTag = QaShaSchema.parse('f'.repeat(64));
    git(cwd, 'update-ref', `refs/tags/${headTag}`, prHeadSha);
    git(cwd, 'update-ref', `refs/tags/${testedTag}`, testedSha);

    expect(
      (await read({ cwd, prHeadSha: headTag, testedSha: testedTag }))._unsafeUnwrapErr(),
    ).toEqual({ code: 'commits_not_comparable' });
  });

  it('SHA-256 のリポジトリでも同じに答え、40 桁の名前のタグは受けない', async () => {
    const { cwd, prHeadSha } = createRepo('sha256');
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    const testedSha = commitAll(cwd);
    const headTag = QaShaSchema.parse('e'.repeat(40));
    const testedTag = QaShaSchema.parse('f'.repeat(40));
    git(cwd, 'update-ref', `refs/tags/${headTag}`, prHeadSha);
    git(cwd, 'update-ref', `refs/tags/${testedTag}`, testedSha);

    expect((await read({ cwd, prHeadSha, testedSha }))._unsafeUnwrap()).toEqual({ kind: 'suite' });
    expect(
      (await read({ cwd, prHeadSha: headTag, testedSha: testedTag }))._unsafeUnwrapErr(),
    ).toEqual({ code: 'commits_not_comparable' });
  });

  it('タグのオブジェクトの ID は、コミットの ID として受けない', async () => {
    const { cwd, prHeadSha } = createRepo();
    write(cwd, SUITE_FILE, 'export const changed = 1;\n');
    commitAll(cwd);
    git(cwd, '-c', 'tag.gpgSign=false', 'tag', '-a', '-m', 'tested', 'tested');
    const tagObject = QaShaSchema.parse(git(cwd, 'rev-parse', 'refs/tags/tested'));

    expect((await read({ cwd, prHeadSha, testedSha: tagObject }))._unsafeUnwrapErr()).toEqual({
      code: 'commits_not_comparable',
    });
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

type FakeAnswer = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

const newFakeGit =
  (
    diff: FakeAnswer,
    lookups: { readonly resolve?: FakeAnswer; readonly ancestry?: FakeAnswer } = {},
  ): ExecRunner =>
  (params) => {
    const isCalled = (subcommand: string): boolean => params.args.some((arg) => arg === subcommand);
    const commits = params.args
      .filter((arg) => arg.endsWith('^{commit}'))
      .map((arg) => arg.slice(0, -'^{commit}'.length));
    const {
      exitCode = 0,
      stdout = '',
      stderr = '',
    } = isCalled('rev-parse')
      ? { stdout: commits.join('\n'), ...lookups.resolve }
      : isCalled('merge-base')
        ? { ...lookups.ancestry }
        : diff;
    return okAsync(
      CheckResultSchema.parse({
        status: exitCode === 0 ? 'passed' : 'failed',
        ok: exitCode === 0,
        name: params.name,
        durationMs: 1,
        exitCode,
        stdout,
        stderr,
      }),
    );
  };

const SUBCOMMANDS = ['rev-parse', 'merge-base', 'diff-tree'];
const OBJECTS = `${'c'.repeat(40)} ${'d'.repeat(40)}`;

const newRawHeader = (newPart: (part: string, index: number) => string): string =>
  `${['100644', '100644', ...OBJECTS.split(' '), 'M']
    .map((part, index) => (index === 0 ? `:${part}` : newPart(part, index)))
    .join('')}\0${SUITE_FILE}\0`;

const newRawChange = (oldObject: string, newObject: string): string =>
  `:100644 100644 ${oldObject} ${newObject} M\0${SUITE_FILE}\0`;

describe('readQaDelta（git の失敗と、読めない出力）', () => {
  const request = { cwd: '/repo', prHeadSha: HEAD, testedSha: TESTED };

  it('コミットの ID も祖先の関係も差分も、設定と手元の書き換えに左右されない引数で調べる', async () => {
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
      { ...shared, args: [...isolated, 'rev-parse', `${HEAD}^{commit}`, `${TESTED}^{commit}`] },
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

  it.each([
    ['rev-parse', ['rev-parse']],
    ['merge-base', ['rev-parse', 'merge-base']],
    ['diff-tree', ['rev-parse', 'merge-base', 'diff-tree']],
  ])('%s だけを実行できなくても git_unavailable で、先へ進まない', async (broken, expected) => {
    const called: string[] = [];
    const result = await read(request, (params) => {
      const subcommand = SUBCOMMANDS.find((name) => params.args.some((arg) => arg === name)) ?? '';
      called.push(subcommand);
      return subcommand === broken
        ? errAsync(newInternalError('spawn failed'))
        : newFakeGit({})(params);
    });
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'git_unavailable' });
    expect(called).toEqual(expected);
  });

  it.each([
    {
      name: 'コミットの ID の確かめ（答えが読める）',
      newGit: (answer: FakeAnswer) => newFakeGit({}, { resolve: answer }),
      answerOf: (): unknown => ({ code: 'commits_not_comparable' }),
    },
    {
      name: 'コミットの ID の確かめ（出力が空）',
      newGit: (answer: FakeAnswer) => newFakeGit({}, { resolve: { stdout: '', ...answer } }),
      answerOf: (): unknown => ({ code: 'commits_not_comparable' }),
    },
    {
      name: '祖先の判定',
      newGit: (answer: FakeAnswer) => newFakeGit({}, { ancestry: answer }),
      answerOf: (exitCode: number): unknown =>
        exitCode === 1
          ? { kind: 'other', reason: 'not_descendant' }
          : { code: 'commits_not_comparable' },
    },
    {
      name: '祖先の判定（出力がある）',
      newGit: (answer: FakeAnswer) => newFakeGit({}, { ancestry: { stdout: HEAD, ...answer } }),
      answerOf: (exitCode: number): unknown =>
        exitCode === 1
          ? { kind: 'other', reason: 'not_descendant' }
          : { code: 'commits_not_comparable' },
    },
    {
      name: '差分（出力が読める）',
      newGit: (answer: FakeAnswer) =>
        newFakeGit({ stdout: newRawChange('c'.repeat(40), 'd'.repeat(40)), ...answer }),
      answerOf: (): unknown => ({ code: 'diff_unavailable' }),
    },
    {
      name: '差分（出力が空）',
      newGit: (answer: FakeAnswer) => newFakeGit(answer),
      answerOf: (): unknown => ({ code: 'diff_unavailable' }),
    },
    {
      name: '差分（出力が読めない）',
      newGit: (answer: FakeAnswer) => newFakeGit({ stdout: 'x', ...answer }),
      answerOf: (): unknown => ({ code: 'diff_unavailable' }),
    },
  ])(
    '$name の git が 0 のほかで終われば、どの終了コードでも成功と読まず、種類だけの失敗を返す',
    async ({ newGit, answerOf }) => {
      const exitCodes = Array.from({ length: 300 }, (_, index) => index + 1);
      const answers = await Promise.all(
        exitCodes.map(async (exitCode) =>
          (await read(request, newGit({ exitCode }))).match(
            (delta): unknown => delta,
            (issue): unknown => issue,
          ),
        ),
      );
      expect(answers).toEqual(
        exitCodes.map((exitCode) =>
          exitCode === 127 ? { code: 'git_unavailable' } : answerOf(exitCode),
        ),
      );
    },
  );

  it('標準エラー出力は、答えとして読まない', async () => {
    const ids = `${HEAD}\n${TESTED}`;
    const unresolved = newFakeGit({}, { resolve: { stdout: '', stderr: ids } });
    expect((await read(request, unresolved))._unsafeUnwrapErr()).toEqual({
      code: 'commits_not_comparable',
    });
    const warning = { stderr: `:100644 100644 ${OBJECTS} M\0${APP_FILE}\0` };
    const warned = newFakeGit(warning, { resolve: warning, ancestry: warning });
    expect((await read(request, warned))._unsafeUnwrap()).toEqual({ kind: 'suite' });
  });

  it('祖先の判定は、出力でなく終了コードで決める', async () => {
    const answers = [{ stdout: 'x' }, { exitCode: 1, stdout: HEAD }];
    const deltas = await Promise.all(
      answers.map(async (ancestry) =>
        (await read(request, newFakeGit({}, { ancestry })))._unsafeUnwrap(),
      ),
    );
    expect(deltas).toEqual([{ kind: 'suite' }, { kind: 'other', reason: 'not_descendant' }]);
  });

  it.each([
    ['何も答えない', ''],
    ['1 つ目しか答えない', HEAD],
    ['2 つ目しか答えない', TESTED],
    ['順番が逆', `${TESTED}\n${HEAD}`],
    ['1 つ目が違う', `${'c'.repeat(40)}\n${TESTED}`],
    ['2 つ目が違う', `${HEAD}\n${'c'.repeat(40)}`],
    ['1 つ目が大文字', `${HEAD.toUpperCase()}\n${TESTED}`],
    ['2 つ目が大文字', `${HEAD}\n${TESTED.toUpperCase()}`],
    ['前に空白がある', ` ${HEAD}\n${TESTED}`],
    ['後ろに改行がある', `${HEAD}\n${TESTED}\n`],
    ['間に空の行がある', `${HEAD}\n\n${TESTED}`],
    ['改行の形が違う', `${HEAD}\r\n${TESTED}`],
    ['空白で区切る', `${HEAD} ${TESTED}`],
    ['前に別の行がある', `${'c'.repeat(40)}\n${HEAD}\n${TESTED}`],
    ['後ろに別の行がある', `${HEAD}\n${TESTED}\n${'c'.repeat(40)}`],
  ])('コミットの ID の答えが「%s」なら、比べずに失敗', async (_name, stdout) => {
    const result = await read(request, newFakeGit({}, { resolve: { stdout } }));
    expect(result._unsafeUnwrapErr()).toEqual({ code: 'commits_not_comparable' });
  });

  it('一方がもう一方の前半と同じ ID でも、同じコミットとは読まない', async () => {
    const prefix = QaShaSchema.parse('a'.repeat(40));
    const long = QaShaSchema.parse('a'.repeat(64));
    const kinds = await Promise.all(
      [
        { ...request, prHeadSha: prefix, testedSha: long },
        { ...request, prHeadSha: long, testedSha: prefix },
      ].map(async (pair) => (await read(pair, newFakeGit({})))._unsafeUnwrap()),
    );
    expect(kinds).toEqual([{ kind: 'suite' }, { kind: 'suite' }]);
  });

  it('64 桁の ID でも、祖先でなければ other', async () => {
    const long = {
      cwd: '/repo',
      prHeadSha: QaShaSchema.parse('a'.repeat(64)),
      testedSha: QaShaSchema.parse('b'.repeat(64)),
    };
    const result = await read(long, newFakeGit({}, { ancestry: { exitCode: 1 } }));
    expect(result._unsafeUnwrap()).toEqual({ kind: 'other', reason: 'not_descendant' });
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

  it('状態の文字は A・D・M・T だけを読み、ほかの 1 文字はどれも diff_malformed', async () => {
    const letters = Array.from({ length: 0x180 }, (_, code) => String.fromCharCode(code));
    const results = await Promise.all(
      letters.map(async (status) => {
        const stdout = `:100644 100644 ${OBJECTS} ${status}\0${SUITE_FILE}\0`;
        return (await read(request, newFakeGit({ stdout }))).match(
          (delta): unknown => delta,
          (issue): unknown => issue,
        );
      }),
    );
    expect(results).toEqual(
      letters.map((status) =>
        ['A', 'D', 'M', 'T'].includes(status) ? { kind: 'suite' } : { code: 'diff_malformed' },
      ),
    );
  });

  it.each([40, 64])(
    '見出しの ID（%i 桁）に使える文字は、0 から 9 と a から f だけ',
    async (length) => {
      const other = 'd'.repeat(length);
      const acceptedIn = async (toChange: (id: string) => string) => {
        const results = await Promise.all(
          CHARS.map((char) =>
            read(request, newFakeGit({ stdout: toChange(`${'c'.repeat(length - 1)}${char}`) })),
          ),
        );
        return CHARS.filter((_, index) => results[index]?.isOk());
      };
      expect(await acceptedIn((id) => newRawChange(id, other))).toEqual([...'0123456789abcdef']);
      expect(await acceptedIn((id) => newRawChange(other, id))).toEqual([...'0123456789abcdef']);
    },
  );

  it.each([LINK, SUBMODULE, '100664'])(
    '差分の元と先のどちらのモードが %s でも other',
    async (mode) => {
      const deltas = await Promise.all(
        [`${mode} ${REGULAR}`, `${REGULAR} ${mode}`].map(async (modes) => {
          const stdout = `:${modes} ${OBJECTS} T\0${SUITE_FILE}\0`;
          return (await read(request, newFakeGit({ stdout })))._unsafeUnwrap();
        }),
      );
      expect(deltas).toEqual([outside(SUITE_FILE), outside(SUITE_FILE)]);
    },
  );

  it('差分のパスは、空白・改行・引用符・見出しに似た形もそのまま返し、1 つも落とさない', async () => {
    const paths = [
      ' apps/a.ts ',
      'apps/\nb.ts',
      '"apps/c.ts"',
      `:100644 100644 ${OBJECTS} M`,
      'apps/請求書.ts',
      ...Array.from({ length: 1200 }, (_, index) => `apps/${index}.ts`),
    ];
    const stdout = paths.map((path) => `:100644 100644 ${OBJECTS} M\0${path}\0`).join('');
    expect((await read(request, newFakeGit({ stdout })))._unsafeUnwrap()).toEqual(
      outside(...paths),
    );
  });

  it('同じパスの行が 2 つあれば、どちらの順番でも両方を見る', async () => {
    const link = `:${REGULAR} ${LINK} ${OBJECTS} T\0${SUITE_FILE}\0`;
    const regular = `:${REGULAR} ${REGULAR} ${OBJECTS} M\0${SUITE_FILE}\0`;
    const deltas = await Promise.all(
      [`${link}${regular}`, `${regular}${link}`].map(async (stdout) =>
        (await read(request, newFakeGit({ stdout })))._unsafeUnwrap(),
      ),
    );
    expect(deltas).toEqual([outside(SUITE_FILE), outside(SUITE_FILE)]);
  });

  it('何番目の見出しが読めなくても diff_malformed', async () => {
    const valid = `:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`;
    const broken = `:100644 100644 ${OBJECTS} X\0${SUITE_FILE}\0`;
    const issues = await Promise.all(
      [0, 1, 2, 3].map(async (at) => {
        const records = [0, 1, 2, 3].map((index) => (index === at ? broken : valid));
        return (await read(request, newFakeGit({ stdout: records.join('') })))._unsafeUnwrapErr();
      }),
    );
    expect(issues).toEqual([0, 1, 2, 3].map(() => ({ code: 'diff_malformed' })));
  });

  it.each([
    ['パスが無い', `:100644 100644 ${OBJECTS} M\0`],
    ['空のパス', `:100644 100644 ${OBJECTS} M\0\0`],
    ['見出しの形が違う', `${SUITE_FILE}\0${SUITE_FILE}\0`],
    ['見出しの前に余分な文字がある', `x:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['状態に数が付く', `:100644 100644 ${OBJECTS} M100\0${SUITE_FILE}\0`],
    ...[40, 64].flatMap((length) =>
      [
        ['1 桁足りない', 'c'.repeat(length - 1)],
        ['1 桁多い', 'c'.repeat(length + 1)],
        ['大文字を含む', `${'c'.repeat(length - 1)}F`],
        ['16 進でない文字を含む', `${'c'.repeat(length - 1)}g`],
      ].flatMap(([problem, id = '']) => [
        [`元の ID（${length} 桁）が${problem}`, newRawChange(id, 'd'.repeat(length))],
        [`先の ID（${length} 桁）が${problem}`, newRawChange('d'.repeat(length), id)],
      ]),
    ),
    ...['\t', '  ', ''].flatMap((gap) =>
      [1, 2, 3, 4].map((at) => [
        `見出しの ${at} つ目の区切りが ${JSON.stringify(gap)}`,
        newRawHeader((part, index) => (index === at ? `${gap}${part}` : ` ${part}`)),
      ]),
    ),
    ['見出しの前に別の行がある', `x\n:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['見出しの後に別の行がある', `:100644 100644 ${OBJECTS} M\nx\0${SUITE_FILE}\0`],
    ['見出しの前に空白がある', ` :100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['見出しの後に空白がある', `:100644 100644 ${OBJECTS} M \0${SUITE_FILE}\0`],
    ['見出しの前に改行がある', `\n:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['見出しの後に改行がある', `:100644 100644 ${OBJECTS} M\n\0${SUITE_FILE}\0`],
    ['出力の後ろに改行がある', `:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0\n`],
    ['出力の前に区切りがある', `\0:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['空の欄が 2 つだけの', '\0\0'],
    ['変更の後に空の欄が 2 つある', `:100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0\0\0`],
    ['区切りが 1 つだけの', '\0'],
    ['改行だけの', '\n'],
    ['空白だけの', ' '],
    ['見出しのコロンが無い', `100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['見出しのコロンが 2 つある', `::100644 100644 ${OBJECTS} M\0${SUITE_FILE}\0`],
    ['状態が無い', `:100644 100644 ${OBJECTS} \0${SUITE_FILE}\0`],
    ['状態が 2 文字', `:100644 100644 ${OBJECTS} MM\0${SUITE_FILE}\0`],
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
