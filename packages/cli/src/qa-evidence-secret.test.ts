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
import { newQaZip } from './testing/qa-zip.ts';
import type { QaZipFixture } from './testing/qa-zip.type.ts';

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

const CLEAN_FILES: readonly QaZipFixture[] = [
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

const inspect = (files: readonly QaZipFixture[], secrets = SECRETS) =>
  inspectQaTrace({ trace: newQaZip(files), secrets });

const issueWith = (file: QaZipFixture, secrets = SECRETS) =>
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

  it('値の前後に空白や改行があっても、除いた値も集める', () => {
    const secrets = listQaSecretValues({ API_KEY: ' fake-api-key\n' });

    expect(secrets).toContain('fake-api-key');
    expect(redact('key fake-api-key.', secrets)).toBe('key <redacted>.');
  });

  it.each([
    'STRIPE_KEY',
    'SESSION_KEY',
    'APP_KEY',
    'MASTER_KEY',
    'JWT_KEY',
    'SSH_KEY',
    'HMAC_KEY',
    'BASIC_AUTH',
    'NPM_AUTH',
    'GH_PAT',
    'OTP_SEED',
    'PGPASS',
    'SLACK_WEBHOOK_URL',
    'CONNECTION_STRING',
    'app_key',
  ])('秘密を入れる環境変数の名前 %s の値も集める', (name) => {
    expect(listQaSecretValues({ [name]: 'fake-value-0001' })).toEqual(['fake-value-0001']);
  });

  it.each<[string, Readonly<Record<string, string>>]>([
    [
      'URL のユーザー名と同じ',
      { DATABASE_URL: 'postgres://fake_user@db:5432/app', DB_PASSWORD: 'fake_user' },
    ],
    [
      'URL の DB 名と同じ',
      { DATABASE_URL: 'postgresql://app@db:5432/fake_database', DB_PASSWORD: 'fake_database' },
    ],
    [
      'URL のホスト名と同じ',
      { DATABASE_URL: 'postgresql://app@fake-host:5432/app', DB_PASSWORD: 'fake-host' },
    ],
    ['開発用の初期値（大文字）', { ADMIN_PASSWORD: 'Password' }],
  ])('秘密ではない値は集めない: %s', (_name, env) => {
    expect(listQaSecretValues(env)).toEqual([]);
  });

  it.each([
    'USER',
    'POSTGRES_USER',
    'DB_USERNAME',
    'POSTGRES_DB',
    'DB_DATABASE',
    'DB_HOST',
    'DB_HOSTNAME',
    'DB_NAME',
    'DB_ROLE',
    'DB_SCHEMA',
    'PGHOST',
    'db_user',
  ])('公開してよい名前の変数 %s と同じ値のパスワードは集めない', (name) => {
    expect(listQaSecretValues({ [name]: 'fake_value', DB_PASSWORD: 'fake_value' })).toEqual([]);
  });

  it.each([
    'COOKIE_NAME',
    'TOKEN_HEADER',
    'DB_PASSWORD_FILE',
    'TOKEN_PATH',
    'COOKIE_DOMAIN',
    'cookie_domain',
  ])('秘密の名前や置き場所を書く変数 %s の値は集めない', (name) => {
    expect(listQaSecretValues({ [name]: 'fake_value' })).toEqual([]);
  });

  it.each([
    'changeme',
    'database',
    'development',
    'localhost',
    'password',
    'postgres',
    'production',
    'undefined',
  ])('開発用の初期値 %s は集めない', (value) => {
    expect(listQaSecretValues({ DB_PASSWORD: value })).toEqual([]);
  });

  it.each([
    ['ユーザー名', 'https://hunter2hunter2@api.example.test/v1'],
    ['空のパスワードの前', 'http://hunter2hunter2:@api.example.test/v1'],
    ['パス', 'https://app.example.test/hunter2hunter2'],
    ['DB でない接続先のユーザー名', 'redis://hunter2hunter2@cache.example.test/0'],
  ])('URL の%sと同じ値でも、DB の接続先でなければ集める', (_name, url) => {
    expect(listQaSecretValues({ API_TOKEN: 'hunter2hunter2', API_URL: url })).toEqual([
      'hunter2hunter2',
    ]);
  });

  it.each(['postgres', 'postgresql', 'https'])(
    '%s の URL のホスト名と同じ値は集めない',
    (protocol) => {
      const url = `${protocol}://fake-host.test/v1`;

      expect(listQaSecretValues({ API_TOKEN: 'fake-host.test', API_URL: url })).toEqual([]);
    },
  );

  it('ほかの変数にも同じ値があるだけでは、候補から外さない', () => {
    expect(listQaSecretValues({ API_TOKEN: 'fake-api-token', BACKUP: 'fake-api-token' })).toEqual([
      'fake-api-token',
    ]);
  });

  it('ユーザー名と同じ初期値のパスワードがあっても、接続先の書き方を変えない', () => {
    const secrets = listQaSecretValues({
      POSTGRES_USER: 'postgres',
      POSTGRES_PASSWORD: 'postgres',
    });

    expect(secrets).toEqual([]);
    expect(redact('postgresql://db/app', secrets)).toBe('postgresql://db/app');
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

  it('秘密らしい名前の下の、文字列でない番号も伏せる', () => {
    const newReport = (password: unknown): string =>
      JSON.stringify({ password, tokens: 12, hasToken: true, total: 12345678 }, null, 2);

    expect(redact(newReport(12345678))).toBe(newReport('<redacted>'));
    expect(redact('応答: {"password":12345678,"total":12345678,"tokens":12}')).toBe(
      '応答: {"password":"<redacted>","total":12345678,"tokens":12}',
    );
  });

  it('ヘッダの行に書いた秘密を伏せ、QA の Cookie とふつうの行は残す', () => {
    const newLines = (key: string, cookie: string): string =>
      [
        `> x-api-key: ${key}`,
        `Set-Cookie: ${cookie}`,
        `cookie: ${cookie}`,
        'Cookie: keel_qa_role=admin; keel_qa_user=u1',
        'content-type: application/json',
        '  --token-color: red;',
        '  password: string;',
        '  cookie: Cookie;',
      ].join('\r\n');

    expect(redact(newLines('fake key 1', 'sid="fake"; Path=/'))).toBe(
      newLines('<redacted>', '<redacted>'),
    );
  });

  it.each([
    ['値が先', (value: string) => `x {"value":"${value}","name":"Cookie"}`],
    ['値が先で、空白がある', (value: string) => `x { "value" : "${value}" , "name" : "Cookie" }`],
    ['名前が先で、空白がある', (value: string) => `x { "name" : "Cookie" , "value" : "${value}" }`],
  ])('1 行の JSON の、名前と値の組の書き方が違っても伏せる: %s', (_name, newText) => {
    expect(redact(newText('sid=fake'))).toBe(newText('<redacted>'));
    expect(redact(newText('keel_qa_role=admin'))).toBe(newText('keel_qa_role=admin'));
    expect(issueWith({ name: '1-trace.network', content: newText('sid=fake') })).toBe(
      'secret_found',
    );
  });

  it('body という名前の短い語は、添付とみなさない', () => {
    ['PASS', 'DONE', 'user', 'abcdefghijkl'].forEach((word) => {
      const block = JSON.stringify({ request: { body: word } }, null, 2);

      expect(redact(block)).toBe(block);
      expect(redact(`x {"body":"${word}"}`)).toBe(`x {"body":"${word}"}`);
    });
    expect(redact('{"body":"/////////////w=="}')).toBe('{"body":"<binary>"}');
  });

  it('16 文字より短い base64 の添付も、文章として読めれば開いて伏せる', () => {
    const encoded = encode('pwd=abcde');

    expect(encoded).toHaveLength(12);
    expect(redact(JSON.stringify({ buffer: encoded }, null, 2))).toBe(
      JSON.stringify({ buffer: encode('pwd=<redacted>') }, null, 2),
    );
    expect(redact(`x {"body":"${encoded}"}`)).toBe(`x {"body":"${encode('pwd=<redacted>')}"}`);
    expect(redact('{"body":"////////"}')).toBe('{"body":"////////"}');
  });

  it('body の値が既知の秘密そのものなら、base64 として開けても伏せる', () => {
    const value = encode('a clean text');

    [0, 2].forEach((indent) => {
      expect(
        redact(JSON.stringify({ body: value }, null, indent), [QaSecretValueSchema.parse(value)]),
      ).toBe(JSON.stringify({ body: '<redacted>' }, null, indent));
    });
  });

  it('一方がもう一方の先頭と同じ 2 つの秘密は、長いほうから伏せて残りを出さない', () => {
    const secrets = ['fake-secret-0001', 'fake-secret-0001-long'].map((value) =>
      QaSecretValueSchema.parse(value),
    );

    expect(redact('a fake-secret-0001-long b fake-secret-0001 c', secrets)).toBe(
      'a <redacted> b <redacted> c',
    );
  });

  it('終わりの行が無い秘密鍵は、途中で切れたものとみなして、文章の終わりまで伏せる', () => {
    const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

    expect(redact(`前\n${begin}\nZmFrZQ\n後`)).toBe('前\n<redacted>');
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

  it('ヘッダに似た語が 1 行に長く並んでいても、時間が長さの 2 乗に増えない', () => {
    const text = 'cookie:'.repeat(200_000);

    expect(redact(text)).toBe(text);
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

  it('見出しだけの行の次にある普通の文は残し、次の行にある認証情報は伏せる', () => {
    expect(redact('missing authorization: token\nGET /api/x 401')).toBe(
      'missing authorization: token\nGET /api/x 401',
    );
    expect(redact('Authorization: Token\nhunter2hunter2')).toBe('Authorization: <redacted>');
    expect(redact('export AUTHORIZATION="Digest username=u,\n  response=hunter2hunter2"')).toBe(
      'export AUTHORIZATION=<redacted>',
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

describe('inspectQaTrace', () => {
  it('秘密の無い trace は通す', () => {
    expect(inspect(CLEAN_FILES)).toEqual(ok(undefined));
  });

  it.each<[string, QaZipFixture]>([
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

  it.each([['src/a.ts'], ['resources/a.html']])(
    '%s の、乱数らしくない sk- の識別子では落とさず、sk- の鍵では落とす',
    (name) => {
      const newFile = (value: string): QaZipFixture => ({ name, content: `<i id="${value}">` });

      expect(issueWith(newFile('sk-toggle-button-group-2-columns-wide'))).toBeNull();
      expect(issueWith(newFile('sk-123e4567-e89b-42d3-a456-426614174000'))).toBe('secret_found');
      expect(
        issueWith(
          newFile('sk-toggle-button-group-2-columns-wide sk-123e4567-e89b-42d3-a456-426614174000'),
        ),
      ).toBe('secret_found');
      expect(
        issueWith(
          newFile('sk-123e4567-e89b-42d3-a456-426614174000 sk-toggle-button-group-2-columns-wide'),
        ),
      ).toBe('secret_found');
    },
  );

  it('見出しの次の行に、数字の無い既知の鍵があっても落とす', () => {
    const content = `Authorization: Bearer\nAKIA${'X'.repeat(16)} was rejected`;

    expect(issueWith({ name: 'resources/a.html', content })).toBe('secret_found');
    expect(redact(content)).toBe('Authorization: <redacted> was rejected');
  });

  it('画像は既知の値だけを調べ、秘密らしい形の並びでは落とさない（既知の限界）', () => {
    const png = Buffer.concat([PNG, Buffer.from(FAKE_JWT)]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(FAKE_JWT)]);

    expect(issueWith({ name: 'a.png', content: png })).toBeNull();
    expect(issueWith({ name: 'a.jpeg', content: jpeg })).toBeNull();
  });

  it('画像でないファイルが 8 MiB を超える trace は、確かめられないので落とす', () => {
    const limit = 8 * 1024 * 1024;
    const newFile = (bytes: number, head = Buffer.alloc(0)): QaZipFixture => ({
      name: 'resources/a.bin',
      content: Buffer.concat([head, Buffer.alloc(bytes - head.length, '\n')]),
    });

    expect(issueWith(newFile(limit))).toBeNull();
    expect(issueWith(newFile(limit + 1))).toBe('trace_unreadable');
    expect(issueWith(newFile(limit + 1, PNG))).toBeNull();
  });

  it('読めない trace と、trace の記録が無い zip は、確かめられないので落とす', () => {
    expect(
      inspectQaTrace({ trace: Buffer.from('broken'), secrets: SECRETS })._unsafeUnwrapErr(),
    ).toBe('trace_unreadable');
    expect(inspect([{ name: 'a.txt', content: 'x' }])._unsafeUnwrapErr()).toBe('trace_unreadable');
  });

  it('一覧に載っていないすき間に既知の値を隠した trace は、確かめられないので落とす', () => {
    const trace = newQaZip(CLEAN_FILES);
    const end = trace.subarray(-22);
    const comment = Buffer.from(FAKE);
    end.writeUInt16LE(comment.length, 20);

    expect(
      inspectQaTrace({
        trace: Buffer.concat([trace, comment]),
        secrets: SECRETS,
      })._unsafeUnwrapErr(),
    ).toBe('trace_unreadable');
  });
});
