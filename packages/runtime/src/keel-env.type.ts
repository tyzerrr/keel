import { z } from 'zod';

const INVALID_KEEL_ENV =
  'KEEL_ENV には local / qa / fuzz / staging / production のいずれかを指定してください';

export const KEEL_ENV_VALUES = ['local', 'qa', 'fuzz', 'staging', 'production'] as const;

export const KeelEnvValueSchema = z.enum(KEEL_ENV_VALUES, { message: INVALID_KEEL_ENV });

export type KeelEnvValue = z.infer<typeof KeelEnvValueSchema>;

export const KeelEnvSchema = KeelEnvValueSchema.brand<'KeelEnv'>();

export type KeelEnv = z.infer<typeof KeelEnvSchema>;

export const KeelEnvRecordSchema = z.object({ KEEL_ENV: KeelEnvSchema });
