import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { describe, expect, it, onTestFinished } from 'vitest';

const repositoryConfigPath = fileURLToPath(
  new URL('../../../.dependency-cruiser.cjs', import.meta.url),
);

const CLI_SOURCES = {
  'packages/cli/src/repo-github-write.ts': 'export const writeGitHub = () => {};\n',
  'packages/cli/src/repo-github-write.type.ts':
    "export type GitHubWriteError = { readonly kind: 'GitHubWrite' };\n",
};

const WRITE_IMPORT =
  "import { writeGitHub } from './repo-github-write.ts';\nexport const run = writeGitHub;\n";

const listViolations = async (
  files: Readonly<Record<string, string>>,
): Promise<readonly string[]> => {
  const root = mkdtempSync(join(tmpdir(), 'keel-github-write-boundary-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [path, content] of Object.entries({ ...CLI_SOURCES, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, 'utf8');
  }
  const config = await extractDepcruiseConfig(repositoryConfigPath);
  const { output } = await cruise(['packages'], {
    ...config.options,
    baseDir: root,
    ruleSet: { forbidden: config.forbidden },
    validate: true,
  });
  return typeof output === 'string'
    ? [output]
    : output.summary.violations.map(({ rule, from }) => `${rule.name}: ${from}`);
};

describe('keel 自身の設定での、GitHub へ書く関数の閉じ込め', () => {
  it.each([
    { file: 'repo-check.ts', content: WRITE_IMPORT },
    { file: 'cli.ts', content: WRITE_IMPORT },
    { file: 'repo-setup-extra.ts', content: WRITE_IMPORT },
    { file: 'index.ts', content: "export { writeGitHub } from './repo-github-write.ts';\n" },
  ])('packages/cli/src/$file からの import を禁止する', async ({ file, content }) => {
    expect(await listViolations({ [`packages/cli/src/${file}`]: content })).toEqual([
      `cli-github-write-only-from-repo-setup: packages/cli/src/${file}`,
    ]);
  });

  it.each(['repo-setup.ts', 'repo-github-write.test.ts'])(
    'packages/cli/src/%s からの import は許可する',
    async (file) => {
      expect(await listViolations({ [`packages/cli/src/${file}`]: WRITE_IMPORT })).toEqual([]);
    },
  );

  it('型だけのファイルの import は、どこからでも許可する', async () => {
    expect(
      await listViolations({
        'packages/cli/src/repo-check.ts':
          "import type { GitHubWriteError } from './repo-github-write.type.ts';\nexport type CheckError = GitHubWriteError;\n",
      }),
    ).toEqual([]);
  });
});
