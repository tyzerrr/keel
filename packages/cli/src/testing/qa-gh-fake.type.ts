import { z } from 'zod';
import type { ExecParams, ExecRunner } from '../runner.type.ts';

export const FakeGhCommandSchema = z.enum([
  'api contents',
  'api immutable-releases',
  'repo view',
  'release view',
  'release create',
  'release upload',
]);

export type FakeGhCommand = z.infer<typeof FakeGhCommandSchema>;

const FakeGhOutputSchema = z
  .object({
    exitCode: z.number().optional(),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
  })
  .strict()
  .readonly();

export type FakeGhOutput = z.infer<typeof FakeGhOutputSchema>;

const FakeGhAssetSchema = z
  .object({
    name: z.string(),
    size: z.number(),
    digest: z.string().nullable(),
    state: z.string(),
    url: z.string().optional(),
  })
  .strict();

export type FakeGhAsset = Readonly<z.infer<typeof FakeGhAssetSchema>>;

const NamedFakeGhAssetSchema = z
  .object({
    name: z.string(),
    size: z.number().optional(),
    digest: z.string().nullable().optional(),
    state: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();

export type NamedFakeGhAsset = Readonly<z.infer<typeof NamedFakeGhAssetSchema>>;

const FakeGhReleaseSchema = z
  .object({
    isDraft: z.boolean(),
    isImmutable: z.boolean(),
    assets: z.array(FakeGhAssetSchema.readonly()).readonly(),
  })
  .strict()
  .readonly();

export type FakeGhRelease = z.infer<typeof FakeGhReleaseSchema>;

const FakeGitHubStateSchema = z
  .object({
    setting: z.string().optional(),
    visibility: z.string().optional(),
    releases: z.record(z.string(), FakeGhReleaseSchema).optional(),
    created: FakeGhReleaseSchema.nullable().optional(),
    outputs: z.record(FakeGhCommandSchema, FakeGhOutputSchema).optional(),
  })
  .strict()
  .readonly();

const FakeGhCallSchema = z
  .object({
    command: FakeGhCommandSchema,
    count: z.number(),
    releases: z.map(z.string(), FakeGhReleaseSchema),
  })
  .strict()
  .readonly();

export type FakeGhCall = z.infer<typeof FakeGhCallSchema>;

export type FakeGitHubOptions = z.infer<typeof FakeGitHubStateSchema> & {
  readonly store?: (asset: FakeGhAsset) => readonly FakeGhAsset[];
  readonly beforeAnswer?: (call: FakeGhCall) => void;
};

export type FakeGitHub = {
  readonly exec: ExecRunner;
  readonly calls: readonly ExecParams[];
  readonly listCommands: () => readonly (FakeGhCommand | null)[];
  readonly uploads: ReadonlyMap<FakeGhAsset['name'], Uint8Array>;
  readonly setVisibilities: (
    ...next: readonly NonNullable<FakeGitHubOptions['visibility']>[]
  ) => void;
};
