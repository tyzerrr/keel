import { newInvalidArgumentError, type TenantId, type UserId } from '@keel/runtime';
import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  DEFAULT_QA_BASE_URL,
  DEFAULT_QA_SESSION,
  newQaSessionCookies,
  newQaSessionHeaders,
  parseQaBaseUrl,
  parseQaRole,
  parseQaSession,
} from './qa-session.js';
import type { QaRole, QaSession } from './qa-session.type.js';

describe('parseQaSession', () => {
  it('tenantId・role・userId が揃っている場合はそのまま QaSession を返す', () => {
    const result = parseQaSession({
      tenantId: 'tenant-b',
      role: 'member',
      userId: 'user-custom-1',
    });

    expect(result).toEqual(
      ok({
        tenantId: 'tenant-b',
        role: 'member',
        userId: 'user-custom-1',
      }),
    );
  });

  it('userId を省略した場合は user-${role}-${tenantId} で補完される', () => {
    const result = parseQaSession({
      tenantId: 'tenant-b',
      role: 'viewer',
    });

    expect(result).toEqual(
      ok({
        tenantId: 'tenant-b',
        role: 'viewer',
        userId: 'user-viewer-tenant-b',
      }),
    );
  });

  it('tenantId が空文字の場合は InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: '', role: 'admin' })).toEqual(
      err(newInvalidArgumentError('テナント ID が不正です')),
    );
  });

  it('role が空文字の場合は InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: '' })).toEqual(
      err(newInvalidArgumentError('ロールが不正です')),
    );
  });

  it('userId が空文字の場合は補完せず InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: 'admin', userId: '' })).toEqual(
      err(newInvalidArgumentError('ユーザー ID が不正です')),
    );
  });
});

describe('QaSession 型制約', () => {
  it('TenantId・UserId・QaRole は相互に取り違えられない', () => {
    expectTypeOf<TenantId>().not.toExtend<UserId>();
    expectTypeOf<TenantId>().not.toExtend<QaRole>();
    expectTypeOf<UserId>().not.toExtend<QaRole>();
  });

  it('素の文字列オブジェクトは QaSession に代入できない', () => {
    expectTypeOf<{ tenantId: string; userId: string; role: string }>().not.toExtend<QaSession>();
  });
});

describe('DEFAULT_QA_SESSION', () => {
  it('tenant-a・admin と既定の userId を持つ', () => {
    expect(DEFAULT_QA_SESSION).toEqual({
      tenantId: 'tenant-a',
      role: 'admin',
      userId: 'user-admin-tenant-a',
    });
  });
});

describe('parseQaRole', () => {
  it('空でない文字列からロールを作れる', () => {
    expect(parseQaRole('admin')).toEqual(ok('admin'));
  });

  it('空文字からは作れない', () => {
    expect(parseQaRole('')).toEqual(err(newInvalidArgumentError('ロールが不正です')));
  });
});

describe('parseQaBaseUrl', () => {
  it('http または https の URL を受け入れる', () => {
    expect(parseQaBaseUrl('http://127.0.0.1:5173')).toEqual(ok('http://127.0.0.1:5173'));
    expect(parseQaBaseUrl('https://app.example.com/invoices')).toEqual(
      ok('https://app.example.com/invoices'),
    );
  });

  it('URL 形式でない文字列は拒否する', () => {
    expect(parseQaBaseUrl('not-a-url')).toEqual(
      err(newInvalidArgumentError('ベース URL が不正です')),
    );
  });

  it('http と https 以外のスキームは拒否する', () => {
    expect(parseQaBaseUrl('ftp://example.com')).toEqual(
      err(newInvalidArgumentError('ベース URL は http または https で指定してください')),
    );
  });
});

describe('newQaSessionHeaders', () => {
  it('x-keel-tenant-id・x-keel-role・x-keel-user-id ヘッダを生成する', () => {
    const session = parseQaSession({
      tenantId: 'tenant-c',
      role: 'billing',
      userId: 'user-42',
    })._unsafeUnwrap();

    expect(newQaSessionHeaders(session)).toEqual({
      'x-keel-tenant-id': 'tenant-c',
      'x-keel-role': 'billing',
      'x-keel-user-id': 'user-42',
    });
  });
});

describe('newQaSessionCookies', () => {
  it('指定したベース URL のホスト名で 3 つの QA Cookie を生成する', () => {
    const session = parseQaSession({
      tenantId: 'tenant-b',
      role: 'viewer',
    })._unsafeUnwrap();
    const baseUrl = parseQaBaseUrl('https://staging.example.com:8443/app')._unsafeUnwrap();

    expect(newQaSessionCookies(session, baseUrl)).toEqual([
      {
        name: 'keel_qa_tenant',
        value: 'tenant-b',
        domain: 'staging.example.com',
        path: '/',
      },
      {
        name: 'keel_qa_role',
        value: 'viewer',
        domain: 'staging.example.com',
        path: '/',
      },
      {
        name: 'keel_qa_user',
        value: 'user-viewer-tenant-b',
        domain: 'staging.example.com',
        path: '/',
      },
    ]);
  });

  it('ベース URL を省略した場合は既定の 127.0.0.1 ドメインを使う', () => {
    expect(DEFAULT_QA_BASE_URL).toBe('http://127.0.0.1:5173');
    expect(newQaSessionCookies(DEFAULT_QA_SESSION)).toEqual([
      {
        name: 'keel_qa_tenant',
        value: 'tenant-a',
        domain: '127.0.0.1',
        path: '/',
      },
      {
        name: 'keel_qa_role',
        value: 'admin',
        domain: '127.0.0.1',
        path: '/',
      },
      {
        name: 'keel_qa_user',
        value: 'user-admin-tenant-a',
        domain: '127.0.0.1',
        path: '/',
      },
    ]);
  });
});
