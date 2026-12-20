import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { newInvalidArgumentError } from './errors.js';
import { parseAllowedKeelEnv, parseKeelEnv } from './keel-env.js';
import {
  KEEL_ENV_VALUES,
  type KeelEnv,
  KeelEnvSchema,
  type KeelEnvValue,
} from './keel-env.type.js';

const INVALID_KEEL_ENV = newInvalidArgumentError(
  'KEEL_ENV には local / qa / fuzz / staging / production のいずれかを指定してください',
);

const SERVER_ENVS: readonly KeelEnvValue[] = ['staging', 'production'];
const QA_ENVS: readonly KeelEnvValue[] = ['local', 'qa', 'fuzz'];

describe('KeelEnvSchema', () => {
  it('5 種類の環境名だけを定義する', () => {
    expect(KEEL_ENV_VALUES).toEqual(['local', 'qa', 'fuzz', 'staging', 'production']);
  });

  it('ブランド型は素の文字列と区別される', () => {
    expectTypeOf<KeelEnv>().toExtend<KeelEnvValue>();
    expectTypeOf<KeelEnvValue>().not.toExtend<KeelEnv>();
    expectTypeOf<string>().not.toExtend<KeelEnv>();
    expectTypeOf(KeelEnvSchema.parse('qa')).toEqualTypeOf<KeelEnv>();
  });
});

describe('parseKeelEnv', () => {
  it.each(KEEL_ENV_VALUES)('文字列 %s をそのまま受け付ける', (value) => {
    expect(parseKeelEnv(value)).toEqual(ok(value));
  });

  it('環境変数レコードから KEEL_ENV を読み取り、他の変数は無視する', () => {
    expect(parseKeelEnv({ KEEL_ENV: 'qa', PATH: '/usr/bin', HOME: '/home/keel' })).toEqual(
      ok('qa'),
    );
  });

  it('null プロトタイプかつ KEEL_ENV が自前プロパティのレコードを受け付ける', () => {
    const env = Object.assign(Object.create(null), { KEEL_ENV: 'qa' });
    expect(parseKeelEnv(env)).toEqual(ok('qa'));
  });

  it.each([
    ['KEEL_ENV が未設定のレコード', { PATH: '/usr/bin' }],
    ['KEEL_ENV がプロトタイプにのみ存在するレコード', Object.create({ KEEL_ENV: 'qa' })],
    ['KEEL_ENV が undefined のレコード', { KEEL_ENV: undefined }],
    ['KEEL_ENV が空文字のレコード', { KEEL_ENV: '' }],
    ['KEEL_ENV が未知の値のレコード', { KEEL_ENV: 'prod' }],
    ['KEEL_ENV が大文字のレコード', { KEEL_ENV: 'QA' }],
    ['空のレコード', {}],
    ['undefined', undefined],
    ['null', null],
    ['空文字', ''],
    ['未知の文字列', 'development'],
    ['前後に空白を含む文字列', ' qa '],
    ['数値', 1],
    ['配列', ['qa']],
  ])('%s は fail-closed で InvalidArgument になる', (_label, env) => {
    expect(parseKeelEnv(env)).toEqual(err(INVALID_KEEL_ENV));
  });
});

describe('parseAllowedKeelEnv', () => {
  it.each(['staging', 'production'])('本番エントリポイントは %s で起動できる', (value) => {
    expect(parseAllowedKeelEnv({ KEEL_ENV: value }, SERVER_ENVS)).toEqual(ok(value));
  });

  it.each(['local', 'qa', 'fuzz'])('本番エントリポイントは %s を拒否する', (value) => {
    expect(parseAllowedKeelEnv({ KEEL_ENV: value }, SERVER_ENVS)).toEqual(
      err(
        newInvalidArgumentError(
          `KEEL_ENV=${value} はこの環境では起動できません (許可: staging / production)`,
        ),
      ),
    );
  });

  it.each(['local', 'qa', 'fuzz'])('QA エントリポイントは %s で起動できる', (value) => {
    expect(parseAllowedKeelEnv(value, QA_ENVS)).toEqual(ok(value));
  });

  it.each(['staging', 'production'])('QA エントリポイントは %s を拒否する', (value) => {
    expect(parseAllowedKeelEnv(value, QA_ENVS)).toEqual(
      err(
        newInvalidArgumentError(
          `KEEL_ENV=${value} はこの環境では起動できません (許可: local / qa / fuzz)`,
        ),
      ),
    );
  });

  it('直接の値と環境変数レコードで同じ結果になる', () => {
    expect(parseAllowedKeelEnv('fuzz', QA_ENVS)).toEqual(
      parseAllowedKeelEnv({ KEEL_ENV: 'fuzz', PATH: '/usr/bin' }, QA_ENVS),
    );
    expect(parseAllowedKeelEnv('fuzz', QA_ENVS)).toEqual(ok('fuzz'));
  });

  it.each([
    ['未設定', {}],
    ['空文字', { KEEL_ENV: '' }],
    ['未知の値', { KEEL_ENV: 'dev' }],
    ['undefined', undefined],
  ])('KEEL_ENV が%sなら許可リストに関係なく拒否する', (_label, env) => {
    expect(parseAllowedKeelEnv(env, KEEL_ENV_VALUES)).toEqual(err(INVALID_KEEL_ENV));
  });

  it('許可リストが空なら有効な KEEL_ENV でも拒否する', () => {
    expect(parseAllowedKeelEnv('qa', [])).toEqual(
      err(newInvalidArgumentError('KEEL_ENV=qa はこの環境では起動できません (許可: なし)')),
    );
  });
});
