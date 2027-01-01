import { z } from 'zod';
import type { AppName } from './featuremap.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const ShapeProblemSchema = z.string().brand<'ShapeProblem'>();

export type ShapeProblem = z.infer<typeof ShapeProblemSchema>;

export const EntryNameSchema = z.string().brand<'EntryName'>();

export type EntryName = z.infer<typeof EntryNameSchema>;

export type ProjectRepository = { readonly kind: 'root' } | { readonly kind: 'absent' };

export type ProjectShape =
  | { readonly kind: 'keel'; readonly root: DirectoryPath }
  | {
      readonly kind: 'project';
      readonly root: DirectoryPath;
      readonly apps: ReadonlySet<AppName>;
      readonly repository: ProjectRepository;
    };

export type ProjectShapeError = {
  readonly kind: 'ProjectShape';
  readonly code: 'unknown' | 'contradictory' | 'invalid_config' | 'nested' | 'layout';
  readonly problems: readonly [ShapeProblem, ...ShapeProblem[]];
};

export type RootEntry = {
  readonly name: EntryName;
  readonly kind: 'directory' | 'linked-directory' | 'file';
};
