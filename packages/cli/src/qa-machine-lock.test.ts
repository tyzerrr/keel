import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Result } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { PortSchema } from './featuremap.type.ts';
import { ProcessIdSchema, type QaFilePath, QaFilePathSchema, QaRunIdSchema } from './qa.type.ts';
import { QaDatabaseUrlSchema } from './qa-env.type.ts';
import {
  acquireQaMachineLocks,
  newQaReclaimPath,
  parseQaMachineLockKeys,
  resolveQaLocksDir,
} from './qa-machine-lock.ts';
import {
  type QaMachineLockDeps,
  QaMachineLockKeySchema,
  type QaMachineLockReclaim,
} from './qa-machine-lock.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const RUN_ID = QaRunIdSchema.parse('qr_20261231_090000_aaaa1111');
const OTHER_RUN_ID = QaRunIdSchema.parse('qr_20261231_080000_bbbb2222');
const THIRD_RUN_ID = QaRunIdSchema.parse('qr_20261231_083000_cccc3333');
const DB_KEY = QaMachineLockKeySchema.parse('db-localhost-5432');
const API_KEY = QaMachineLockKeySchema.parse('port-3101');
const WEB_KEY = QaMachineLockKeySchema.parse('port-4173');

const MODULE_URL = new URL('./qa-machine-lock.ts', import.meta.url).href;
const KILLED_WHILE_WRITING_SOURCE = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const [moduleUrl, locksDir, runId] = process.argv.slice(1);
fs.linkSync = () => process.kill(process.pid, 'SIGKILL');
syncBuiltinESMExports();
const { acquireQaMachineLocks } = await import(moduleUrl);
acquireQaMachineLocks(
  { locksDir, keys: ['port-3101'], runId },
  { now: Date.now, currentPid: () => process.pid, isProcessAlive: () => true, onReclaimed: () => {} },
);
`;

const tempDirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  children.splice(0).forEach((child) => {
    child.kill('SIGKILL');
  });
  tempDirs.splice(0).forEach((dir) => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-machine-lock-'));
  tempDirs.push(dir);
  return dir;
};

const createLocksDir = (): DirectoryPath =>
  DirectoryPathSchema.parse(join(createTempDir(), '.keel', 'locks'));

const isRealProcessAlive = (pid: number): boolean =>
  Result.fromThrowable(
    () => process.kill(pid, 0),
    () => 'dead',
  )().unwrapOr(false);

const newDeps = (): {
  readonly deps: QaMachineLockDeps;
  readonly reclaims: QaMachineLockReclaim[];
} => {
  const reclaims: QaMachineLockReclaim[] = [];
  return {
    reclaims,
    deps: {
      now: () => Date.UTC(2026, 11, 31, 9, 0, 0),
      currentPid: () => ProcessIdSchema.parse(process.pid),
      isProcessAlive: isRealProcessAlive,
      onReclaimed: (reclaim) => {
        reclaims.push(reclaim);
      },
    },
  };
};

const startLiveProcess = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  await once(child, 'spawn');
  return ProcessIdSchema.parse(child.pid);
};

const readDeadPid = (): number =>
  ProcessIdSchema.parse(spawnSync(process.execPath, ['-e', '']).pid);

const writeOwner = (locksDir: string, key: string, pid: number, extra = {}): string => {
  mkdirSync(locksDir, { recursive: true });
  const path = join(locksDir, `${key}.lock`);
  writeFileSync(
    path,
    JSON.stringify({
      pid,
      runId: OTHER_RUN_ID,
      acquiredAt: '2026-12-31T08:00:00.000Z',
      ...extra,
    }),
  );
  return path;
};

const keysOf = (databaseUrl: string, ports: readonly number[] = []): readonly string[] =>
  parseQaMachineLockKeys({
    databaseUrl: QaDatabaseUrlSchema.parse(databaseUrl),
    ports: ports.map((port) => PortSchema.parse(port)),
  })._unsafeUnwrap();

describe('parseQaMachineLockKeys', () => {
  it('DB と渡されたポートごとに 1 つの鍵を名前順に返す', () => {
    expect(keysOf('postgresql://keel:secret@db.example.com:6543/keel_qa', [4173, 3101])).toEqual([
      'db-db.example.com-6543',
      'port-3101',
      'port-4173',
    ]);
  });

  it.each([
    'postgresql://keel@localhost:5432/keel_qa',
    'postgresql://keel@LOCALHOST/keel_qa',
    'postgresql://other:pw@127.0.0.1:5432/another',
    'postgresql://[::1]:5432/keel_qa',
    'postgresql://[0:0:0:0:0:0:0:1]/keel_qa',
    'postgresql:///keel_qa',
    'postgresql://keel@localhost./keel_qa',
    'postgresql://keel@0.0.0.0/keel_qa',
    'postgresql://keel@[::]/keel_qa',
    'postgresql://keel@[::ffff:127.0.0.1]/keel_qa',
    'postgresql://keel@127.0.0.2/keel_qa',
    'postgresql://keel@%2Fvar%2Frun%2Fpostgresql/keel_qa',
    'postgresql:///keel_qa?host=/var/run/postgresql',
    'postgresql://127.0.0.1/keel_qa?host=localhost&port=005432',
    'postgresql://keel@[::ffff:127.0.0.2]/keel_qa',
    'postgresql://keel@[::ffff:127.1.2.3]/keel_qa',
    'postgresql://keel@[::ffff:0.0.0.0]/keel_qa',
    'postgresql://keel@%6cocalhost/keel_qa',
    'postgresql:///keel_qa?host=::1',
    'postgresql:///keel_qa?host=[0:0:0:0:0:0:0:1]',
    'postgresql:///keel_qa?host=::',
    'postgresql:///keel_qa?host=0:0:0:0:0:0:0:1',
    'postgresql:///keel_qa?host=::ffff:127.0.0.1',
    'postgresql:///keel_qa?host=LOCALHOST.',
    'postgresql://keel@127.1.2.3/keel_qa',
    'postgresql://keel@127.255.255.254/keel_qa',
    'postgresql://keel@[::ffff:127.255.255.254]/keel_qa',
    'postgresql://keel@127.1/keel_qa',
    'postgresql://keel@127.0.1/keel_qa',
    'postgresql://keel@127.16777215/keel_qa',
    'postgresql://keel@127.0.65535/keel_qa',
    'postgresql://keel@2130706433/keel_qa',
    'postgresql://keel@2130706432/keel_qa',
    'postgresql://keel@2147483647/keel_qa',
    'postgresql://keel@017700000001/keel_qa',
    'postgresql://keel@0177.1/keel_qa',
    'postgresql://keel@0177.0.0.0x1/keel_qa',
    'postgresql://keel@0x7f000001/keel_qa',
    'postgresql://keel@0X7F.1/keel_qa',
    'postgresql://keel@0x7f.0.0.1/keel_qa',
    'postgresql://keel@127.0x.1/keel_qa',
    'postgresql://keel@127.0x.0X.1/keel_qa',
    'postgresql://keel@0177.0x.0.1/keel_qa',
    'postgresql://keel@0x.0/keel_qa',
    'postgresql://keel@127.0.0.0001/keel_qa',
    'postgresql://keel@127.0.0.08/keel_qa',
    'postgresql://keel@0/keel_qa',
    'postgresql://keel@0.0/keel_qa',
    'postgresql://keel@0x0/keel_qa',
    'postgresql://keel@00.0.0.0/keel_qa',
    'postgresql://keel@%31%32%37.1/keel_qa',
    'postgresql://keel@１２７.1/keel_qa',
    'postgresql://keel@127。0。0。1/keel_qa',
    'postgresql://keel@ｌｏｃａｌｈｏｓｔ/keel_qa',
    'postgresql:///keel_qa?host=127.1',
    'postgresql:///keel_qa?host=0x7f000001',
    'postgresql:///keel_qa?host=::1%25lo0',
    'postgresql:///keel_qa?host=::ffff:127.0.0.1%25lo0',
    'postgresql://keel@db.localhost/keel_qa',
    'postgresql://keel@DB.LOCALHOST./keel_qa',
    'postgresql://keel@a.b.localhost/keel_qa',
    'postgresql://keel@other%2Fdb.localhost/keel_qa',
    'postgresql://keel@other%40db.localhost/keel_qa',
    'postgresql:///keel_qa?host=other/db.localhost',
    'postgresql://keel@localhost.localdomain/keel_qa',
  ])('%s は同じ DB サーバとして同じ鍵になる', (databaseUrl) => {
    expect(keysOf(databaseUrl)).toEqual([DB_KEY]);
  });

  it.each([
    {
      databaseUrl: 'postgresql://keel@127.0.0.1.example.com/keel_qa',
      expected: 'db-127.0.0.1.example.com-5432',
    },
    {
      databaseUrl: 'postgresql://keel@126.255.255.255/keel_qa',
      expected: 'db-126.255.255.255-5432',
    },
    { databaseUrl: 'postgresql://keel@128.0.0.1/keel_qa', expected: 'db-128.0.0.1-5432' },
    {
      databaseUrl: 'postgresql://keel@[::ffff:7.240.0.1]/keel_qa',
      expected: 'db-%5B%3A%3Affff%3A7f0%3A1%5D-5432',
    },
    {
      databaseUrl: 'postgresql://keel@[::ffff:128.0.0.1]/keel_qa',
      expected: 'db-%5B%3A%3Affff%3A8000%3A1%5D-5432',
    },
    {
      databaseUrl: 'postgresql://keel@[::7f00:1]/keel_qa',
      expected: 'db-%5B%3A%3A7f00%3A1%5D-5432',
    },
    { databaseUrl: 'postgresql://keel@db127.0.0.1/keel_qa', expected: 'db-db127.0.0.1-5432' },
    { databaseUrl: 'postgresql://keel@127-0-0-1/keel_qa', expected: 'db-127-0-0-1-5432' },
    { databaseUrl: 'postgresql://keel@127.0.0.0.1/keel_qa', expected: 'db-127.0.0.0.1-5432' },
    { databaseUrl: 'postgresql://keel@127.0.0.1000/keel_qa', expected: 'db-127.0.0.1000-5432' },
    { databaseUrl: 'postgresql://keel@localhost../keel_qa', expected: 'db-localhost.-5432' },
    { databaseUrl: 'postgresql://keel@126.16777215/keel_qa', expected: 'db-126.16777215-5432' },
    { databaseUrl: 'postgresql://keel@128.1/keel_qa', expected: 'db-128.1-5432' },
    { databaseUrl: 'postgresql://keel@127.16777216/keel_qa', expected: 'db-127.16777216-5432' },
    { databaseUrl: 'postgresql://keel@127.0.65536/keel_qa', expected: 'db-127.0.65536-5432' },
    { databaseUrl: 'postgresql://keel@2130706431/keel_qa', expected: 'db-2130706431-5432' },
    { databaseUrl: 'postgresql://keel@2147483648/keel_qa', expected: 'db-2147483648-5432' },
    { databaseUrl: 'postgresql://keel@0176.1/keel_qa', expected: 'db-0176.1-5432' },
    { databaseUrl: 'postgresql://keel@0200.1/keel_qa', expected: 'db-0200.1-5432' },
    { databaseUrl: 'postgresql://keel@0x7e.1/keel_qa', expected: 'db-0x7e.1-5432' },
    { databaseUrl: 'postgresql://keel@0x80.1/keel_qa', expected: 'db-0x80.1-5432' },
    { databaseUrl: 'postgresql://keel@127/keel_qa', expected: 'db-127-5432' },
    { databaseUrl: 'postgresql://keel@1/keel_qa', expected: 'db-1-5432' },
    { databaseUrl: 'postgresql://keel@0.1/keel_qa', expected: 'db-0.1-5432' },
    { databaseUrl: 'postgresql://keel@0x/keel_qa', expected: 'db-0x-5432' },
    { databaseUrl: 'postgresql://keel@127.0x/keel_qa', expected: 'db-127.0x-5432' },
    { databaseUrl: 'postgresql://keel@0x.0x/keel_qa', expected: 'db-0x.0x-5432' },
    {
      databaseUrl: 'postgresql://keel@127.0x。/keel_qa',
      expected: `db-${encodeURIComponent('127.0x。')}-5432`,
    },
    {
      databaseUrl: 'postgresql://keel@127.０ｘ/keel_qa',
      expected: `db-${encodeURIComponent('127.０ｘ')}-5432`,
    },
    { databaseUrl: 'postgresql://keel@126.0x.1/keel_qa', expected: 'db-126.0x.1-5432' },
    { databaseUrl: 'postgresql://keel@0x.1/keel_qa', expected: 'db-0x.1-5432' },
    ...['０１７７.0.0.1', '0177。0。0。1', '0177。0。0。1。', '0177.0.0.1\u00ad', '𝟎177.0.0.1'].map(
      (host) => ({
        databaseUrl: `postgresql://keel@${host}/keel_qa`,
        expected: `db-${encodeURIComponent(host)}-5432`,
      }),
    ),
    { databaseUrl: 'postgresql://keel@0177.0.0.1/keel_qa', expected: 'db-0177.0.0.1-5432' },
    { databaseUrl: 'postgresql://keel@00177.0.0.1/keel_qa', expected: 'db-00177.0.0.1-5432' },
    { databaseUrl: 'postgresql://keel@0127.0.0.1/keel_qa', expected: 'db-0127.0.0.1-5432' },
    {
      databaseUrl: 'postgresql://keel@127.1.example.com/keel_qa',
      expected: 'db-127.1.example.com-5432',
    },
    { databaseUrl: 'postgresql://keel@db127.1/keel_qa', expected: 'db-db127.1-5432' },
    { databaseUrl: 'postgresql://keel@10.1/keel_qa', expected: 'db-10.1-5432' },
    {
      databaseUrl: 'postgresql://keel@localhost.example.com/keel_qa',
      expected: 'db-localhost.example.com-5432',
    },
    {
      databaseUrl: 'postgresql://keel@db.localhost.example.com/keel_qa',
      expected: 'db-db.localhost.example.com-5432',
    },
    {
      databaseUrl: 'postgresql://keel@db.localhost%2Fother/keel_qa',
      expected: 'db-db.localhost%2Fother-5432',
    },
    { databaseUrl: 'postgresql://keel@notlocalhost/keel_qa', expected: 'db-notlocalhost-5432' },
    { databaseUrl: 'postgresql://keel@db-localhost/keel_qa', expected: 'db-db-localhost-5432' },
    {
      databaseUrl: 'postgresql://keel@localhost.localdomain.example.com/keel_qa',
      expected: 'db-localhost.localdomain.example.com-5432',
    },
    { databaseUrl: 'postgresql://keel@db.localdomain/keel_qa', expected: 'db-db.localdomain-5432' },
    { databaseUrl: 'postgresql://keel@ip6-localhost/keel_qa', expected: 'db-ip6-localhost-5432' },
    { databaseUrl: 'postgresql://keel@127.1%2Fother/keel_qa', expected: 'db-127.1%2Fother-5432' },
    { databaseUrl: 'postgresql://keel@127.1%3Fother/keel_qa', expected: 'db-127.1%3Fother-5432' },
    { databaseUrl: 'postgresql://keel@127.1%23other/keel_qa', expected: 'db-127.1%23other-5432' },
    { databaseUrl: 'postgresql://keel@other%40127.1/keel_qa', expected: 'db-other%40127.1-5432' },
    { databaseUrl: 'postgresql://keel@127.1%5Cother/keel_qa', expected: 'db-127.1%5Cother-5432' },
    { databaseUrl: 'postgresql://keel@127.1%20/keel_qa', expected: 'db-127.1%20-5432' },
    { databaseUrl: 'postgresql://keel@127.1%01/keel_qa', expected: 'db-127.1%01-5432' },
    {
      databaseUrl: 'postgresql://keel@127.0.0.1.invalid%2Fother/keel_qa',
      expected: 'db-127.0.0.1.invalid%2Fother-5432',
    },
    {
      databaseUrl: 'postgresql://keel@%2531%2532%2537.1/keel_qa',
      expected: 'db-%2531%2532%2537.1-5432',
    },
  ])(
    '$databaseUrl は、この機械を指すアドレスではないので、別の鍵になる',
    ({ databaseUrl, expected }) => {
      expect(keysOf(databaseUrl)).toEqual([expected]);
    },
  );

  it('ホストに含まれる記号でロックの置き場所の外を指さない', () => {
    expect(keysOf('postgresql://keel@db%2F..%2Fother:5432/keel_qa')).toEqual([
      'db-db%2F..%2Fother-5432',
    ]);
    expect(keysOf('postgresql://keel@localhost/keel_qa?host=../../other')).toEqual([
      'db-..%2F..%2Fother-5432',
      'db-localhost-5432',
    ]);
  });

  it.each([
    {
      databaseUrl: 'postgresql://db.example.com:6543/keel_qa?host=localhost',
      expected: ['db-db.example.com-6543', 'db-localhost-6543'],
    },
    {
      databaseUrl: 'postgresql://localhost/keel_qa?port=6543',
      expected: ['db-localhost-5432', 'db-localhost-6543'],
    },
    {
      databaseUrl: 'postgresql://db.example.com:6543/keel_qa?host=',
      expected: ['db-db.example.com-6543'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=decoy.example.com&host=localhost',
      expected: ['db-db.example.com-5432', 'db-localhost-5432'],
    },
    {
      databaseUrl: 'postgresql://localhost/keel_qa?port=7777&port=6543',
      expected: ['db-localhost-5432', 'db-localhost-6543'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=fe80::1',
      expected: ['db-%5Bfe80%3A%3A1%5D-5432', 'db-db.example.com-5432'],
    },
    {
      databaseUrl: 'postgresql://%zz/keel_qa?port=65535',
      expected: ['db-%25zz-5432', 'db-%25zz-65535'],
    },
    {
      databaseUrl: 'postgresql://db.example.com:65535/keel_qa?port=1',
      expected: ['db-db.example.com-1', 'db-db.example.com-65535'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=db:primary',
      expected: ['db-db%3Aprimary-5432', 'db-db.example.com-5432'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=fe80::1%25en0',
      expected: ['db-db.example.com-5432', 'db-fe80%3A%3A1%25en0-5432'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=localhost%25a:b',
      expected: ['db-db.example.com-5432', 'db-localhost%25a%3Ab-5432'],
    },
    {
      databaseUrl: 'postgresql://db.example.com/keel_qa?host=::2%25lo0',
      expected: ['db-%3A%3A2%25lo0-5432', 'db-db.example.com-5432'],
    },
  ])(
    '$databaseUrl は、どちらの接続先が使われても重ならないよう、両方の鍵を返す',
    ({ databaseUrl, expected }) => {
      expect(keysOf(databaseUrl)).toEqual(expected);
    },
  );

  it('長いホスト名でも、別のホストと混ざらない短い鍵になる', () => {
    const [key] = keysOf(`postgresql://keel@${'a'.repeat(200)}.example.com:6543/keel_qa`);
    const [otherKey] = keysOf(`postgresql://keel@${'b'.repeat(200)}.example.com:6543/keel_qa`);

    expect(key).toMatch(/^db-.{1,100}-6543$/);
    expect(otherKey).toMatch(/^db-.{1,100}-6543$/);
    expect(otherKey).not.toBe(key);
  });

  it('ホスト名は 100 文字までそのまま使い、101 文字から SHA-256 に置き換える', () => {
    expect(keysOf(`postgresql://keel@${'a'.repeat(100)}:6543/keel_qa`)).toEqual([
      `db-${'a'.repeat(100)}-6543`,
    ]);
    expect(keysOf(`postgresql://keel@${'a'.repeat(101)}:6543/keel_qa`)).toEqual([
      'db-sha256.9d0793397991b57a99a07c6e6b4a92bab68dbf605345cd0b87f385a448a726bc-6543',
    ]);
  });
});

describe('ポートを読み取れない DATABASE_URL', () => {
  it.each([
    '?port=100000000000000000000000',
    '?port=65536',
    '?port=0',
    '?port=-1',
    '?port=5432.5',
    '?port=1e3',
    '?port=',
    '?port=abc',
    '?port=%205432',
    '?port=5432%20',
    '?port=5432&port=abc',
  ])('%s は、鍵を作らずに config_invalid (exit 2) を返す', (query) => {
    const failure = parseQaMachineLockKeys({
      databaseUrl: QaDatabaseUrlSchema.parse(`postgresql://keel:s3cret@localhost/keel_qa${query}`),
      ports: [],
    })._unsafeUnwrapErr();

    expect(failure).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      code: 'config_invalid',
      phase: 'PREFLIGHT',
    });
    expect(failure.message).toContain('1 から 65535 までの整数');
    expect(failure.message).not.toContain('s3cret');
  });

  it.each([
    'postgresql://localhost:0/keel_qa',
    'postgresql://localhost:0/keel_qa?port=5432',
    'not a url',
  ])('%s も config_invalid を返す', (databaseUrl) => {
    expect(
      parseQaMachineLockKeys({
        databaseUrl: QaDatabaseUrlSchema.parse(databaseUrl),
        ports: [],
      })._unsafeUnwrapErr(),
    ).toMatchObject({ exitCode: 2, code: 'config_invalid' });
  });
});

describe('QaMachineLockKeySchema', () => {
  it.each(['db-localhost-5432', 'db-db%2F..%2Fother-5432', 'port-3101'])(
    '%s は鍵として受け取る',
    (key) => {
      expect(QaMachineLockKeySchema.safeParse(key).success).toBe(true);
    },
  );

  it.each([
    'db-../../other-5432',
    'db--5432',
    'db-localhost',
    'db-localhost-5432.lock',
    '../db-localhost-5432',
    'port-',
    'port-web',
    'port-3101/../../other',
    '../port-3101',
  ])('%s は、置き場所の外を指しうるか、鍵の形でないので受け取らない', (key) => {
    expect(QaMachineLockKeySchema.safeParse(key).success).toBe(false);
  });
});

describe('resolveQaLocksDir', () => {
  it('ホームの下の .keel/locks を返す', () => {
    expect(resolveQaLocksDir(DirectoryPathSchema.parse('/home/tester'))._unsafeUnwrap()).toBe(
      '/home/tester/.keel/locks',
    );
  });

  it('ホームが相対パスなら config_invalid で止める', () => {
    expect(
      resolveQaLocksDir(DirectoryPathSchema.parse('relative-home'))._unsafeUnwrapErr(),
    ).toMatchObject({ exitCode: 2, code: 'config_invalid', phase: 'PREFLIGHT' });
  });
});

describe('acquireQaMachineLocks', () => {
  it('鍵ごとのロックを、ディレクトリ 0700・ファイル 0600 で作り、release で消す', () => {
    const locksDir = createLocksDir();
    const { deps, reclaims } = newDeps();

    const locks = acquireQaMachineLocks(
      { locksDir, keys: [WEB_KEY, DB_KEY, API_KEY], runId: RUN_ID },
      deps,
    )._unsafeUnwrap();

    expect(locks.paths).toEqual([
      join(locksDir, 'db-localhost-5432.lock'),
      join(locksDir, 'port-3101.lock'),
      join(locksDir, 'port-4173.lock'),
    ]);
    expect(readdirSync(locksDir).toSorted()).toEqual([
      'db-localhost-5432.lock',
      'port-3101.lock',
      'port-4173.lock',
    ]);
    expect(JSON.parse(readFileSync(join(locksDir, 'port-3101.lock'), 'utf8'))).toEqual({
      pid: process.pid,
      runId: RUN_ID,
      acquiredAt: '2026-12-31T09:00:00.000Z',
    });
    expect(statSync(locksDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(locksDir, '..')).mode & 0o777).toBe(0o700);
    expect(statSync(join(locksDir, 'port-3101.lock')).mode & 0o777).toBe(0o600);

    locks.release();
    expect(readdirSync(locksDir)).toEqual([]);
    expect(reclaims).toEqual([]);
  });

  it('生きているプロセスのロックは奪わず、パスと PID を示して lane_busy (exit 5) を返す', async () => {
    const locksDir = createLocksDir();
    const pid = await startLiveProcess();
    const path = writeOwner(locksDir, API_KEY, pid);
    const before = readFileSync(path, 'utf8');
    const { deps, reclaims } = newDeps();

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      deps,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({
      exitCode: 5,
      category: 'lock_unavailable',
      code: 'lane_busy',
      phase: 'PREFLIGHT',
    });
    expect(failure.message).toContain(path);
    expect(failure.message).toContain(`pid=${pid}`);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(reclaims).toEqual([]);
  });

  it('同じ鍵を 2 回渡されても、自分のロックとは取り合わない', () => {
    const locksDir = createLocksDir();

    const locks = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY, API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(locks.paths).toEqual([join(locksDir, 'port-3101.lock')]);
  });

  it('途中の鍵が使用中なら、先に取った鍵を返してから失敗する', async () => {
    const locksDir = createLocksDir();
    writeOwner(locksDir, API_KEY, await startLiveProcess());

    acquireQaMachineLocks(
      { locksDir, keys: [WEB_KEY, API_KEY, DB_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrapErr();

    expect(readdirSync(locksDir)).toEqual(['port-3101.lock']);
  });

  it('1 つ目が持っている間、別の書き方で同じ DB を指す 2 つ目は lane_busy になり、1 つ目が返した後は取れる', async () => {
    const locksDir = resolveQaLocksDir(DirectoryPathSchema.parse(createTempDir()))._unsafeUnwrap();
    const firstPid = ProcessIdSchema.parse(await startLiveProcess());
    const { deps, reclaims } = newDeps();
    const readKeys = (databaseUrl: string) =>
      parseQaMachineLockKeys({
        databaseUrl: QaDatabaseUrlSchema.parse(databaseUrl),
        ports: [],
      })._unsafeUnwrap();
    const acquireSecond = () =>
      acquireQaMachineLocks(
        { locksDir, keys: readKeys('postgresql://keel@127.1/other'), runId: OTHER_RUN_ID },
        deps,
      );

    const first = acquireQaMachineLocks(
      { locksDir, keys: readKeys('postgresql://keel@localhost/keel_qa'), runId: RUN_ID },
      { ...deps, currentPid: () => firstPid },
    )._unsafeUnwrap();
    const [lockPath = ''] = first.paths;
    const heldByFirst = readFileSync(lockPath, 'utf8');

    const busy = acquireSecond()._unsafeUnwrapErr();
    expect(busy).toMatchObject({ exitCode: 5, code: 'lane_busy' });
    expect(busy.message).toContain(`pid=${firstPid}, runId=${RUN_ID}`);
    expect(readFileSync(lockPath, 'utf8')).toBe(heldByFirst);
    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);

    first.release();
    const second = acquireSecond()._unsafeUnwrap();
    expect(second.paths).toEqual(first.paths);
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).runId).toBe(OTHER_RUN_ID);

    second.release();
    expect(readdirSync(locksDir)).toEqual([]);
    expect(reclaims).toEqual([]);
  });

  it('別の資源を使う実行どうしは、同時に取れる', async () => {
    const locksDir = createLocksDir();
    writeOwner(locksDir, API_KEY, await startLiveProcess());

    const locks = acquireQaMachineLocks(
      { locksDir, keys: [WEB_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(locks.paths).toEqual([join(locksDir, 'port-4173.lock')]);
  });

  it('持ち主のプロセスが死んでいれば奪い、奪った相手を知らせる', () => {
    const locksDir = createLocksDir();
    const pid = readDeadPid();
    const path = writeOwner(locksDir, DB_KEY, pid);
    const { deps, reclaims } = newDeps();

    acquireQaMachineLocks({ locksDir, keys: [DB_KEY], runId: RUN_ID }, deps)._unsafeUnwrap();

    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      pid: process.pid,
      runId: RUN_ID,
    });
    expect(reclaims).toEqual([
      {
        path,
        deadOwner: { pid, runId: OTHER_RUN_ID, acquiredAt: '2026-12-31T08:00:00.000Z' },
      },
    ]);
    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);
  });

  it('奪っている途中のプロセスが生きていれば割り込まず、死んでいればその後始末もする', async () => {
    const locksDir = createLocksDir();
    const path = writeOwner(locksDir, DB_KEY, readDeadPid());
    const claimPath = `${path}.${OTHER_RUN_ID}.reclaim`;
    const writeClaim = (pid: number): void => {
      writeFileSync(
        claimPath,
        JSON.stringify({ pid, runId: THIRD_RUN_ID, acquiredAt: '2026-12-31T08:30:00.000Z' }),
      );
    };
    const request = { locksDir, keys: [DB_KEY], runId: RUN_ID };

    writeClaim(await startLiveProcess());
    expect(acquireQaMachineLocks(request, newDeps().deps)._unsafeUnwrapErr().code).toBe(
      'lane_busy',
    );
    expect(JSON.parse(readFileSync(path, 'utf8')).runId).toBe(OTHER_RUN_ID);

    writeClaim(readDeadPid());
    const { deps, reclaims } = newDeps();
    acquireQaMachineLocks(request, deps)._unsafeUnwrap();
    expect(JSON.parse(readFileSync(path, 'utf8')).runId).toBe(RUN_ID);
    expect(reclaims.map((reclaim) => reclaim.path)).toEqual([path]);
    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);
  });

  it('死んだ持ち主を読んだ後に別の実行が取り直していたら、その新しいロックは消さず、奪ったとも知らせない', async () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    const path = writeOwner(locksDir, DB_KEY, deadPid);
    const livePid = await startLiveProcess();
    const { deps, reclaims } = newDeps();

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...deps,
        isProcessAlive: (pid) => {
          if (pid === deadPid) {
            writeOwner(locksDir, DB_KEY, livePid, { runId: THIRD_RUN_ID });
          }
          return isRealProcessAlive(pid);
        },
      },
    )._unsafeUnwrapErr();

    expect(failure.code).toBe('lane_busy');
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(livePid);
    expect(reclaims).toEqual([]);
    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);
  });

  it('取り合いに負け続けた最後の 1 回で生きている持ち主に当たったら、その持ち主を示す', async () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    const livePid = await startLiveProcess();
    writeOwner(locksDir, DB_KEY, deadPid);
    const deadReads: number[] = [];

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...newDeps().deps,
        isProcessAlive: (pid) => {
          if (pid === deadPid) {
            deadReads.push(pid);
            writeOwner(locksDir, DB_KEY, deadReads.length === 9 ? livePid : deadPid, {
              acquiredAt: `2026-12-31T08:00:0${deadReads.length}.000Z`,
            });
          }
          return isRealProcessAlive(pid);
        },
      },
    )._unsafeUnwrapErr();

    expect(deadReads).toHaveLength(9);
    expect(failure.code).toBe('lane_busy');
    expect(failure.message).toContain(`pid=${livePid}`);
  });

  it('取り合いに負け続けたら、10 回で打ち切り、少し待って再実行するよう示して止まる', () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    const path = writeOwner(locksDir, DB_KEY, deadPid);
    const deadReads: number[] = [];
    const { deps, reclaims } = newDeps();

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...deps,
        isProcessAlive: (pid) => {
          deadReads.push(pid);
          writeOwner(locksDir, DB_KEY, deadPid, {
            acquiredAt: `2026-12-31T08:00:${String(deadReads.length).padStart(2, '0')}.000Z`,
          });
          return false;
        },
      },
    )._unsafeUnwrapErr();

    expect(deadReads).toHaveLength(10);
    expect(failure).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
    expect(failure.message).toContain(path);
    expect(failure.message).toContain('少し待って再実行し');
    expect(reclaims).toEqual([]);
    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);
  });

  it('死んだ持ち主を読んだ後にロックが消えていたら、失敗にせずに取り、奪ったとも知らせない', () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    const path = writeOwner(locksDir, DB_KEY, deadPid);
    const { deps, reclaims } = newDeps();

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...deps,
        isProcessAlive: (pid) => {
          rmSync(path, { force: true });
          return isRealProcessAlive(pid);
        },
      },
    )._unsafeUnwrap();

    expect(JSON.parse(readFileSync(path, 'utf8')).runId).toBe(RUN_ID);
    expect(reclaims).toEqual([]);
  });

  it.each([
    { label: '短い鍵', databaseUrl: 'postgresql://localhost/keel_qa' },
    { label: '長い鍵', databaseUrl: `postgresql://${'a'.repeat(200)}.example.com/keel_qa` },
  ])(
    '$labelで、奪う途中で死んだ実行が何度続いた後でも、ファイル名が長すぎにならず奪える',
    ({ databaseUrl }) => {
      const locksDir = createLocksDir();
      const deadPid = readDeadPid();
      const [key = ''] = keysOf(databaseUrl);
      const lockPath = QaFilePathSchema.parse(writeOwner(locksDir, key, deadPid));
      const lastClaim = Array.from({ length: 8 }).reduce<QaFilePath>((path) => {
        const claimPath = newQaReclaimPath(path, OTHER_RUN_ID);
        writeFileSync(claimPath, readFileSync(lockPath, 'utf8'));
        return claimPath;
      }, lockPath);

      acquireQaMachineLocks(
        { locksDir, keys: [QaMachineLockKeySchema.parse(key)], runId: RUN_ID },
        newDeps().deps,
      )._unsafeUnwrap();

      expect(existsSync(lastClaim)).toBe(false);
      expect(JSON.parse(readFileSync(lockPath, 'utf8')).runId).toBe(RUN_ID);
      expect(readdirSync(locksDir)).toEqual([`${key}.lock`]);
    },
  );

  it('新しい版の keel が項目を足したロックも、PID で判定できる', () => {
    const locksDir = createLocksDir();
    const path = writeOwner(locksDir, API_KEY, readDeadPid(), { addedLater: true });

    const locks = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(locks.paths).toEqual([path]);
    expect(JSON.parse(readFileSync(path, 'utf8')).runId).toBe(RUN_ID);
  });

  it.each([
    { label: '壊れた JSON', content: '{not json' },
    { label: 'PID の無い JSON', content: '{"runId":"qr_20261231_080000_bbbb2222"}' },
    {
      label: '時刻でない acquiredAt',
      content: JSON.stringify({
        pid: 1,
        runId: OTHER_RUN_ID,
        acquiredAt: '\u001b[2J\nerror: fake',
      }),
    },
    {
      label: 'UTC でない acquiredAt',
      content: JSON.stringify({
        pid: 1,
        runId: OTHER_RUN_ID,
        acquiredAt: '2026-12-31T17:00:00.000+09:00',
      }),
    },
    {
      label: '形の違う実行 ID',
      content: JSON.stringify({
        pid: 1,
        runId: '../../../fake',
        acquiredAt: '2026-12-31T08:00:00.000Z',
      }),
    },
    {
      label: '正の整数でない PID',
      content: JSON.stringify({
        pid: 1.5,
        runId: OTHER_RUN_ID,
        acquiredAt: '2026-12-31T08:00:00.000Z',
      }),
    },
  ])('$label のロックは、持ち主が分からないので奪わず、パスを示して止まる', ({ content }) => {
    const locksDir = createLocksDir();
    const path = writeOwner(locksDir, API_KEY, 1);
    writeFileSync(path, content);

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
    expect(failure.message).toContain(path);
    expect(failure.message).toContain('持ち主を読み取れないため奪いません');
    expect(failure.message).toContain('QA が動いていないことを確かめてから');
    expect(failure.message).not.toContain('fake');
    expect(readFileSync(path, 'utf8')).toBe(content);
  });

  it('ロックの場所にディレクトリがあって読めないときも、奪わず、消してよい条件を示して止まる', () => {
    const locksDir = createLocksDir();
    mkdirSync(join(locksDir, 'port-3101.lock'), { recursive: true });

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
    expect(failure.message).toContain('持ち主を読み取れないため奪いません');
    expect(failure.message).toContain('QA が動いていないことを確かめてから');
    expect(readdirSync(locksDir)).toEqual(['port-3101.lock']);
  });

  it('行き先の無いリンクが置かれていても、繰り返しから抜けて止まる', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    symlinkSync(join(locksDir, 'nowhere'), join(locksDir, 'port-3101.lock'));

    expect(
      acquireQaMachineLocks(
        { locksDir, keys: [API_KEY], runId: RUN_ID },
        newDeps().deps,
      )._unsafeUnwrapErr(),
    ).toMatchObject({
      exitCode: 3,
      code: 'lock_io_failed',
      message: expect.stringContaining('少し待って再実行し'),
    });
  });

  it('置き場所を作れなければ lock_io_failed を返す', () => {
    const root = createTempDir();
    writeFileSync(join(root, '.keel'), 'file');

    const failure = acquireQaMachineLocks(
      {
        locksDir: DirectoryPathSchema.parse(join(root, '.keel', 'locks')),
        keys: [API_KEY],
        runId: RUN_ID,
      },
      newDeps().deps,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
  });

  it('置き場所に書けなければ、取り合いとは言わず、失敗の理由を示して lock_io_failed を返す', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    chmodSync(locksDir, 0o500);

    const failure = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrapErr();
    chmodSync(locksDir, 0o700);

    expect(failure).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
    expect(failure.message).toContain('EACCES');
    expect(failure.message).not.toContain('取り合いが続いた');
  });

  it('奪う途中で死んだ実行が残した印のファイルは、知らせずに片づけ、生きている実行のものと読めないものは残す', async () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const plant = (key: string, content: string): string => {
      const name = `${key}.lock.${OTHER_RUN_ID}.reclaim`;
      writeFileSync(join(locksDir, name), content);
      return name;
    };
    const newClaim = (pid: number): string =>
      JSON.stringify({ pid, runId: THIRD_RUN_ID, acquiredAt: '2026-12-31T08:30:00.000Z' });
    plant(API_KEY, newClaim(readDeadPid()));
    const live = plant(WEB_KEY, newClaim(await startLiveProcess()));
    const unreadable = plant('port-5173', '{"pid"');
    const { deps, reclaims } = newDeps();

    acquireQaMachineLocks({ locksDir, keys: [DB_KEY], runId: RUN_ID }, deps)._unsafeUnwrap();

    expect(readdirSync(locksDir).toSorted()).toEqual(
      ['db-localhost-5432.lock', live, unreadable].toSorted(),
    );
    expect(reclaims).toEqual([]);
  });

  it('印のファイルを片づける直前に別の実行がその印を取り直していたら、その新しい印は消さない', async () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const deadPid = readDeadPid();
    const livePid = await startLiveProcess();
    const claimName = `${API_KEY}.lock.${OTHER_RUN_ID}.reclaim`;
    const claimPath = join(locksDir, claimName);
    const newClaim = (pid: number): string =>
      JSON.stringify({ pid, runId: THIRD_RUN_ID, acquiredAt: '2026-12-31T08:30:00.000Z' });
    writeFileSync(claimPath, newClaim(deadPid));

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...newDeps().deps,
        isProcessAlive: (pid) => {
          if (pid === deadPid) {
            writeFileSync(claimPath, newClaim(livePid));
          }
          return isRealProcessAlive(pid);
        },
      },
    )._unsafeUnwrap();

    expect(readdirSync(locksDir).toSorted()).toEqual(
      ['db-localhost-5432.lock', claimName].toSorted(),
    );
    expect(JSON.parse(readFileSync(claimPath, 'utf8')).pid).toBe(livePid);
  });

  it('死んだ実行が残した書きかけのファイルは、中身が途中でも片づけ、生きている実行のものと keel のものでないファイルは残す', async () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const deadPid = readDeadPid();
    const live = `port-4173.lock.${OTHER_RUN_ID}.${await startLiveProcess()}.tmp`;
    const files = [
      `db-localhost-5432.lock.${OTHER_RUN_ID}.${deadPid}.tmp`,
      `port-3101.lock.${OTHER_RUN_ID}.${deadPid}.tmp`,
      `sha256.0123abcd.${deadPid}.tmp`,
      live,
      `note.${deadPid}.tmp`,
      'port-3101.tmp',
    ];
    files.forEach((name) => {
      writeFileSync(join(locksDir, name), '{"pid"');
    });

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(readdirSync(locksDir).toSorted()).toEqual(
      ['db-localhost-5432.lock', live, `note.${deadPid}.tmp`, 'port-3101.tmp'].toSorted(),
    );
  });

  it('書きかけのファイルの持ち主は、名前の PID を丸ごと読んで確かめる', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const name = `port-3101.lock.${OTHER_RUN_ID}.40123.tmp`;
    writeFileSync(join(locksDir, name), '{"pid"');
    const checkedPids: number[] = [];

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      {
        ...newDeps().deps,
        isProcessAlive: (pid) => {
          checkedPids.push(pid);
          return true;
        },
      },
    )._unsafeUnwrap();

    expect(checkedPids).toEqual([40_123]);
    expect(readdirSync(locksDir).toSorted()).toEqual(['db-localhost-5432.lock', name]);
  });

  it('死んだ PID や持ち主が書かれていても、名前の形が keel のものと違うファイルは残す', () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    writeOwner(locksDir, API_KEY, deadPid);
    const claim = readFileSync(join(locksDir, 'port-3101.lock'), 'utf8');
    rmSync(join(locksDir, 'port-3101.lock'));
    const files = [
      `dbdump.${deadPid}.tmp`,
      `portfolio.${deadPid}.tmp`,
      `sha256-note.${deadPid}.tmp`,
      `old-port-3101.lock.${deadPid}.tmp`,
      `port-3101.lock.${deadPid}.tmp.bak`,
      `port-3101.lock.${deadPid}.tmpl`,
      `port-3101.lock.${deadPid}-tmp`,
      `port-3101.lock.0x${deadPid.toString(16)}.tmp`,
      `port-3101.lock.${OTHER_RUN_ID}.reclaim.bak`,
      `port-3101.lock.${OTHER_RUN_ID}-reclaim`,
    ];
    files.forEach((name) => {
      writeFileSync(join(locksDir, name), claim);
    });

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(readdirSync(locksDir).toSorted()).toEqual(
      ['db-localhost-5432.lock', ...files].toSorted(),
    );
  });

  it('ロックを取れなかった実行は、残ったファイルを片づけない', async () => {
    const locksDir = createLocksDir();
    const deadPid = readDeadPid();
    const leftover = `port-4173.lock.${OTHER_RUN_ID}.${deadPid}.tmp`;
    writeOwner(locksDir, API_KEY, await startLiveProcess());
    writeFileSync(join(locksDir, leftover), '{"pid"');

    acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrapErr();

    expect(readdirSync(locksDir).toSorted()).toEqual(['port-3101.lock', leftover]);
  });

  it('置き場所の一覧を読めず片づけられなくても、ロックは取れる', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    chmodSync(locksDir, 0o300);

    const acquired = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    );
    chmodSync(locksDir, 0o700);

    expect(acquired._unsafeUnwrap().paths).toEqual([join(locksDir, 'port-3101.lock')]);
    expect(readdirSync(locksDir)).toEqual(['port-3101.lock']);
  });

  it('書きかけのファイルと同じ名前のリンクが置かれていても、リンクの先には書かない', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const outside = join(locksDir, '..', 'outside');
    writeFileSync(outside, 'keep');
    symlinkSync(outside, join(locksDir, `port-3101.lock.${RUN_ID}.${process.pid}.tmp`));

    expect(
      acquireQaMachineLocks(
        { locksDir, keys: [API_KEY], runId: RUN_ID },
        newDeps().deps,
      )._unsafeUnwrapErr(),
    ).toMatchObject({ exitCode: 3, code: 'lock_io_failed' });
    expect(readFileSync(outside, 'utf8')).toBe('keep');
  });

  it('強制終了された実行が残したファイルを、次の実行が片づける', () => {
    const locksDir = createLocksDir();
    mkdirSync(locksDir, { recursive: true });
    const child = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      KILLED_WHILE_WRITING_SOURCE,
      MODULE_URL,
      locksDir,
      RUN_ID,
    ]);

    expect(child.signal).toBe('SIGKILL');
    expect(readdirSync(locksDir)).toEqual([expect.stringMatching(/\.tmp$/)]);

    acquireQaMachineLocks(
      { locksDir, keys: [DB_KEY], runId: OTHER_RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();

    expect(readdirSync(locksDir)).toEqual(['db-localhost-5432.lock']);
  });

  it('release は、別の実行に置き換わったロックを消さない', () => {
    const locksDir = createLocksDir();
    const locks = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();
    const path = writeOwner(locksDir, API_KEY, process.pid);

    locks.release();

    expect(JSON.parse(readFileSync(path, 'utf8')).runId).toBe(OTHER_RUN_ID);
  });

  it('release は、持ち主を読み取れなくなったロックを消さない', () => {
    const locksDir = createLocksDir();
    const locks = acquireQaMachineLocks(
      { locksDir, keys: [API_KEY], runId: RUN_ID },
      newDeps().deps,
    )._unsafeUnwrap();
    const path = join(locksDir, 'port-3101.lock');
    writeFileSync(path, '{"pid"');

    locks.release();

    expect(readFileSync(path, 'utf8')).toBe('{"pid"');
  });
});

const CONTENDER_SOURCE = `
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [moduleUrl, root, index, rounds, dies, deadPid] = process.argv.slice(1);
const { acquireQaMachineLocks } = await import(moduleUrl);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const inside = join(root, 'inside');
const isProcessAlive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
writeFileSync(join(root, 'ready-' + index), '');
while (!existsSync(join(root, 'go'))) pause(1);
for (let round = 0; round < Number(rounds); ) {
  const acquired = acquireQaMachineLocks(
    {
      locksDir: join(root, 'locks'),
      keys: ['port-3101'],
      runId: 'qr_20261231_09' + String(round).padStart(4, '0') + '_' + index.padStart(4, '0'),
    },
    { now: Date.now, currentPid: () => process.pid, isProcessAlive, onReclaimed: () => {} },
  );
  if (acquired.isErr()) {
    if (acquired.error.code !== 'lane_busy') {
      writeFileSync(join(root, 'broken-' + index), acquired.error.message);
      process.exit(1);
    }
    continue;
  }
  round += 1;
  try {
    closeSync(openSync(inside, 'wx'));
  } catch {
    writeFileSync(join(root, 'overlap-' + index), '');
    process.exit(1);
  }
  unlinkSync(inside);
  if (round % 4 !== 0) {
    const [path] = acquired.value.paths;
    const owner = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path + '.' + index, JSON.stringify({ ...owner, pid: Number(deadPid) }));
    renameSync(path + '.' + index, path);
    continue;
  }
  if (dies === 'true' && round === Number(rounds)) process.exit(0);
  acquired.value.release();
}
`;

describe('2 つ以上のプロセスの競争', () => {
  it('持ち主が死ぬことを挟んでも、同時に 2 つのプロセスがロックを持つことは無い', async () => {
    const root = createTempDir();
    const deadPid = readDeadPid();
    writeOwner(join(root, 'locks'), API_KEY, deadPid);
    const contenders = Array.from({ length: 8 }, (_, index) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          CONTENDER_SOURCE,
          MODULE_URL,
          root,
          String(index),
          '60',
          String(index % 2 === 0),
          String(deadPid),
        ],
        { stdio: ['ignore', 'ignore', 'inherit'] },
      );
      children.push(child);
      return child;
    });
    const exits = contenders.map((child) => once(child, 'exit'));

    await expect
      .poll(() => readdirSync(root).filter((name) => name.startsWith('ready-')).length, {
        timeout: 20_000,
      })
      .toBe(contenders.length);
    writeFileSync(join(root, 'go'), '');
    const exitCodes = (await Promise.all(exits)).map(([code]) => code);

    expect(
      readdirSync(root)
        .filter((name) => /^(?:overlap|broken)-/.test(name))
        .map((name) => `${name}: ${readFileSync(join(root, name), 'utf8')}`),
    ).toEqual([]);
    expect(exitCodes).toEqual(contenders.map(() => 0));
    expect(existsSync(join(root, 'inside'))).toBe(false);
  }, 40_000);
});
