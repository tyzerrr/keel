import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { apiDirectoryStructureRule } from './api-directory-structure.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run('api-directory-structure', apiDirectoryStructureRule, {
  valid: [
    {
      name: 'domain 配下は許可される',
      filename: '/repo/apps/api/src/domain/client/client.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/interfaces 配下は許可される',
      filename: '/repo/apps/api/src/usecase/interfaces/container.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/interactors 配下は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/services 配下は許可される',
      filename: '/repo/apps/api/src/usecase/services/billing-service.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/repositories 配下は許可される',
      filename: '/repo/apps/api/src/usecase/repositories/billing-repository.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/di 配下は許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/presentation 配下は許可される',
      filename: '/repo/apps/api/src/adapter/presentation/routes/clients.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/infrastructure 配下は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const x = 1;',
    },
    {
      name: '__qa 配下は許可される',
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルートエントリ (app.ts / app.type.ts / index.ts / main.ts / qa-main.ts / openapi-print.ts) は許可される',
      filename: '/repo/apps/api/src/app.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'openapi-print.ts は許可される',
      filename: '/repo/apps/api/src/openapi-print.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'main.ts は許可される',
      filename: '/repo/apps/api/src/main.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'qa-main.ts は許可される',
      filename: '/repo/apps/api/src/qa-main.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'qa-main.type.ts は許可される',
      filename: '/repo/apps/api/src/qa-main.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'app.type.ts は許可される',
      filename: '/repo/apps/api/src/app.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'ルート直下のエントリポイントテスト app.test.ts は許可される',
      filename: '/repo/apps/api/src/app.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルート直下のエントリポイントテスト index.test.ts は許可される',
      filename: '/repo/apps/api/src/index.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルート直下のエントリポイントテスト main.spec.ts は許可される',
      filename: '/repo/apps/api/src/main.spec.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルート直下のエントリポイントテスト qa-main.test.ts は許可される',
      filename: '/repo/apps/api/src/qa-main.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルート直下のエントリポイントテスト openapi-print.spec.ts は許可される',
      filename: '/repo/apps/api/src/openapi-print.spec.ts',
      code: 'export const x = 1;',
    },
    {
      name: '相対パス先頭のエントリポイントテストも許可される',
      filename: 'apps/api/src/app.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: '実装と同じレイヤーに置いたテストは許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: '相対パス先頭のレイヤー配下テストも許可される',
      filename: 'apps/api/src/usecase/interactors/client-interactor.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'apps/api/src 以外の src 直下テストは対象外',
      filename: '/repo/packages/runtime/src/client-interactor.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: '相対パス先頭の apps/api/src/ も正規化して許可判定される',
      filename: 'apps/api/src/domain/invoice.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'Windows バックスラッシュ区切りのパスも許可判定される',
      filename: 'C:\\workspace\\apps\\api\\src\\domain\\invoice.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'apps/api/src 以外のファイルは対象外',
      filename: '/repo/packages/runtime/src/utils/helper.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'my-apps/api/src のように境界が異なるパスは対象外',
      filename: '/repo/my-apps/api/src/db/schema.ts',
      code: 'export const x = 1;',
    },
  ],
  invalid: [
    {
      name: 'features 配下は禁止',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/service.ts' },
        },
      ],
    },
    {
      name: 'utils 配下は禁止',
      filename: '/repo/apps/api/src/utils/helper.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'utils/helper.ts' },
        },
      ],
    },
    {
      name: 'db 配下は禁止',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'db/schema.ts' },
        },
      ],
    },
    {
      name: 'usecase 直下のファイルは禁止',
      filename: '/repo/apps/api/src/usecase/client-usecase.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'usecase/client-usecase.ts' },
        },
      ],
    },
    {
      name: 'ルート直下の未許可型ファイルは禁止',
      filename: '/repo/apps/api/src/misc.type.ts',
      code: 'export type X = number;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'misc.type.ts' },
        },
      ],
    },
    {
      name: 'main / qa-main 以外の *-main.ts は禁止',
      filename: '/repo/apps/api/src/foo-main.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'foo-main.ts' },
        },
      ],
    },
    {
      name: 'ルート直下のエントリポイント以外のテストは禁止',
      filename: '/repo/apps/api/src/client-interactor.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'client-interactor.test.ts' },
        },
      ],
    },
    {
      name: '相対パス先頭のエントリポイント以外のテストも禁止',
      filename: 'apps/api/src/client-interactor.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'client-interactor.test.ts' },
        },
      ],
    },
    {
      name: 'ルート直下のエントリポイント以外の *.spec.ts も禁止',
      filename: '/repo/apps/api/src/client-interactor.spec.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'client-interactor.spec.ts' },
        },
      ],
    },
    {
      name: 'エントリポイント名を接尾辞に持つだけのテストは禁止',
      filename: '/repo/apps/api/src/foo-main.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'foo-main.test.ts' },
        },
      ],
    },
    {
      name: 'エントリポイント名を接頭辞に持つだけのテストは禁止',
      filename: '/repo/apps/api/src/app-helpers.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'app-helpers.test.ts' },
        },
      ],
    },
    {
      name: 'エントリポイントの型ファイルに対するテスト名は禁止',
      filename: '/repo/apps/api/src/app.type.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'app.type.test.ts' },
        },
      ],
    },
    {
      name: 'Windows パス区切りのルート直下テストも検出される',
      filename: 'C:\\repo\\apps\\api\\src\\client-interactor.test.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'client-interactor.test.ts' },
        },
      ],
    },
    {
      name: 'Windows パス区切りの不正配置も検出される',
      filename: 'C:\\repo\\nested\\apps\\api\\src\\features\\invoice\\service.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/service.ts' },
        },
      ],
    },
    {
      name: '旧エントリポイント名 openapi-check.ts は禁止（openapi-print.ts へ置き換え済み）',
      filename: '/repo/apps/api/src/openapi-check.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'openapi-check.ts' },
        },
      ],
    },
    {
      name: '旧エントリポイントテスト openapi-check.spec.ts は禁止',
      filename: '/repo/apps/api/src/openapi-check.spec.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'openapi-check.spec.ts' },
        },
      ],
    },
    {
      name: '相対パス先頭の apps/api/src/ 配下の不正配置も検出される',
      filename: 'apps/api/src/utils/helper.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'utils/helper.ts' },
        },
      ],
    },
  ],
});

describe('api-directory-structure messages', () => {
  it('src 直下に置けるテストがエントリポイントに限られることと移動先を示す', () => {
    const message = apiDirectoryStructureRule.meta.messages.invalidLocation;
    expect(message).toContain('violates Clean Architecture layout');
    expect(message).toContain('{app,index,main,qa-main,openapi-print}.{test,spec}.ts');
    expect(message).toContain('usecase/interactors/client-interactor.test.ts');
  });
});
