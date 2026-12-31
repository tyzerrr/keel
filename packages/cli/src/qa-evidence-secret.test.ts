import { crc32, deflateRawSync } from 'node:zlib';
import { ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import {
  hasQaSecretValue,
  inspectQaTrace,
  listQaSecretValues,
  redactQaEvidenceText,
} from './qa-evidence-secret.ts';
import { type QaSecretValue, QaSecretValueSchema } from './qa-evidence-secret.type.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import { readQaZip } from './qa-zip.ts';

const FAKE = 'fake-secret "値"/+1';
const SECRETS: readonly QaSecretValue[] = [QaSecretValueSchema.parse(FAKE)];
const LOCAL_PATHS = QaLocalPathsSchema.parse({
  projects: ['/home/tester/work/app'],
  homes: ['/home/tester'],
});
const FAKE_JWT = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJmYWtlIn0.ZmFrZQ';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

const encode = (text: string): string => Buffer.from(text).toString('base64');

const redact = (text: string, secrets = SECRETS): string =>
  redactQaEvidenceText(text, { secrets, localPaths: LOCAL_PATHS });

type ZipFile = {
  readonly name: string;
  readonly content: string | Uint8Array;
  readonly stored?: boolean;
  readonly declaredBytes?: number;
  readonly flags?: number;
  readonly method?: number;
  readonly checksum?: number;
};

const newZip = (files: readonly ZipFile[]): Buffer => {
  const parts = files.map((file) => {
    const content = Buffer.from(file.content);
    const data = file.stored === true ? content : deflateRawSync(content);
    const name = Buffer.from(file.name);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(file.flags ?? 0x800, 2);
    fields.writeUInt16LE(file.method ?? (file.stored === true ? 0 : 8), 4);
    fields.writeUInt32LE(file.checksum ?? crc32(content), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(file.declaredBytes ?? content.length, 18);
    fields.writeUInt16LE(name.length, 22);
    return { name, fields, local: Buffer.concat([Buffer.from('PK\x03\x04'), fields, name, data]) };
  });
  const central = parts.map(({ name, fields }, index) => {
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(
      parts.slice(0, index).reduce((total, { local }) => total + local.length, 0),
      10,
    );
    return Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, name]);
  });
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(
    parts.reduce((total, { local }) => total + local.length, 0),
    16,
  );
  return Buffer.concat([...parts.map(({ local }) => local), ...central, end]);
};

const CLEAN_FILES: readonly ZipFile[] = [
  { name: 'test.trace', content: '{"type":"before","title":"一覧を開く"}\n' },
  {
    name: '0-trace.network',
    content: `${JSON.stringify({
      headers: [
        { name: 'content-type', value: 'application/json' },
        { name: 'Cookie', value: 'keel_qa_tenant=tenant-a; keel_qa_role=admin' },
      ],
    })}\n`,
  },
  { name: 'screencast/page.png', content: PNG, stored: true },
];

const inspect = (files: readonly ZipFile[], secrets = SECRETS) =>
  inspectQaTrace({ trace: newZip(files), secrets });

const issueWith = (file: ZipFile, secrets = SECRETS) =>
  inspect([...CLEAN_FILES, file], secrets).match(
    () => null,
    (issue) => issue,
  );

describe('listQaSecretValues', () => {
  it('名前が秘密らしい環境変数の値と、URL の中のパスワードを集める', () => {
    expect(
      listQaSecretValues({
        SESSION_SECRET: 'fake-session-secret',
        API_KEY: 'fake-api-key',
        DATABASE_URL: 'postgresql://app:fake%2Fpassword@localhost:5432/app',
        PATH: '/usr/local/bin',
        EMPTY_TOKEN: undefined,
      }).toSorted(),
    ).toEqual(['fake%2Fpassword', 'fake-api-key', 'fake-session-secret', 'fake/password']);
  });

  it('短すぎる値、真偽値、ユーザー名と同じパスワード、パスワードの無い URL は集めない', () => {
    expect(
      listQaSecretValues({
        API_KEY: 'short',
        USE_TOKEN_CACHE: 'undefined',
        DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/app',
        APP_URL: 'http://localhost:3000/some/path',
        NOT_A_URL: 'a long value without secrets',
      }),
    ).toEqual([]);
  });
});

describe('hasQaSecretValue', () => {
  it.each([
    ['そのまま', FAKE],
    ['JSON の文字列の中', JSON.stringify({ value: FAKE })],
    ['URL の中', `?q=${encodeURIComponent(FAKE)}`],
    ['base64 の中', encode(FAKE)],
    ['base64 の途中（1 文字ずれ）', encode(`a${FAKE}zz`)],
    ['base64 の途中（2 文字ずれ）', encode(`ab${FAKE}zz`)],
    ['base64url の中', Buffer.from(`user:${FAKE}`).toString('base64url')],
  ])('%s にある既知の値を見つける', (_name, text) => {
    expect(hasQaSecretValue({ content: Buffer.from(`前 ${text} 後`), secrets: SECRETS })).toBe(
      true,
    );
    expect(redact(`前 ${text} 後`)).not.toContain(text);
  });

  it('base64 と base64url で文字が変わる値も見つける', () => {
    const value = 'fake>>>???~~~';
    const secrets = [QaSecretValueSchema.parse(value)];

    (['base64', 'base64url'] as const).forEach((encoding) => {
      const content = Buffer.from(Buffer.from(value).toString(encoding));
      expect(hasQaSecretValue({ content, secrets })).toBe(true);
    });
  });

  it('値が無ければ見つけない', () => {
    expect(hasQaSecretValue({ content: Buffer.from('fake-secret'), secrets: SECRETS })).toBe(false);
  });
});

describe('redactQaEvidenceText', () => {
  it('秘密の値と形、ローカルのパスを伏せ、ほかの文字は残す', () => {
    expect(
      redact(
        [
          `値: ${FAKE}`,
          'password=fake-password',
          '/home/tester/work/app/src/a.ts',
          '/home/tester/b.ts',
          '合格 76 件',
        ].join('\n'),
      ),
    ).toBe(
      ['値: <redacted>', 'password=<redacted>', './src/a.ts', '~/b.ts', '合格 76 件'].join('\n'),
    );
  });

  it('名前と値の組で書かれた Cookie と API キーを伏せ、QA の Cookie は残す', () => {
    const newPair = (name: string, value: string): string => JSON.stringify({ name, value });

    expect(redact(newPair('Cookie', 'sid=fake'))).toBe(newPair('Cookie', '<redacted>'));
    expect(redact(newPair('Set-Cookie', 'sid=fake; Path=/'))).toBe(
      newPair('Set-Cookie', '<redacted>'),
    );
    expect(redact(newPair('x-api-key', 'fake'))).toBe(newPair('x-api-key', '<redacted>'));
    expect(redact(newPair('Cookie', 'keel_qa_role=admin; keel_qa_user=u1'))).toBe(
      newPair('Cookie', 'keel_qa_role=admin; keel_qa_user=u1'),
    );
    expect(redact(newPair('Cookie', 'keel_qa_role=admin; sid=fake'))).toBe(
      newPair('Cookie', '<redacted>'),
    );
  });

  it('Playwright の JSON の中の、入れ子の JSON と base64 の添付も、開いて伏せる', () => {
    const log = {
      headers: [{ name: 'Cookie', value: 'sid=fake' }],
      message: '応答: {"password":"fake-password","name":"取引先"}',
      attachments: [
        { name: 'note', body: encode('{"token":"fake-token","total":1}') },
        { name: 'text', body: encode('/home/tester/work/app/a.ts') },
        { name: 'clean', body: encode('{"total": 12345678901234567890}') },
        { name: 'image', body: PNG.toString('base64') },
      ],
      stdout: [{ buffer: encode('secret=fake-value') }],
    };
    const [block = '', tail = ''] = redact(
      `起動\n${JSON.stringify(log, null, 2)}\n\npassword=fake\n`,
    )
      .replace(/^起動\n/, '')
      .split('\n\n');

    expect(JSON.parse(block)).toEqual({
      headers: [{ name: 'Cookie', value: '<redacted>' }],
      message: '応答: {"password":"<redacted>","name":"取引先"}',
      attachments: [
        { name: 'note', body: encode('{"token":"<redacted>","total":1}') },
        { name: 'text', body: encode('./a.ts') },
        { name: 'clean', body: encode('{"total": 12345678901234567890}') },
        { name: 'image', body: '<binary>' },
      ],
      stdout: [{ buffer: encode('secret=<redacted>') }],
    });
    expect(tail).toBe('password=<redacted>\n');
  });

  it('伏せるものが無い JSON は、1 文字も変えない', () => {
    const text = `${JSON.stringify({ total: 1, items: ['a', null, true] }, null, 2).replace(
      '1',
      '1.0',
    )}\n\n`;

    expect(redact(text)).toBe(text);
  });

  it('JSON として読めない塊の中の base64 も、開いて伏せる', () => {
    const text = encode('password=fake-password');
    const image = PNG.toString('base64');

    expect(redact(`{\n  "body": "${text}",\n  "buffer": "${image}",\n}\n`)).toBe(
      `{\n  "body": "${encode('password=<redacted>')}",\n  "buffer": "<binary>",\n}\n`,
    );
  });

  it('閉じていない塊が並ぶ長い文章でも、時間が長さの 2 乗に増えない', () => {
    const text = `${'{\n'.repeat(200_000)}password=fake\n`;

    expect(redact(text)).toBe(`${'{\n'.repeat(200_000)}password=<redacted>\n`);
  });

  it('JSON の塊が続けて並んでいても、それぞれを開いて伏せる', () => {
    const newBlock = (value: string): string =>
      JSON.stringify({ name: 'Cookie', path: '/', value }, null, 2);
    const newLog = (value: string): string => `${newBlock(value)}\n${newBlock(value)}`;

    expect(redact(newLog('fake-session'))).toBe(newLog('<redacted>'));
  });

  it('深く入れ子になった JSON でも、例外を投げずに文章として伏せる', () => {
    const newNested = (value: string): string =>
      `${'['.repeat(100_000)}{"token":"${value}"}${']'.repeat(100_000)}`;

    expect(redact(`"body": "${encode(newNested('fake-token'))}"`)).toBe(
      `"body": "${encode(newNested('<redacted>'))}"`,
    );
  });

  it('2 回伏せても、結果が変わらない', () => {
    const once = redact(
      `${JSON.stringify({ body: encode(`x ${FAKE}`) }, null, 2)}\ntoken=${FAKE}\n`,
    );

    expect(redact(once)).toBe(once);
  });

  it.each([
    ['フォームに入力した値', '{"method":"fill","params":{"value":"fake-pw-1"}}'],
    ['秘密らしくない名前の Cookie の一覧', '{"name":"sid","value":"fake-session"}'],
    ['文章の中のパスワード', 'パスワードは fake-pw-1 です'],
    ['2 重にエスケープした JSON', JSON.stringify(JSON.stringify('{"password":"fake-pw-1"}'))],
    ['16 進数にした値', Buffer.from(FAKE).toString('hex')],
  ])('伏せられない形（既知の限界）: %s', (_name, text) => {
    expect(redact(text)).toBe(text);
  });
});

describe('readQaZip', () => {
  it('圧縮した中身と、していない中身を、名前と一緒に読む', () => {
    const entries = readQaZip(newZip(CLEAN_FILES))._unsafeUnwrap();

    expect(entries.map(({ name }) => name)).toEqual(CLEAN_FILES.map(({ name }) => name));
    expect(entries.map(({ content }) => Buffer.from(content))).toEqual(
      CLEAN_FILES.map(({ content }) => Buffer.from(content)),
    );
  });

  it.each<[string, ZipFile]>([
    ['暗号化', { name: 'a', content: 'x', flags: 1 }],
    ['知らない圧縮', { name: 'a', content: 'x', method: 12 }],
    ['申告より大きい中身', { name: 'a', content: 'x'.repeat(5000), declaredBytes: 10 }],
    ['申告より小さい中身', { name: 'a', content: 'x', declaredBytes: 10 }],
    ['大きすぎる申告', { name: 'a', content: 'x', declaredBytes: 0x3000_0000 }],
    ['ZIP64', { name: 'a', content: 'x', declaredBytes: 0xffff_ffff }],
    ['中身と合わない CRC', { name: 'a', content: 'x', checksum: 1 }],
  ])('%s は読まない', (_name, file) => {
    expect(readQaZip(newZip([file]))._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('個数の欄を減らして一部のファイルを隠した zip は読まない', () => {
    const zip = newZip(CLEAN_FILES);
    zip.writeUInt16LE(CLEAN_FILES.length - 1, zip.length - 12);

    expect(readQaZip(zip)._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('同じ中身を何度も指して、展開後の合計を膨らませた zip は読まない', () => {
    const zip = newZip([{ name: 'a', content: Buffer.alloc(16 * 1024 * 1024) }]);
    const start = zip.readUInt32LE(zip.length - 6);
    const newRepeated = (count: number): Buffer => {
      const end = Buffer.from(zip.subarray(-22));
      end.writeUInt16LE(count, 10);
      return Buffer.concat([
        zip.subarray(0, start),
        ...Array.from({ length: count }, () => zip.subarray(start, -22)),
        end,
      ]);
    };

    expect(readQaZip(newRepeated(2))._unsafeUnwrap()).toHaveLength(2);
    expect(readQaZip(newRepeated(17))._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('途中で切れたもの、zip でないものは読まない', () => {
    const zip = newZip(CLEAN_FILES);

    [Buffer.alloc(0), Buffer.from('PK'), zip.subarray(0, -1), zip.subarray(10)].forEach(
      (broken) => {
        expect(readQaZip(broken)._unsafeUnwrapErr()).toBe('zip_unreadable');
      },
    );
  });
});

describe('inspectQaTrace', () => {
  it('秘密の無い trace は通す', () => {
    expect(inspect(CLEAN_FILES)).toEqual(ok(undefined));
  });

  it.each<[string, ZipFile]>([
    ['応答の本文の既知の値', { name: 'resources/a.json', content: JSON.stringify([FAKE]) }],
    ['画像の中の既知の値', { name: 'b.png', content: Buffer.concat([PNG, Buffer.from(FAKE)]) }],
    ['テストのソースの既知の値', { name: 'src/a.ts', content: `const a = '${FAKE}'` }],
    ['ファイルの名前の既知の値', { name: `attachments/${FAKE}`, content: 'x' }],
    [
      'Authorization ヘッダ',
      { name: '1-trace.network', content: '{"name":"Authorization","value":"Bearer x"}' },
    ],
    [
      'セッションの Cookie',
      { name: '1-trace.network', content: '{"name":"Cookie","value":"sid=1"}' },
    ],
    ['応答の本文のパスワード', { name: 'resources/a.json', content: '{"password":"fake"}' }],
    ['テストのソースの JWT', { name: 'src/a.ts', content: `const a = '${FAKE_JWT}'` }],
    ['接続文字列', { name: 'src/a.ts', content: 'postgresql://app:fake@localhost/app' }],
  ])('%s が 1 つでもあれば、落とす', (_name, file) => {
    expect(issueWith(file)).toBe('secret_found');
  });

  it('テストのソースの、秘密らしい変数名だけでは落とさない', () => {
    const file = { name: 'src/a.ts', content: 'const newLoginCookies = (user) => [user];' };

    expect(issueWith(file)).toBeNull();
  });

  it('読めない trace と、trace の記録が無い zip は、確かめられないので落とす', () => {
    expect(
      inspectQaTrace({ trace: Buffer.from('broken'), secrets: SECRETS })._unsafeUnwrapErr(),
    ).toBe('trace_unreadable');
    expect(inspect([{ name: 'a.txt', content: 'x' }])._unsafeUnwrapErr()).toBe('trace_unreadable');
  });

  it('一覧に載っていないすき間に隠れた既知の値も見つける', () => {
    const trace = Buffer.concat([newZip(CLEAN_FILES)]);
    const end = trace.subarray(-22);
    const comment = Buffer.from(FAKE);
    end.writeUInt16LE(comment.length, 20);

    expect(
      inspectQaTrace({
        trace: Buffer.concat([trace, comment]),
        secrets: SECRETS,
      })._unsafeUnwrapErr(),
    ).toBe('secret_found');
  });
});
