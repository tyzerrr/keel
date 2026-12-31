import { describe, expect, it } from 'vitest';
import { readQaDatabasePort, verifyQaDatabasePort } from './qa-database-port.ts';
import { QaDatabaseServiceSchema, QaPublishedAddressesSchema } from './qa-database-port.type.ts';
import { QaDatabaseUrlSchema } from './qa-env.type.ts';

const verify = (databaseUrl: string, published: string) =>
  verifyQaDatabasePort({
    databaseUrl: QaDatabaseUrlSchema.parse(databaseUrl),
    service: QaDatabaseServiceSchema.parse('postgres'),
    published: QaPublishedAddressesSchema.parse(published),
  });

describe('readQaDatabasePort', () => {
  it.each([
    { databaseUrl: 'postgresql://keel@127.0.0.1:6543/keel_qa', port: '6543' },
    { databaseUrl: 'postgresql://keel@127.0.0.1/keel_qa', port: '5432' },
    { databaseUrl: 'postgresql://keel@[::1]/keel_qa', port: '5432' },
    { databaseUrl: 'postgresql://keel@127.0.0.1:5432/keel_qa?port=6543', port: '6543' },
    { databaseUrl: 'postgresql://keel@127.0.0.1/keel_qa?port=06543', port: '6543' },
    { databaseUrl: 'postgresql://keel@127.0.0.1:6543/keel_qa?port=', port: '6543' },
    { databaseUrl: 'postgresql://keel@127.0.0.1:6543/keel_qa?port=abc', port: '5432' },
  ])('$databaseUrl のポートは $port', ({ databaseUrl, port }) => {
    expect(readQaDatabasePort(QaDatabaseUrlSchema.parse(databaseUrl))).toBe(port);
  });
});

describe('verifyQaDatabasePort', () => {
  it.each([
    { databaseUrl: 'postgresql://keel@127.0.0.1:6543/keel_qa', published: '0.0.0.0:6543\n' },
    { databaseUrl: 'postgresql://keel@localhost/keel_qa', published: '127.0.0.1:5432\n' },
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

  it.each([
    { label: '空の出力', published: '' },
    { label: '公開していないときの :0', published: ':0\n' },
  ])('$label では、同じ DB だと確かめられないので止める', ({ published }) => {
    expect(
      verify('postgresql://keel@127.0.0.1:5432/keel_qa', published)._unsafeUnwrapErr(),
    ).toMatchObject({ exitCode: 2, code: 'database_port_mismatch' });
  });
});
