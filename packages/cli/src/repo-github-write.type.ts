import { z } from 'zod';
import { type GhContext, RepositoryNameSchema, RulesetIdSchema } from './repo-github.type.ts';
import { RepositorySettingFieldSchema } from './repo-plan.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const GitHubWriteRequestSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('update_settings'),
        repository: RepositoryNameSchema,
        fields: z.array(RepositorySettingFieldSchema).min(1).readonly(),
      })
      .strict(),
    z.object({ kind: z.literal('create_ruleset'), repository: RepositoryNameSchema }).strict(),
    z
      .object({
        kind: z.literal('replace_ruleset'),
        repository: RepositoryNameSchema,
        id: RulesetIdSchema,
      })
      .strict(),
  ])
  .readonly()
  .brand<'GitHubWriteRequest'>();

export type GitHubWriteRequest = z.infer<typeof GitHubWriteRequestSchema>;

export const GitHubWriteResponseSchema = z.object({ id: z.number().int().positive() }).readonly();

export const GitHubWriteErrorCodeSchema = z.enum([
  'gh_unavailable',
  'gh_unauthenticated',
  'permission_denied',
  'write_rejected',
  'unverified',
]);

export type GitHubWriteErrorCode = z.infer<typeof GitHubWriteErrorCodeSchema>;

export const GitHubWriteMessageSchema = z.string().min(1).brand<'GitHubWriteMessage'>();

export type GitHubWriteMessage = z.infer<typeof GitHubWriteMessageSchema>;

export type GitHubWriteError = {
  readonly kind: 'GitHubWrite';
  readonly code: GitHubWriteErrorCode;
  readonly message: GitHubWriteMessage;
};

export type GitHubWriteContext = GhContext & { readonly tempDir: DirectoryPath };

export const GitHubWritePathSchema = z
  .string()
  .regex(/^repos\/[^/]+\/[^/]+(?:\/rulesets(?:\/\d+)?)?$/)
  .brand<'GitHubWritePath'>();

export type GitHubWritePath = z.infer<typeof GitHubWritePathSchema>;

export type GitHubWriteCall = {
  readonly method: 'PATCH' | 'POST' | 'PUT';
  readonly path: GitHubWritePath;
  readonly body: object;
};
