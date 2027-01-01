import { z } from 'zod';
import type { Port } from './featuremap.type.ts';
import {
  ProcessIdSchema,
  type QaCurrentPid,
  type QaFilePath,
  type QaIsProcessAlive,
  type QaNow,
  type QaRunId,
  QaRunIdSchema,
} from './qa.type.ts';
import type { QaDatabaseUrl } from './qa-env.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const QaMachineLockKeySchema = z
  .string()
  .regex(/^(?:db-[^/]+-\d+|port-\d+)$/)
  .brand<'QaMachineLockKey'>();

export type QaMachineLockKey = z.infer<typeof QaMachineLockKeySchema>;

export const QaMachineLockOwnerSchema = z
  .object({
    pid: ProcessIdSchema,
    runId: QaRunIdSchema,
    acquiredAt: z.string().datetime(),
  })
  .readonly();

export type QaMachineLockOwner = z.infer<typeof QaMachineLockOwnerSchema>;

export type QaMachineResources = {
  readonly databaseUrl: QaDatabaseUrl;
  readonly ports: readonly Port[];
};

export type QaMachineLockReclaim = {
  readonly path: QaFilePath;
  readonly deadOwner: QaMachineLockOwner;
};

export type QaMachineLockDeps = {
  readonly now: QaNow;
  readonly currentPid: QaCurrentPid;
  readonly isProcessAlive: QaIsProcessAlive;
  readonly onReclaimed: (reclaim: QaMachineLockReclaim) => void;
};

export type QaMachineLockRequest = {
  readonly locksDir: DirectoryPath;
  readonly keys: readonly QaMachineLockKey[];
  readonly runId: QaRunId;
};

export type QaMachineLocks = {
  readonly paths: readonly QaFilePath[];
  readonly release: () => void;
};

export type QaMachineLockReadFailure = 'missing' | 'unreadable';
