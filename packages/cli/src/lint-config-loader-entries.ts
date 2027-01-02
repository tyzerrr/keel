import { basename } from 'node:path';
import type { ProjectPath } from './lint-config.type.ts';

export const PLAYWRIGHT_CONFIG_PATH = 'e2e/playwright.config.ts';
export const WEB_ENTRY_PATH = 'apps/web/index.html';
const PLAYWRIGHT_CONFIG_NAME = /^playwright\.config\.[cm]?[jt]s$/iu;
const APP_HTML_PATH = /^apps\/.+\.html?$/isu;
const ICON_HREF = 'href="data:image/[^"\\p{Cc}]+"';
const STYLESHEET_PATH = '/src/(?:[\\w\\-]+(?:\\.[\\w\\-]+)*/)*[\\w\\-]+(?:\\.[\\w\\-]+)*\\.css';
const WEB_ENTRY_CONTENT = new RegExp(
  [
    '^<!doctype html>',
    '<html lang="ja">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1\\.0" />',
    `    <link(?: rel="icon" ${ICON_HREF} |\\n      rel="icon"\\n      ${ICON_HREF}\\n    )/>`,
    '    <title>[^<>\\r\\n]+</title>',
    `(?:    <link rel="stylesheet" href="${STYLESHEET_PATH}" />\\n)*  </head>`,
    '  <body>',
    '    <div id="root"></div>',
    '    <script type="module" src="/src/main\\.tsx"></script>',
    '  </body>',
    '</html>\\n*$',
  ].join('\\n'),
  'u',
);

export const WEB_ENTRY_NOT_REGULAR_PROBLEM = `${WEB_ENTRY_PATH}: 通常のファイルではありません。削除して、@keel/config の templates/${WEB_ENTRY_PATH} をもとに通常のファイルで作ってください`;

export const findWebEntryContentProblems = (content: string): readonly string[] =>
  WEB_ENTRY_CONTENT.test(content)
    ? []
    : [
        `${WEB_ENTRY_PATH}: 決まった形と違います。変えてよいのは、アイコンの href（data:image/…）、<title> の文字、<title> の直後に足す /src/ の .css の <link> だけです。keel lint --fix では直らないので、@keel/config の templates/${WEB_ENTRY_PATH} に合わせて書き直してください`,
      ];

const findExtraPlaywrightConfigs = (files: readonly string[]): readonly string[] =>
  files
    .filter(
      (path) => path !== PLAYWRIGHT_CONFIG_PATH && PLAYWRIGHT_CONFIG_NAME.test(basename(path)),
    )
    .map(
      (path) =>
        `${path}: Playwright の設定は ${PLAYWRIGHT_CONFIG_PATH} の 1 つだけにしてください。このファイルを削除してください`,
    );

const findExtraHtmlFiles = (files: readonly string[]): readonly string[] =>
  files
    .filter((path) => path !== WEB_ENTRY_PATH && APP_HTML_PATH.test(path))
    .map(
      (path) =>
        `${path}: apps の下に置ける HTML は ${WEB_ENTRY_PATH} の 1 つだけです。このファイルを削除してください`,
    );

export const findExtraLoaderEntries = (files: readonly ProjectPath[]): readonly string[] => {
  const paths = [...new Set(files)].toSorted();
  return [...findExtraPlaywrightConfigs(paths), ...findExtraHtmlFiles(paths)];
};
