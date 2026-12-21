import { err, ok, type Result } from 'neverthrow';
import { newInvalidArgumentError } from './errors.ts';
import type { InvalidArgumentError } from './errors.type.ts';
import {
  type KeelEnv,
  KeelEnvRecordSchema,
  KeelEnvSchema,
  type KeelEnvValue,
} from './keel-env.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export const parseKeelEnv = (env: unknown): Result<KeelEnv, InvalidArgumentError> => {
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    return validateZodSchema(KeelEnvSchema, env);
  }
  if (!Object.hasOwn(env, 'KEEL_ENV')) {
    return validateZodSchema(KeelEnvSchema, undefined);
  }
  return validateZodSchema(KeelEnvRecordSchema, env).map((record) => record.KEEL_ENV);
};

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
