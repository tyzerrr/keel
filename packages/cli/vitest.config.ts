import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

const homeDir = mkdtempSync(join(tmpdir(), 'keel-cli-test-home-'));

process.once('exit', () => {
  rmSync(homeDir, { recursive: true, force: true });
});

export default defineConfig({
  test: { env: { HOME: homeDir } },
});
