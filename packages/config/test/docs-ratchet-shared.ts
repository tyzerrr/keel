import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rules as registeredKeelRules } from '@keel/eslint-plugin';
import { z } from 'zod';
import type {
  DocumentKeelReference,
  DocumentText,
  TargetDocCollection,
  WorkspacePackageInfo,
  WorkspacePackagesCollection,
} from './docs-ratchet-shared.type.ts';

export const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export const TARGET_DOC_GLOB_PATTERNS: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'README.ja.md',
  'docs/blueprint.md',
  '.claude/skills/**/*.md',
];

export const ANTIPATTERNS_DOC_PATH = '.claude/skills/keel-review/antipatterns.md';

const KEEL_TOKEN_PATTERN = /@keel\/(?:<[^>\s`]+>|[a-zA-Z0-9_/*-]+(?:\.[a-zA-Z0-9_/*-]+)*)/g;

const PackageJsonSchema = z.object({
  name: z.string().min(1),
  exports: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
});

export const sortStrings = (values: readonly string[]): readonly string[] =>
  values.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));

export const loadRegisteredKeelRuleNames = (): readonly string[] =>
  sortStrings(Object.keys(registeredKeelRules));

export const collectTargetDocPaths = ({
  rootDir = REPOSITORY_ROOT,
  patterns = TARGET_DOC_GLOB_PATTERNS,
}: {
  readonly rootDir?: string;
  readonly patterns?: readonly string[];
} = {}): TargetDocCollection => {
  const results = patterns.map((pattern) => {
    const matched = sortStrings(
      globSync(pattern, { cwd: rootDir }).map((entry) => entry.replaceAll('\\', '/')),
    );
    return { pattern, matched };
  });

  const emptyPatterns = results
    .filter(({ matched }) => matched.length === 0)
    .map(({ pattern }) => pattern);
  const paths = sortStrings([...new Set(results.flatMap(({ matched }) => matched))]);

  return { paths, emptyPatterns };
};

export const readDocumentTexts = ({
  rootDir = REPOSITORY_ROOT,
  paths,
}: {
  readonly rootDir?: string;
  readonly paths: readonly string[];
}): readonly DocumentText[] =>
  paths.map((file) => ({
    file,
    content: readFileSync(resolve(rootDir, file), 'utf8'),
  }));

export const loadWorkspacePackages = ({
  rootDir = REPOSITORY_ROOT,
}: {
  readonly rootDir?: string;
} = {}): WorkspacePackagesCollection => {
  const manifestPaths = sortStrings(
    globSync('packages/*/package.json', { cwd: rootDir }).map((entry) =>
      entry.replaceAll('\\', '/'),
    ),
  );

  if (manifestPaths.length === 0) {
    return {
      packages: [],
      errors: ['packages/*/package.json が 1 件も見つかりませんでした'],
    };
  }

  const parsedEntries = manifestPaths.map((manifestPath) => {
    const rawText = readFileSync(resolve(rootDir, manifestPath), 'utf8');
    const parsed = PackageJsonSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      return {
        ok: false as const,
        error: `${manifestPath} の形式が不正です: ${parsed.error.message}`,
      };
    }
    const exportsField = parsed.data.exports;
    const exportsKeys =
      exportsField === undefined
        ? []
        : typeof exportsField === 'string'
          ? ['.']
          : sortStrings(Object.keys(exportsField));
    const info: WorkspacePackageInfo = {
      name: parsed.data.name,
      exportsKeys,
    };
    return { ok: true as const, info };
  });

  const errors = parsedEntries.flatMap((entry) => (entry.ok ? [] : [entry.error]));
  const packages = parsedEntries.flatMap((entry) => (entry.ok ? [entry.info] : []));
  return { packages, errors };
};

export const extractKeelReferencesFromDocument = ({
  file,
  content,
}: DocumentText): readonly DocumentKeelReference[] =>
  content
    .replaceAll('\r\n', '\n')
    .split('\n')
    .flatMap((lineText, index) =>
      [...lineText.matchAll(KEEL_TOKEN_PATTERN)].map((match) => {
        const token = match[0];
        return {
          file,
          line: index + 1,
          token,
          name: token.slice('@keel/'.length),
        };
      }),
    );
