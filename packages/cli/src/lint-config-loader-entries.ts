import { basename } from 'node:path';
import type { ProjectPath } from './lint-config.type.ts';

export const PLAYWRIGHT_CONFIG_PATH = 'e2e/playwright.config.ts';
const PLAYWRIGHT_CONFIG_NAME = /^playwright\.config\.[cm]?[jt]s$/iu;

export const findExtraPlaywrightConfigs = (files: readonly ProjectPath[]): readonly string[] =>
  [...new Set(files)]
    .filter(
      (path) => path !== PLAYWRIGHT_CONFIG_PATH && PLAYWRIGHT_CONFIG_NAME.test(basename(path)),
    )
    .toSorted()
    .map(
      (path) =>
        `${path}: Playwright の設定は ${PLAYWRIGHT_CONFIG_PATH} の 1 つだけにしてください。このファイルを削除してください`,
    );
