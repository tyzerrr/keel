import { describe, expect, it } from 'vitest';
import { parseQaDatabasePorts, verifyQaDatabasePort } from './qa-database-port.ts';
import {
  QaDatabaseServiceSchema,
  QaPublishedAddressesSchema,
  type QaPublishedPort,
} from './qa-database-port.type.ts';
import { QaDatabaseUrlSchema } from './qa-env.type.ts';

const verifyPublished = (databaseUrl: string, published: QaPublishedPort) =>
  verifyQaDatabasePort({
    databaseUrl: QaDatabaseUrlSchema.parse(databaseUrl),
    service: QaDatabaseServiceSchema.parse('postgres'),
    published,
  });

const verify = (databaseUrl: string, output: string) =>
  verifyPublished(databaseUrl, {
    kind: 'published',
    addresses: QaPublishedAddressesSchema.parse(output),
  });

describe('parseQaDatabasePorts', () => {
  it.each([
    { url: 'postgresql://keel@127.0.0.1:6543/keel_qa', written: '6543', effective: '6543' },
    { url: 'postgresql://keel@127.0.0.1/keel_qa', written: '5432', effective: '5432' },
    { url: 'postgresql://keel@[::1]/keel_qa', written: '5432', effective: '5432' },
    { url: 'postgresql://keel@db:5432/keel_qa?port=6543', written: '5432', effective: '6543' },
    { url: 'postgresql://keel@db/keel_qa?port=006543', written: '5432', effective: '6543' },
    { url: 'postgresql://keel@db/keel_qa?port=1&port=65535', written: '5432', effective: '65535' },
  ])('$url は、書いてあるポートが $written、つなぐポートが $effective', (params) => {
    expect(parseQaDatabasePorts(QaDatabaseUrlSchema.parse(params.url))._unsafeUnwrap()).toEqual({
      written: params.written,
      effective: params.effective,
    });
  });

  it.each([
    'postgresql://keel:s3cret@db/keel_qa?port=100000000000000000000000',
    'postgresql://keel:s3cret@db/keel_qa?port=65536',
    'postgresql://keel:s3cret@db/keel_qa?port=0',
    'postgresql://keel:s3cret@db/keel_qa?port=',
    'postgresql://keel:s3cret@db/keel_qa?port=abc',
    'postgresql://keel:s3cret@db:0/keel_qa',
    's3cret',
  ])('%s は、中身を出さずに config_invalid (exit 2) を返す', (url) => {
    const failure = parseQaDatabasePorts(QaDatabaseUrlSchema.parse(url))._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 2, code: 'config_invalid', phase: 'PREFLIGHT' });
    expect(failure.message).not.toContain('s3cret');
  });
});

describe('verifyQaDatabasePort', () => {
  it.each([
    { databaseUrl: 'postgresql://keel@127.0.0.1:6543/keel_qa', published: '0.0.0.0:6543\n' },
    { databaseUrl: 'postgresql://keel@localhost/keel_qa', published: '127.0.0.1:5432\n' },
    { databaseUrl: 'postgresql://keel@db/keel_qa?port=6543', published: '0.0.0.0:6543\n' },
    {
      databaseUrl: 'postgresql://keel@localhost:6543/keel_qa',
      published: '0.0.0.0:6543\n[::]:6543\n',
    },
  ])('$databaseUrl と $published は一致する', ({ databaseUrl, published }) => {
    expect(verify(databaseUrl, published)._unsafeUnwrap()).toBeUndefined();
  });

  it.each([
    { label: '違うポート', published: '0.0.0.0:5432\n' },
    { label: '末尾だけが同じポート', published: '0.0.0.0:16543\n' },
  ])('$label を公開していれば、両方のポートを示して止める', ({ published }) => {
    const failure = verify(
      'postgresql://keel:s3cret@127.0.0.1:6543/keel_qa',
      published,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      code: 'database_port_mismatch',
      phase: 'DB_PREPARE',
    });
    expect(failure.message).toContain('6543');
    expect(failure.message).toContain(published.trim().split(':').at(-1));
    expect(failure.message).not.toContain('s3cret');
  });

  it('クエリの port と違うポートを公開していれば、書いてあるポートと同じでも止める', () => {
    expect(
      verify('postgresql://keel@db:5432/keel_qa?port=6543', '0.0.0.0:5432\n')._unsafeUnwrapErr(),
    ).toMatchObject({ code: 'database_port_mismatch' });
  });

  it.each([
    { label: '空の出力', published: '' },
    { label: '公開していないときの :0', published: ':0\n' },
    { label: 'コロンの無い行', published: '5432\n' },
    { label: 'ポートの後に文字が続く行', published: '0.0.0.0:5432 (tcp)\n' },
  ])('$label では、公開していないと示して止める', ({ published }) => {
    const failure = verify(
      'postgresql://keel@127.0.0.1:5432/keel_qa',
      published,
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 2, code: 'database_port_mismatch' });
    expect(failure.message).toContain('サービス postgres は 5432 番を公開していません');
  });

  it('公開していないと分かっていれば、公開していないと示して止める', () => {
    const failure = verifyPublished('postgresql://keel@127.0.0.1:5432/keel_qa', {
      kind: 'unpublished',
    })._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 2, code: 'database_port_mismatch' });
    expect(failure.message).toContain('サービス postgres は 5432 番を公開していません');
  });

  it('行末が CRLF でも、2 行目のポートと一致する', () => {
    expect(
      verify(
        'postgresql://keel@127.0.0.1:5432/keel_qa',
        '0.0.0.0:5433\r\n[::]:5432\r\n',
      )._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it('公開しているポートは、同じものを 1 度だけ、違うものは全部、文に出す', () => {
    const failure = verify(
      'postgresql://keel@127.0.0.1:5432/keel_qa',
      '0.0.0.0:5433\n[::]:5433\n127.0.0.1:5434\n',
    )._unsafeUnwrapErr();

    expect(failure.message).toContain('公開しているポートは 5433, 5434 です');
  });
});
