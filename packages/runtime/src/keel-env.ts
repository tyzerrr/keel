import { err, ok, type Result } from 'neverthrow';
import { newInvalidArgumentError } from './errors.js';
import type { InvalidArgumentError } from './errors.type.js';
import {
  type KeelEnv,
  KeelEnvRecordSchema,
  KeelEnvSchema,
  type KeelEnvValue,
} from './keel-env.type.js';
import { validate } from './validate.js';

const isEnvRecord = (env: unknown): boolean =>
  typeof env === 'object' && env !== null && !Array.isArray(env);

export const parseKeelEnv = (env: unknown): Result<KeelEnv, InvalidArgumentError> =>
  isEnvRecord(env)
    ? validate(KeelEnvRecordSchema, env).map((record) => record.KEEL_ENV)
    : validate(KeelEnvSchema, env);

const describeAllowed = (allowed: readonly KeelEnvValue[]): string =>
  allowed.length === 0 ? 'なし' : allowed.join(' / ');

export const parseAllowedKeelEnv = (
  env: unknown,
  allowed: readonly KeelEnvValue[],
): Result<KeelEnv, InvalidArgumentError> =>
  parseKeelEnv(env).andThen((keelEnv) =>
    allowed.includes(keelEnv)
      ? ok(keelEnv)
      : err(
          newInvalidArgumentError(
            `KEEL_ENV=${keelEnv} はこの環境では起動できません (許可: ${describeAllowed(allowed)})`,
          ),
        ),
  );
