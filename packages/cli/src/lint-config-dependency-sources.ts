import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { ok, Result } from 'neverthrow';
import type {
  NumberedLine,
  WrittenEntry,
  WrittenKey,
} from './lint-config-dependency-sources.type.ts';
import { KEEL_SCOPE, readManifest } from './lint-config-files.ts';
import { JsonObjectSchema, type ProjectPath } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const WORKSPACE_FILE = 'pnpm-workspace.yaml';
const FORBIDDEN_FILES = [
  {
    pattern: /^(?:.+\/)?package\.(?:json5|ya?ml)$/isu,
    guidance:
      'パッケージの設定は package.json だけに書いてください。必要な内容を package.json へ移して、このファイルを削除してください',
  },
  {
    pattern: /^(?:.+\/)?\.?pnpmfile(?:\.[^/]+)?$/isu,
    guidance: 'pnpm のフックは使えません。このファイルを削除してください',
  },
  {
    pattern: /^(?:.+\/)?pnpm-workspace\.ya?ml$/isu,
    guidance: `pnpm のワークスペースの設定は、ルートの ${WORKSPACE_FILE} の 1 つだけにしてください。このファイルを削除してください`,
  },
];
const MANIFEST = 'package.json';
const PACKAGE_MANIFEST = /^packages\/[^/]+\/package\.json$/su;
const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];
const OVERRIDE_KEYS = ['overrides', 'resolutions'];
const FORBIDDEN_KEYS = [
  'bundleDependencies',
  'bundledDependencies',
  'patchedDependencies',
  'packageExtensions',
];
const FORBIDDEN_PNPM_KEYS = ['patchedDependencies', 'packageExtensions'];
const PNPM_KEY = 'pnpm';
const CHECKED_KEYS = [...DEPENDENCY_SECTIONS, ...OVERRIDE_KEYS, ...FORBIDDEN_KEYS, PNPM_KEY];
const JSON_STRING = /("(?:[^"\\]|\\.)*")(\s*:)?/gu;

const KEEL_PACKAGE = /^@keel\/(cli|config|e2e|eslint-plugin|runtime|ui)$/u;
const KEEL_LINK = /^link:(\.{1,2}\/[^\\%\s\p{Cc}]+)$/u;
const WORKSPACE_RANGE =
  /^workspace:(?:\*|[\^~]|[\^~]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;
const NUMBER = '(?:0|[1-9]\\d*)';
const IDENTIFIERS = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*';
const FULL_VERSION = `${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${IDENTIFIERS})?(?:\\+${IDENTIFIERS})?`;
const PARTIAL_VERSION = `${NUMBER}(?:\\.(?:[xX](?:\\.[xX])?|${NUMBER}(?:\\.[xX])?))?`;
const COMPARATOR = `(?:[\\^~]|[<>]=?)?(?:${FULL_VERSION}|${PARTIAL_VERSION})`;
const REGISTRY_RANGE = new RegExp(
  `^${COMPARATOR}(?: ${COMPARATOR})*(?: ?\\|\\| ?${COMPARATOR}(?: ${COMPARATOR})*)*$`,
  'u',
);
const ARCHIVE_NAME = /\.(?:tgz|tar(?:\.gz)?)$/iu;
const VERSION_GUIDANCE =
  'npm レジストリのバージョンの範囲（"^1.2.3"、"1.2.x"、">=1.2.3 <2.0.0" など）で書いてください';
const SOURCE_GUIDANCE = `${VERSION_GUIDANCE}。${KEEL_SCOPE} のパッケージは keel のチェックアウトの packages への link:（ルートの package.json なら "link:../keel/packages/cli"）、packages の下の共有パッケージは "workspace:*" も使えます`;
const FORBIDDEN_TEXT = /[^\P{Cc}\n]|[\u2028\u2029\uFEFF]/u;
const COMMENT = /(?:^| )#.*$/u;
const SCALAR = '(\'[^\'"\\\\]+\'|"[^\'"\\\\]+"|[A-Za-z0-9^~][\\w.*/@>^~+\\-]*)';
const SECTION_LINE = /^([A-Za-z]+):$/u;
const ITEM_LINE = new RegExp(`^ {2}- ${SCALAR}$`, 'u');
const ENTRY_LINE = new RegExp(`^ {2}${SCALAR}: ${SCALAR}$`, 'u');
const WORKSPACE_PACKAGES = ['packages/*', 'apps/*', 'e2e'];
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/u;
const BOOLEAN = /^(?:true|false)$/u;
const YAML_NUMBER = /^\d+(?:\.\d+)?$/u;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readStats = Result.fromThrowable(
  (path: string) => lstatSync(path, { throwIfNoEntry: false }),
  describeCause,
);

const readText = Result.fromThrowable((path: string) => readFileSync(path, 'utf8'), describeCause);

const isPlainObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const listEntries = (value: unknown): readonly (readonly [string, unknown])[] =>
  typeof value === 'object' && value !== null ? Object.entries(value) : [];

const parseWithNumberedKeys = (text: string): unknown =>
  JSON.parse(
    text.replace(
      JSON_STRING,
      (matched: string, spelling: string, colon: string | undefined, offset: number) =>
        colon === undefined
          ? matched
          : `${JSON.stringify(`${String(offset)}:${spelling}`)}${colon}`,
    ),
  );

const listWrittenKeys = (value: unknown): readonly WrittenKey[] =>
  Array.isArray(value)
    ? []
    : listEntries(value).map(([numbered, member]) => {
        const spelling = numbered.slice(numbered.indexOf(':') + 1);
        return [String(JSON.parse(spelling)), spelling, member];
      });

const findKeyProblems = (keys: readonly WrittenKey[], place: string): readonly string[] => {
  const lastIndexes = new Map(keys.map(([name], index) => [name, index]));
  return keys.flatMap(([name, spelling], index) => [
    ...(spelling.includes('\\')
      ? [
          `${place}${JSON.stringify(name)} のキーをエスケープして書いています。エスケープせずにそのまま書いてください`,
        ]
      : []),
    ...(lastIndexes.get(name) === index
      ? []
      : [`${place}${JSON.stringify(name)} を 2 回以上書いています。1 回だけにしてください`]),
  ]);
};

const findNestedKeyProblems = (value: unknown, place: string): readonly string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((member) => findNestedKeyProblems(member, place));
  }
  const keys = listWrittenKeys(value);
  return [
    ...findKeyProblems(keys, place),
    ...keys.flatMap(([, , member]) => findNestedKeyProblems(member, place)),
  ];
};

const findManifestKeyProblems = (path: ProjectPath, text: string): readonly string[] => {
  const keys = listWrittenKeys(parseWithNumberedKeys(text)).filter(([name]) =>
    CHECKED_KEYS.includes(name),
  );
  return [
    ...new Set([
      ...findKeyProblems(keys, `${path}: `),
      ...keys.flatMap(([name, , value]) =>
        findNestedKeyProblems(value, `${path}: ${name} の中の `),
      ),
    ]),
  ];
};

const isRegistryRange = (value: unknown): boolean =>
  typeof value === 'string' && REGISTRY_RANGE.test(value) && !ARCHIVE_NAME.test(value);

const isKeelLink = (path: ProjectPath, name: string, value: string): boolean => {
  const target = KEEL_PACKAGE.exec(name)?.[1];
  const link = KEEL_LINK.exec(value)?.[1];
  return (
    target !== undefined &&
    link !== undefined &&
    posix.normalize(posix.join(posix.dirname(path), link)) === `../keel/packages/${target}`
  );
};

const newNotObjectProblem = (place: string): string =>
  `${place} は、JSON のオブジェクトで書いてください`;

const findDependencyProblems = (params: {
  readonly path: ProjectPath;
  readonly section: string;
  readonly value: unknown;
  readonly sharedNames: ReadonlySet<string>;
}): readonly string[] => {
  const { path, section, value, sharedNames } = params;
  if (!isPlainObject(value)) {
    return [newNotObjectProblem(`${path}: ${section}`)];
  }
  return listEntries(value)
    .filter(
      ([name, source]) =>
        typeof source !== 'string' ||
        !(
          isRegistryRange(source) ||
          isKeelLink(path, name, source) ||
          (sharedNames.has(name) && WORKSPACE_RANGE.test(source))
        ),
    )
    .map(
      ([name, source]) =>
        `${path}: ${section} の ${JSON.stringify(name)} に ${JSON.stringify(source)} は書けません。${SOURCE_GUIDANCE}`,
    );
};

const findOverrideProblems = (place: string, value: unknown): readonly string[] => {
  if (!isPlainObject(value)) {
    return [newNotObjectProblem(place)];
  }
  return listEntries(value).flatMap(([selector, target]) => [
    ...(selector.toLowerCase().includes(KEEL_SCOPE)
      ? [
          `${place} の ${JSON.stringify(selector)} は使えません。${KEEL_SCOPE} のパッケージは差し替えられないので、この行を削除してください`,
        ]
      : []),
    ...(isPlainObject(target) ? findOverrideProblems(place, target) : []),
    ...(isPlainObject(target) || isRegistryRange(target)
      ? []
      : [
          `${place} の ${JSON.stringify(selector)} に ${JSON.stringify(target)} は書けません。${VERSION_GUIDANCE}`,
        ]),
  ]);
};

const findValueProblems = (params: {
  readonly path: ProjectPath;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly sharedNames: ReadonlySet<string>;
}): readonly string[] => {
  const { path, manifest } = params;
  const settings = Object.fromEntries(listEntries(manifest[PNPM_KEY]));
  return [
    ...DEPENDENCY_SECTIONS.filter((section) => Object.hasOwn(manifest, section)).flatMap(
      (section) => findDependencyProblems({ ...params, section, value: manifest[section] }),
    ),
    ...OVERRIDE_KEYS.filter((key) => Object.hasOwn(manifest, key)).flatMap((key) =>
      findOverrideProblems(`${path}: ${key}`, manifest[key]),
    ),
    ...(Object.hasOwn(settings, 'overrides')
      ? findOverrideProblems(`${path}: ${PNPM_KEY}.overrides`, settings['overrides'])
      : []),
    ...[
      ...FORBIDDEN_KEYS.filter((key) => Object.hasOwn(manifest, key)),
      ...FORBIDDEN_PNPM_KEYS.filter((key) => Object.hasOwn(settings, key)).map(
        (key) => `${PNPM_KEY}.${key}`,
      ),
    ].map((key) => `${path}: ${key} は使えません。この項目を削除してください`),
  ];
};

const readObject = (path: string): Result<Readonly<Record<string, unknown>>, string> =>
  readManifest(path).andThen((raw) =>
    validateZodSchema(JsonObjectSchema, raw).mapErr(({ message }) => message),
  );

const listSharedNames = (cwd: DirectoryPath, files: readonly ProjectPath[]): ReadonlySet<string> =>
  new Set(
    files
      .filter((path) => PACKAGE_MANIFEST.test(path))
      .flatMap((path) =>
        readObject(join(cwd, path)).match(
          ({ name }) =>
            typeof name === 'string' && !name.toLowerCase().startsWith(KEEL_SCOPE) ? [name] : [],
          () => [],
        ),
      ),
  );

const findManifestProblems = (params: {
  readonly cwd: DirectoryPath;
  readonly path: ProjectPath;
  readonly sharedNames: ReadonlySet<string>;
}): readonly string[] => {
  const path = join(params.cwd, params.path);
  return Result.combine([readObject(path), readText(path)]).match(
    ([manifest, text]) => {
      const keyProblems = findManifestKeyProblems(params.path, text);
      return keyProblems.length > 0 ? keyProblems : findValueProblems({ ...params, manifest });
    },
    () => [],
  );
};

export const findDependencySourceProblems = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
}): readonly string[] => {
  const sharedNames = listSharedNames(params.cwd, params.files);
  return params.files
    .filter((path) => posix.basename(path) === MANIFEST)
    .flatMap((path) => findManifestProblems({ ...params, path, sharedNames }));
};

export const findForbiddenSourceFiles = (files: readonly ProjectPath[]): readonly string[] => {
  const paths = [...new Set<string>(files)].filter((path) => path !== WORKSPACE_FILE).toSorted();
  return FORBIDDEN_FILES.flatMap(({ pattern, guidance }) =>
    paths.filter((path) => pattern.test(path)).map((path) => `${path}: ${guidance}`),
  );
};

const listWorkspaceLines = (content: string): readonly NumberedLine[] =>
  content
    .split('\n')
    .map((text, index) => [index + 1, text.replace(COMMENT, '').replace(/ +$/u, '')] as const)
    .filter(([, text]) => text !== '');

const unquote = (written: string): string =>
  /^['"]/u.test(written) ? written.slice(1, -1) : written;

const newWorkspaceProblem = (message: string): string => `${WORKSPACE_FILE}: ${message}`;

const newUnreadableProblem = ([line]: NumberedLine): string =>
  newWorkspaceProblem(
    `${String(line)} 行目は、ここでは使えない書き方です。packages と onlyBuiltDependencies の下は「  - 値」、allowBuilds と overrides の下は「  名前: 値」の形で、1 行に 1 つずつ書いてください`,
  );

const findRepeatProblems = (names: readonly string[], place: string): readonly string[] =>
  [...new Set(names.filter((name, index) => names.indexOf(name) !== index))].map((name) =>
    newWorkspaceProblem(
      `${place}${JSON.stringify(name)} を 2 回以上書いています。1 回だけにしてください`,
    ),
  );

const findItemProblems = (
  body: readonly NumberedLine[],
  findProblems: (text: string) => readonly string[],
): readonly string[] =>
  body.flatMap((line) => {
    const written = ITEM_LINE.exec(line[1])?.[1];
    return written === undefined ? [newUnreadableProblem(line)] : findProblems(unquote(written));
  });

const listWrittenEntries = ([, text]: NumberedLine): readonly WrittenEntry[] => {
  const [, name, written] = ENTRY_LINE.exec(text) ?? [];
  return name === undefined || written === undefined ? [] : [[unquote(name), written]];
};

const findEntryProblems = (params: {
  readonly key: string;
  readonly body: readonly NumberedLine[];
  readonly findProblems: (entry: WrittenEntry) => readonly string[];
}): readonly string[] => [
  ...params.body.flatMap((line) => {
    const entries = listWrittenEntries(line);
    return entries.length === 0
      ? [newUnreadableProblem(line)]
      : entries.flatMap(params.findProblems);
  }),
  ...findRepeatProblems(
    params.body.flatMap(listWrittenEntries).map(([name]) => name),
    `${params.key} の中の `,
  ),
];

const findPackageNameProblems = (key: string, name: string): readonly string[] =>
  PACKAGE_NAME.test(name)
    ? []
    : [
        newWorkspaceProblem(
          `${key} の ${JSON.stringify(name)} は、パッケージの名前ではありません。バージョンなどを付けずに、名前だけを書いてください`,
        ),
      ];

const findYamlOverrideProblems = ([name, written]: WrittenEntry): readonly string[] =>
  YAML_NUMBER.test(written)
    ? [
        newWorkspaceProblem(
          `overrides の ${JSON.stringify(name)} の ${written} は数値として読まれます。'${written}' のように引用符で囲んでください`,
        ),
      ]
    : findOverrideProblems(`${WORKSPACE_FILE}: overrides`, { [name]: unquote(written) });

const SECTION_CHECKS: ReadonlyMap<string, (body: readonly NumberedLine[]) => readonly string[]> =
  new Map([
    [
      'packages',
      (body: readonly NumberedLine[]) =>
        findItemProblems(body, (text) =>
          WORKSPACE_PACKAGES.includes(text)
            ? []
            : [
                newWorkspaceProblem(
                  `packages に ${JSON.stringify(text)} は書けません。書けるのは ${WORKSPACE_PACKAGES.join('・')} だけです`,
                ),
              ],
        ),
    ],
    [
      'allowBuilds',
      (body) =>
        findEntryProblems({
          key: 'allowBuilds',
          body,
          findProblems: ([name, written]) => [
            ...findPackageNameProblems('allowBuilds', name),
            ...(BOOLEAN.test(written)
              ? []
              : [
                  newWorkspaceProblem(
                    `allowBuilds の ${JSON.stringify(name)} には、true か false を引用符なしで書いてください`,
                  ),
                ]),
          ],
        }),
    ],
    [
      'onlyBuiltDependencies',
      (body) =>
        findItemProblems(body, (text) => findPackageNameProblems('onlyBuiltDependencies', text)),
    ],
    [
      'overrides',
      (body) =>
        findEntryProblems({ key: 'overrides', body, findProblems: findYamlOverrideProblems }),
    ],
  ]);

const isSectionLine = ([, text]: NumberedLine): boolean => SECTION_LINE.test(text);

const takeBody = (lines: readonly NumberedLine[]): readonly NumberedLine[] => {
  const end = lines.findIndex(isSectionLine);
  return end === -1 ? lines : lines.slice(0, end);
};

const findSectionProblems = (key: string, body: readonly NumberedLine[]): readonly string[] => {
  const findProblems = SECTION_CHECKS.get(key);
  if (findProblems === undefined) {
    return [
      newWorkspaceProblem(
        `${key} は使えません。書けるのは ${[...SECTION_CHECKS.keys()].join('・')} だけです。この項目を削除してください`,
      ),
    ];
  }
  return body.length === 0
    ? [newWorkspaceProblem(`${key} の中身がありません。中身を書くか、この項目を削除してください`)]
    : findProblems(body);
};

const findWorkspaceContentProblems = (content: string): readonly string[] => {
  const text = content.replaceAll('\r\n', '\n');
  if (FORBIDDEN_TEXT.test(text)) {
    return [
      newWorkspaceProblem(
        '使えない文字（BOM・タブ・NUL などの制御文字）が入っています。BOM なしの UTF-8 で、字下げは半角の空白、改行は LF にしてください',
      ),
    ];
  }
  const lines = listWorkspaceLines(text);
  const sections = lines.flatMap(([, line], index) => {
    const key = SECTION_LINE.exec(line)?.[1];
    return key === undefined ? [] : [{ key, body: takeBody(lines.slice(index + 1)) }];
  });
  return [
    ...takeBody(lines).map(newUnreadableProblem),
    ...sections.flatMap(({ key, body }) => findSectionProblems(key, body)),
    ...findRepeatProblems(
      sections.map(({ key }) => key),
      '',
    ),
  ];
};

export const findWorkspaceFileProblems = (cwd: DirectoryPath): readonly string[] => {
  const path = join(cwd, WORKSPACE_FILE);
  return readStats(path)
    .andThen((stats): Result<readonly string[], string> => {
      if (stats === undefined) {
        return ok([]);
      }
      return stats.isFile()
        ? readText(path).map(findWorkspaceContentProblems)
        : ok([
            newWorkspaceProblem(
              '通常のファイルではありません。削除して、通常のファイルで作ってください',
            ),
          ]);
    })
    .match(
      (problems) => problems,
      (message) => [newWorkspaceProblem(`読み込めません: ${message}`)],
    );
};
