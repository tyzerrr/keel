import { fileURLToPath } from 'node:url';
import { rules as registeredKeelRules } from '@keel/eslint-plugin';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  REPOSITORY_ROOT,
  loadWorkspaceModuleExports,
  loadWorkspacePublicMemberNames,
  readTemplateReplacementCandidates,
  sortStrings,
} from './docs-ratchet-shared.ts';
import type {
  TemplateReplacementSource,
  WorkspaceModuleExportEntry,
} from './docs-ratchet-shared.type.ts';

type GuidanceSourceKind = 'eslint-plugin' | 'eslint-preset' | 'depcruise';

type GuidanceEntry = {
  readonly kind: GuidanceSourceKind;
  readonly source: string;
  readonly text: string;
};

type GuidanceCollectionResult = {
  readonly entries: readonly GuidanceEntry[];
  readonly errors: readonly string[];
};

type ModuleReferenceParseResult =
  | {
      readonly kind: 'symbols';
      readonly moduleSpec: string;
      readonly symbols: readonly string[];
    }
  | {
      readonly kind: 'template-placeholder';
      readonly moduleSpec: string;
      readonly placeholder: string;
    }
  | {
      readonly kind: 'module-only';
      readonly moduleSpec: string;
      readonly subpaths: readonly string[];
    }
  | {
      readonly kind: 'unparsed';
      readonly moduleSpec: string;
    };

type ModuleQualifiedEvaluationResult = {
  readonly violations: readonly string[];
  readonly checkedTemplateSymbols: readonly string[];
};

type ClauseModulesEvaluationResult = {
  readonly violations: readonly string[];
  readonly checkedPairCount: number;
};

const DEPCRUISE_PRESET_PATH = fileURLToPath(
  new URL('../presets/dependency-cruiser.cjs', import.meta.url),
);

const MIN_PLUGIN_MESSAGE_COUNT = 162;
const MIN_PRESET_MESSAGE_COUNT = 91;
const MIN_DEPCRUISE_MESSAGE_COUNT = 48;
const MIN_CLAUSE_MODULE_PAIRS = 128;

const COMPOUND_IDENTIFIER_PATTERN = /\b[A-Za-z][A-Za-z0-9]*[a-z0-9][A-Z][A-Za-z0-9]*\b/g;
const KEEL_MODULE_PATTERN = /@keel\/[a-z0-9-]+(?:\/[a-z0-9-]+)*/g;
const TEMPLATE_PLACEHOLDER_PATTERN = /\{\{[A-Za-z0-9_]+\}\}/g;
const KEEL_WORD_PATTERN = /keel/i;

const TEMPLATE_REPLACEMENT_REGISTRY: ReadonlyMap<string, TemplateReplacementSource> = new Map([
  [
    '@keel/no-raw-form-elements:noRawElement#replacement',
    {
      kind: 'string-literal-type-alias',
      filePath: 'packages/eslint-plugin/src/rules/no-raw-form-elements.type.ts',
      typeName: 'RawFormElementReplacement',
    },
  ],
  [
    '@keel/no-raw-form-elements:noRawDynamicInput#replacement',
    {
      kind: 'delimited-string-const',
      filePath: 'packages/eslint-plugin/src/rules/no-raw-form-elements.ts',
      constName: 'DYNAMIC_INPUT_REPLACEMENT',
      separator: ' / ',
    },
  ],
]);

const RETIRED_KEEL_NAMES: readonly string[] = [
  'KeelApp',
  'KeelDatabaseClient',
  'KeelDatabaseResolver',
  'createQaAuthMiddleware',
  'findMany',
  'mountKeelQaResetRoute',
  'newKeelContext',
  'publicRoute',
  'requireIdempotency',
  'requireRole',
];

const KEEL_PUBLIC_MEMBERS: readonly string[] = [
  'InvalidArgument',
  'affectedQueries',
  'allowedRoles',
  'apiRequest',
  'createdAt',
  'deletedAt',
  'expectResponse',
  'featureId',
  'findAllBounded',
  'findPage',
  'idempotencyKey',
  'idempotencyScope',
  'idempotencyStore',
  'lockById',
  'newIdempotencyKey',
  'newSession',
  'onError',
  'onSuccess',
  'readOnlyTransaction',
  'readWriteTransaction',
  'reportInternalError',
  'resetAndSeed',
  'roleSchema',
  'seedScenario',
  'softDelete',
  'tenantId',
  'testId',
  'updatedAt',
  'userId',
];

const ALLOWED_NON_EXPORT_IDENTIFIER_GROUPS: Readonly<Record<string, readonly string[]>> = {
  'external-drizzle': [
    'generateDrizzleJson',
    'generateMigration',
    'isNull',
    'notIlike',
    'notLike',
    'notNull',
    'pgTable',
    'pgTableCreator',
    'uniqueIndex',
  ],
  'external-hono': ['OpenAPI', 'OpenAPIHono', 'createRoute'],
  'external-neverthrow': [
    'ResultAsync',
    'andThen',
    'combineWithAllErrors',
    'errAsync',
    'fromPromise',
    'isErr',
    'isOk',
    'mapErr',
    'okAsync',
    'orElse',
    'safeTry',
    'unwrapOr',
  ],
  'external-playwright': [
    'allTextContents',
    'baseURL',
    'newContext',
    'testInfo',
    'toHaveCount',
    'unrouteAll',
  ],
  'external-react': [
    'currentTarget',
    'dangerouslySetInnerHTML',
    'setState',
    'useCallback',
    'useEffect',
    'useMemo',
    'useState',
  ],
  'external-tanstack-query': [
    'MutationObserver',
    'QueryClient',
    'mutationOptions',
    'queryFn',
    'queryKey',
    'queryOptions',
    'setQueryData',
    'skipToken',
    'useMutation',
    'useQuery',
  ],
  'external-tanstack-router': ['createFileRoute', 'createRootRoute', 'routeTree', 'staticData'],
  'external-vitest': ['toBe', 'toBeFalsy', 'toBeNull', 'toBeTruthy', 'toEqual', 'useFakeTimers'],
  'external-zod': ['parseAsync', 'safeParse', 'safeParseAsync'],
  'language-runtime': [
    'B2B',
    'CommonJS',
    'E2E',
    'JavaScript',
    'TypeScript',
    'WeakMap',
    'XMLHttpRequest',
    'allSettled',
    'createRequire',
    'defineProperties',
    'defineProperty',
    'devDependencies',
    'globalThis',
    'hasOwn',
    'innerHTML',
    'insertAdjacentHTML',
    'lastIndex',
    'localStorage',
    'matchAll',
    'outerHTML',
    'rewriteRelativeImportExtensions',
    'sendBeacon',
    'setImmediate',
    'setInterval',
    'setPrototypeOf',
    'setTimeout',
    'structuredClone',
    'textContent',
    'toISOString',
    'toSorted',
    'toSpliced',
    'toString',
    'withResolvers',
    'withTimezone',
  ],
  'keel-public-members': KEEL_PUBLIC_MEMBERS,
  examples: [
    'AppContainer',
    'ClientsQuery',
    'RootLayout',
    'clientQueryKeys',
    'homeDir',
    'listClients',
    'newId',
    'newXxx',
    'newXxxError',
    'onErr',
    'onOk',
    'parseXxx',
    'scopedRepo',
    'toXxx',
    'txCtx',
  ],
};

const DepcruiseRuleListSchema = z.array(
  z.object({
    name: z.string(),
    comment: z.string().optional(),
  }),
);

const DepcruiseConfigSchema = z.object({
  forbidden: DepcruiseRuleListSchema.optional(),
  allowed: DepcruiseRuleListSchema.optional(),
  required: DepcruiseRuleListSchema.optional(),
});

const PluginRuleMetaSchema = z.object({
  meta: z
    .object({
      messages: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

const collectPluginGuidance = ({
  rules = registeredKeelRules,
}: {
  readonly rules?: Readonly<Record<string, unknown>>;
} = {}): GuidanceCollectionResult => {
  const results = Object.entries(rules)
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([ruleName, rawRule]) => {
      const parsed = PluginRuleMetaSchema.safeParse(rawRule);
      if (!parsed.success) {
        return {
          ok: false as const,
          error: `ルール \`@keel/${ruleName}\` の meta 定義を読み取れませんでした: ${parsed.error.message}`,
        };
      }
      const messages = parsed.data.meta?.messages;
      if (messages === undefined || Object.keys(messages).length === 0) {
        return {
          ok: false as const,
          error: `ルール \`@keel/${ruleName}\` に meta.messages が 1 件も定義されていません。`,
        };
      }
      const entries = sortStrings(Object.keys(messages)).flatMap((messageId) => {
        const text = messages[messageId];
        return text === undefined
          ? []
          : [
              {
                kind: 'eslint-plugin' as const,
                source: `@keel/${ruleName}:${messageId}`,
                text,
              },
            ];
      });
      return { ok: true as const, entries };
    });

  return {
    entries: results.flatMap((result) => (result.ok ? result.entries : [])),
    errors: results.flatMap((result) => (result.ok ? [] : [result.error])),
  };
};

const collectOptionMessages = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(collectOptionMessages);
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    key === 'message' && typeof child === 'string' ? [child] : collectOptionMessages(child),
  );
};

const collectPresetGuidance = (): readonly GuidanceEntry[] => {
  const rawEntries = newKeelEslintConfig().flatMap((config) => {
    const rulesRecord = config.rules;
    if (rulesRecord === undefined) {
      return [];
    }
    return Object.entries(rulesRecord).flatMap(([ruleId, entry]) =>
      Array.isArray(entry)
        ? collectOptionMessages(entry.slice(1)).map((text) => ({ ruleId, text }))
        : [],
    );
  });

  const firstRuleByMessage = new Map<string, string>();
  for (const { ruleId, text } of rawEntries) {
    if (!firstRuleByMessage.has(text)) {
      firstRuleByMessage.set(text, ruleId);
    }
  }

  return [...firstRuleByMessage.entries()].map(([text, ruleId]) => ({
    kind: 'eslint-preset' as const,
    source: `eslint-preset:${ruleId}`,
    text,
  }));
};

const extractDepcruiseGuidanceFromConfig = (rawConfig: unknown): GuidanceCollectionResult => {
  const parsed = DepcruiseConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    return {
      entries: [],
      errors: [`dependency-cruiser 設定の形式が不正です: ${parsed.error.message}`],
    };
  }
  const sections: readonly (readonly [
    string,
    readonly { readonly name: string; readonly comment?: string }[],
  ])[] = [
    ['forbidden', parsed.data.forbidden ?? []],
    ['allowed', parsed.data.allowed ?? []],
    ['required', parsed.data.required ?? []],
  ];
  return {
    entries: sections.flatMap(([section, rules]) =>
      rules.flatMap((rule) =>
        rule.comment === undefined
          ? []
          : [
              {
                kind: 'depcruise' as const,
                source: `depcruise:${section}:${rule.name}`,
                text: rule.comment,
              },
            ],
      ),
    ),
    errors: [],
  };
};

const collectDepcruiseGuidance = async (): Promise<GuidanceCollectionResult> => {
  const rawConfig: unknown = await extractDepcruiseConfig(DEPCRUISE_PRESET_PATH);
  return extractDepcruiseGuidanceFromConfig(rawConfig);
};

const extractSymbolNames = (rawList: string): readonly string[] =>
  rawList
    .replaceAll(TEMPLATE_PLACEHOLDER_PATTERN, '')
    .split(/\s*(?:\/|・|、|,|\band\b|と)\s*/)
    .map((part) => part.trim())
    .map((part) => part.replace(/^type\s+/, '').replace(/\s+as\s+[A-Za-z_][A-Za-z0-9_]*$/, ''))
    .map((part) => part.replace(/^<([A-Za-z_][A-Za-z0-9_]*)>$/, '$1'))
    .map((part) => part.replace(/\([^)]*\)$/, '').trim())
    .filter((part) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part));

const readClauseBefore = ({
  text,
  start,
}: {
  readonly text: string;
  readonly start: number;
}): string => {
  const prefix = text.slice(0, start);
  const boundaryIndex = Math.max(
    prefix.lastIndexOf('。'),
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('\n'),
  );
  return boundaryIndex === -1 ? prefix : prefix.slice(boundaryIndex + 1);
};

const readClauseAfter = ({
  text,
  end,
}: {
  readonly text: string;
  readonly end: number;
}): string => {
  const suffix = text.slice(end);
  const boundaryMatch = /[。;\n]/.exec(suffix);
  return boundaryMatch === null ? suffix : suffix.slice(0, boundaryMatch.index);
};

const parseModuleReference = ({
  text,
  moduleSpec,
  start,
  end,
}: {
  readonly text: string;
  readonly moduleSpec: string;
  readonly start: number;
  readonly end: number;
}): ModuleReferenceParseResult => {
  const before = readClauseBefore({ text, start });
  const after = readClauseAfter({ text, end });
  const unquotedAfter = after.replace(/^['"]/, '');
  const unquotedBefore = before.replace(/['"]$/, '');

  const tsImportMatch = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s*$/.exec(unquotedBefore);
  if (tsImportMatch?.[1] !== undefined) {
    const symbols = extractSymbolNames(tsImportMatch[1]);
    return symbols.length > 0
      ? { kind: 'symbols', moduleSpec, symbols }
      : { kind: 'unparsed', moduleSpec };
  }

  const englishFromMatch =
    /\b(?:use|import)\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*(?:\/|,|\band\b)\s*[A-Za-z_][A-Za-z0-9_]*)*)\s+from\s*$/.exec(
      unquotedBefore,
    );
  if (englishFromMatch?.[1] !== undefined) {
    const symbols = extractSymbolNames(englishFromMatch[1]);
    return symbols.length > 0
      ? { kind: 'symbols', moduleSpec, symbols }
      : { kind: 'unparsed', moduleSpec };
  }

  if (/^\s*から\s*(?:直接\s*)?import(?!\s*した)/.test(unquotedAfter)) {
    const jpPlaceholderBeforeImportMatch = /<?\{\{([A-Za-z0-9_]+)\}\}>?\s*(?:は|を)\s*$/.exec(
      unquotedBefore,
    );
    if (jpPlaceholderBeforeImportMatch?.[1] !== undefined) {
      return {
        kind: 'template-placeholder',
        moduleSpec,
        placeholder: jpPlaceholderBeforeImportMatch[1],
      };
    }
    const jpBeforeImportMatch =
      /([A-Za-z_][A-Za-z0-9_]*(?:\s*(?:と|\/|・|、)\s*[A-Za-z_][A-Za-z0-9_]*)*)\s+(?:は|を)\s*$/.exec(
        unquotedBefore,
      );
    if (jpBeforeImportMatch?.[1] !== undefined) {
      const symbols = extractSymbolNames(jpBeforeImportMatch[1]);
      return symbols.length > 0
        ? { kind: 'symbols', moduleSpec, symbols }
        : { kind: 'unparsed', moduleSpec };
    }
    return { kind: 'module-only', moduleSpec, subpaths: [] };
  }

  const jpImportedMatch =
    /^\s*から\s*(?:直接\s*)?import\s*した\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*(?:と|\/|・)\s*[A-Za-z_][A-Za-z0-9_]*)*)/.exec(
      unquotedAfter,
    );
  if (jpImportedMatch?.[1] !== undefined) {
    const symbols = extractSymbolNames(jpImportedMatch[1]);
    return symbols.length > 0
      ? { kind: 'symbols', moduleSpec, symbols }
      : { kind: 'unparsed', moduleSpec };
  }

  const jpImportTargetMatch =
    /^\s*から\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*(?:と|\/|・)\s*[A-Za-z_][A-Za-z0-9_]*)*)\s*を\s*import/.exec(
      unquotedAfter,
    );
  if (jpImportTargetMatch?.[1] !== undefined) {
    const symbols = extractSymbolNames(jpImportTargetMatch[1]);
    return symbols.length > 0
      ? { kind: 'symbols', moduleSpec, symbols }
      : { kind: 'unparsed', moduleSpec };
  }

  const jpOfMatch = /^\s*の\s*(.+)$/.exec(unquotedAfter);
  if (jpOfMatch?.[1] !== undefined) {
    const rest = jpOfMatch[1];
    const placeholderMatch = /^<?\{\{([A-Za-z0-9_]+)\}\}>?/.exec(rest);
    if (placeholderMatch?.[1] !== undefined) {
      return {
        kind: 'template-placeholder',
        moduleSpec,
        placeholder: placeholderMatch[1],
      };
    }
    const browserSubpathsMatch =
      /^ブラウザ安全サブパス（([a-z0-9-]+(?:\s*\/\s*[a-z0-9-]+)*)）/.exec(rest);
    if (browserSubpathsMatch?.[1] !== undefined) {
      const subpaths = browserSubpathsMatch[1]
        .split(/\s*\/\s*/)
        .map((sub) => `${moduleSpec}/${sub}`);
      return { kind: 'module-only', moduleSpec, subpaths };
    }
    const rootSubpathsMatch = /^ルート((?:・\/[a-z0-9-]+)+)/.exec(rest);
    if (rootSubpathsMatch?.[1] !== undefined) {
      const subpaths = rootSubpathsMatch[1]
        .split('・')
        .filter((part) => part.startsWith('/'))
        .map((sub) => `${moduleSpec}${sub}`);
      return { kind: 'module-only', moduleSpec, subpaths };
    }
    if (/^(?:操作系コンポーネント|関数)/.test(rest)) {
      return { kind: 'module-only', moduleSpec, subpaths: [] };
    }
    const primarySymbolsMatch =
      /^(<[A-Za-z_][A-Za-z0-9_]*>|[A-Za-z_][A-Za-z0-9_]*(?:\(\))?(?:\s*(?:\/|・)\s*[A-Za-z_][A-Za-z0-9_]*(?:\(\))?)*)/.exec(
        rest,
      );
    if (primarySymbolsMatch?.[1] !== undefined) {
      const primarySymbols = extractSymbolNames(primarySymbolsMatch[1]);
      const tail = rest.slice(primarySymbolsMatch[0].length);
      const siblingMatches = [
        ...tail.matchAll(/(?:（[^）]*?は\s*|、更新は\s*)([A-Za-z_][A-Za-z0-9_]*)/g),
      ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
      const symbols = [...new Set([...primarySymbols, ...siblingMatches])];
      return symbols.length > 0
        ? { kind: 'symbols', moduleSpec, symbols }
        : { kind: 'unparsed', moduleSpec };
    }
    return { kind: 'unparsed', moduleSpec };
  }

  if (
    /^\s*(?:コンポーネント|は|が|に|だけ|からの\s*import|・|、|$)/.test(unquotedAfter) ||
    /^\s+(?:is\b|root\b|or\b|\()/.test(unquotedAfter) ||
    /^\s*,/.test(unquotedAfter)
  ) {
    const englishSubpathsMatch =
      /^\s+root,\s+or\s+its\s+((?:\/[a-z0-9-]+(?:,\s*|\s+and\s+)?)+)\s+subpaths\b/.exec(
        unquotedAfter,
      );
    if (englishSubpathsMatch?.[1] !== undefined) {
      const subpaths = [...englishSubpathsMatch[1].matchAll(/\/([a-z0-9-]+)/g)].map(
        (match) => `${moduleSpec}/${match[1] ?? ''}`,
      );
      return { kind: 'module-only', moduleSpec, subpaths };
    }
    const englishSiblingSubpathsMatch = /^((?:,\s*\/[a-z0-9-]+|\s+or\s+\/[a-z0-9-]+)+)/.exec(
      unquotedAfter,
    );
    if (englishSiblingSubpathsMatch?.[1] !== undefined) {
      const basePackage = moduleSpec.split('/').slice(0, 2).join('/');
      const subpaths = [...englishSiblingSubpathsMatch[1].matchAll(/\/([a-z0-9-]+)/g)].map(
        (match) => `${basePackage}/${match[1] ?? ''}`,
      );
      return { kind: 'module-only', moduleSpec, subpaths };
    }
    return { kind: 'module-only', moduleSpec, subpaths: [] };
  }

  if (
    /\b(?:in|of|import|use|reach|the)\s*$/.test(unquotedBefore) &&
    !/\bfrom\s*$/.test(unquotedBefore)
  ) {
    return { kind: 'module-only', moduleSpec, subpaths: [] };
  }

  return { kind: 'unparsed', moduleSpec };
};

const evaluateModuleQualifiedReferences = ({
  entries,
  modules,
  templateReplacementRegistry = TEMPLATE_REPLACEMENT_REGISTRY,
  rootDir = REPOSITORY_ROOT,
}: {
  readonly entries: readonly GuidanceEntry[];
  readonly modules: readonly WorkspaceModuleExportEntry[];
  readonly templateReplacementRegistry?: ReadonlyMap<string, TemplateReplacementSource>;
  readonly rootDir?: string;
}): ModuleQualifiedEvaluationResult => {
  const exportsByModule = new Map<string, ReadonlySet<string>>(
    modules.map((entry) => [entry.specifier, new Set(entry.exportedNames)]),
  );
  const checkedTemplateSymbols = new Set<string>();

  const violations = entries.flatMap(({ source, text }) =>
    [...text.matchAll(KEEL_MODULE_PATTERN)].flatMap((match) => {
      const moduleSpec = match[0];
      const start = match.index;
      const end = start + moduleSpec.length;
      const moduleExports = exportsByModule.get(moduleSpec);
      if (moduleExports === undefined) {
        return [
          `案内文（${source}）のモジュール名 \`${moduleSpec}\` はワークスペースの package.json exports に存在しません。実在するサブパスへ直してください。`,
        ];
      }
      const parsed = parseModuleReference({ text, moduleSpec, start, end });
      switch (parsed.kind) {
        case 'unparsed':
          return [
            `案内文（${source}）の \`${moduleSpec}\` の周辺から公開 export 名の並びを読み取れませんでした。表現を「${moduleSpec} の A / B」などの明示的な形にそろえるか、テストの構文パターンを見直してください。`,
          ];
        case 'template-placeholder': {
          const registryKey = `${source}#${parsed.placeholder}`;
          const replacementSource = templateReplacementRegistry.get(registryKey);
          if (replacementSource === undefined) {
            return [
              `案内文（${source}）の \`${moduleSpec}\` の名前の位置に未登録のテンプレート差し込み \`{{${parsed.placeholder}}}\` があります。差し込まれうる名前の出どころを登録してください。`,
            ];
          }
          const resolved = readTemplateReplacementCandidates({
            rootDir,
            source: replacementSource,
          });
          if (!resolved.ok) {
            return [
              `案内文（${source}）のテンプレート差し込み \`{{${parsed.placeholder}}}\` の候補名を読み取れませんでした: ${resolved.error}`,
            ];
          }
          for (const candidate of resolved.names) {
            checkedTemplateSymbols.add(candidate);
          }
          return resolved.names.flatMap((candidate) =>
            moduleExports.has(candidate)
              ? []
              : [
                  `案内文（${source}）の \`${moduleSpec}\` に差し込まれうる \`${candidate}\`（\`{{${parsed.placeholder}}}\`）は、\`${moduleSpec}\` の公開 export に存在しません。正しいモジュール名または公開 export 名に直してください。`,
                ],
          );
        }
        case 'module-only':
          return parsed.subpaths.flatMap((subpath) =>
            exportsByModule.has(subpath)
              ? []
              : [
                  `案内文（${source}）が挙げたサブパス \`${subpath}\` はワークスペースの package.json exports に存在しません。実在するサブパスへ直してください。`,
                ],
          );
        case 'symbols':
          return parsed.symbols.flatMap((symbol) =>
            moduleExports.has(symbol)
              ? []
              : [
                  `案内文（${source}）は \`${moduleSpec}\` の \`${symbol}\` を案内していますが、\`${moduleSpec}\` の公開 export に \`${symbol}\` は存在しません。正しいモジュール名または公開 export 名に直してください。`,
                ],
          );
      }
    }),
  );

  return {
    violations,
    checkedTemplateSymbols: sortStrings([...checkedTemplateSymbols]),
  };
};

const extractCompoundIdentifiers = (text: string): readonly string[] => {
  const withoutPlaceholders = text.replaceAll(TEMPLATE_PLACEHOLDER_PATTERN, ' ');
  return [
    ...new Set([...withoutPlaceholders.matchAll(COMPOUND_IDENTIFIER_PATTERN)].map((m) => m[0])),
  ];
};

const evaluateClauseModules = ({
  entries,
  modules,
}: {
  readonly entries: readonly GuidanceEntry[];
  readonly modules: readonly WorkspaceModuleExportEntry[];
}): ClauseModulesEvaluationResult => {
  const exportsByModule = new Map<string, ReadonlySet<string>>(
    modules.map((entry) => [entry.specifier, new Set(entry.exportedNames)]),
  );
  const allExports = new Set(modules.flatMap((entry) => entry.exportedNames));

  const checkedPairs = entries.flatMap(({ source, text }) =>
    text.split(/[。;\n]/).flatMap((clause) => {
      const specs = [
        ...new Set([...clause.matchAll(KEEL_MODULE_PATTERN)].map((match) => match[0])),
      ];
      if (specs.length === 0) {
        return [];
      }
      return extractCompoundIdentifiers(clause)
        .filter((name) => allExports.has(name))
        .map((name) => ({ source, specs, name }));
    }),
  );

  const violations = checkedPairs
    .filter(({ specs, name }) => !specs.some((spec) => exportsByModule.get(spec)?.has(name)))
    .map(
      ({ source, specs, name }) =>
        `案内文（${source}）は \`${name}\` を ${specs.join(' / ')} と並べて案内していますが、そのどれの公開 export にもありません。\`${name}\` を export しているモジュール名に直してください。`,
    );

  return {
    violations,
    checkedPairCount: checkedPairs.length,
  };
};

const evaluatePublicMembers = ({
  allowedMembers,
  workspacePublicMembers,
}: {
  readonly allowedMembers: readonly string[];
  readonly workspacePublicMembers: ReadonlySet<string>;
}): readonly string[] =>
  allowedMembers.flatMap((name) =>
    workspacePublicMembers.has(name)
      ? []
      : [
          `明示の一覧（keel-public-members）の \`${name}\` は、keel の公開型のメンバーにありません。改名・削除したなら、案内文を今の名前に直し、一覧から消してください。`,
        ],
  );

const evaluateCompoundIdentifiers = ({
  entries,
  allKeelExports,
  allowedGroups,
  retiredNames,
}: {
  readonly entries: readonly GuidanceEntry[];
  readonly allKeelExports: ReadonlySet<string>;
  readonly allowedGroups: Readonly<Record<string, readonly string[]>>;
  readonly retiredNames: readonly string[];
}): readonly string[] => {
  const retiredSet = new Set(retiredNames);
  const groupViolations = Object.entries(allowedGroups).flatMap(([group, names]) => {
    const sorted = sortStrings(names);
    const unique = new Set(names);
    return [
      ...(unique.size === names.length
        ? []
        : [`明示の一覧（${group}）に重複した名前があります。重複を取り除いてください。`]),
      ...(JSON.stringify(names) === JSON.stringify(sorted)
        ? []
        : [`明示の一覧（${group}）が昇順になっていません。昇順に並べ替えてください。`]),
    ];
  });

  const allAllowedList = Object.values(allowedGroups).flat();
  const allowedSet = new Set(allAllowedList);
  const crossGroupDuplicateViolations =
    allowedSet.size === allAllowedList.length
      ? []
      : ['明示の一覧で複数のグループに同じ名前が重複しています。1 箇所だけに置いてください。'];

  const retiredInExportsViolations = retiredNames.flatMap((name) =>
    allKeelExports.has(name)
      ? [
          `廃止済み一覧の \`${name}\` が keel の公開 export に実在しています。廃止済み一覧を見直してください。`,
        ]
      : [],
  );

  const seenIdentifiers = new Set<string>();
  const entryViolations = entries.flatMap(({ source, text }) => {
    const identifiers = extractCompoundIdentifiers(text);
    for (const identifier of identifiers) {
      seenIdentifiers.add(identifier);
    }
    return identifiers.flatMap((identifier) => {
      if (retiredSet.has(identifier)) {
        return [
          `案内文（${source}）に廃止済みの keel API 名 \`${identifier}\` が残っています。現行の公開 API 名に書き直してください。`,
        ];
      }
      if (allKeelExports.has(identifier) || allowedSet.has(identifier)) {
        return [];
      }
      return [
        `案内文（${source}）に出る \`${identifier}\` は、keel の公開 export にも、明示の一覧にもありません。keel の API を消した・改名したなら案内文を直してください。外部ライブラリや例示の名前なら明示の一覧に足してください。`,
      ];
    });
  });

  const allowlistRuleViolations = sortStrings([...allowedSet]).flatMap((name) => [
    ...(KEEL_WORD_PATTERN.test(name)
      ? [
          `明示の一覧に keel を含む名前 \`${name}\` は入れられません。公開 export に実在する名前だけを使ってください。`,
        ]
      : []),
    ...(retiredSet.has(name)
      ? [
          `明示の一覧に廃止済みの keel API 名 \`${name}\` は入れられません。案内文から削除してください。`,
        ]
      : []),
    ...(allKeelExports.has(name)
      ? [
          `明示の一覧の \`${name}\` は keel の公開 export と重複しています。明示の一覧から削除してください。`,
        ]
      : []),
    ...(seenIdentifiers.has(name)
      ? []
      : [
          `明示の一覧の \`${name}\` は案内文に 1 回も登場していません。古い項目を残さず削除してください。`,
        ]),
  ]);

  return [
    ...groupViolations,
    ...crossGroupDuplicateViolations,
    ...retiredInExportsViolations,
    ...entryViolations,
    ...allowlistRuleViolations,
  ];
};

describe('案内文に出る keel の API 名と公開 export の整合性', () => {
  it('3 種類の案内文とワークスペース公開 export を漏れなく収集できる', async () => {
    const workspaceExports = loadWorkspaceModuleExports();
    expect(workspaceExports.errors).toEqual([]);
    expect(workspaceExports.modules.length).toBeGreaterThan(0);

    const pluginGuidance = collectPluginGuidance();
    expect(pluginGuidance.errors).toEqual([]);
    const presetGuidance = collectPresetGuidance();
    const depcruiseGuidance = await collectDepcruiseGuidance();
    expect(depcruiseGuidance.errors).toEqual([]);

    expect(pluginGuidance.entries.length).toBeGreaterThanOrEqual(MIN_PLUGIN_MESSAGE_COUNT);
    expect(presetGuidance.length).toBeGreaterThanOrEqual(MIN_PRESET_MESSAGE_COUNT);
    expect(depcruiseGuidance.entries.length).toBeGreaterThanOrEqual(MIN_DEPCRUISE_MESSAGE_COUNT);
  });

  it('確かめること A: @keel/ モジュールを名指しした案内文の名前（差し込み候補を含む）がすべてそのモジュールの公開 export に実在する', async () => {
    const workspaceExports = loadWorkspaceModuleExports();
    expect(workspaceExports.errors).toEqual([]);

    const pluginGuidance = collectPluginGuidance();
    expect(pluginGuidance.errors).toEqual([]);
    const depcruiseGuidance = await collectDepcruiseGuidance();
    expect(depcruiseGuidance.errors).toEqual([]);

    const entries: readonly GuidanceEntry[] = [
      ...pluginGuidance.entries,
      ...collectPresetGuidance(),
      ...depcruiseGuidance.entries,
    ];

    const result = evaluateModuleQualifiedReferences({
      entries,
      modules: workspaceExports.modules,
    });
    expect(result.violations).toEqual([]);
    expect(result.checkedTemplateSymbols).toEqual([
      'Button',
      'Checkbox',
      'FileInput',
      'RadioGroup',
      'Select',
      'TextArea',
      'TextField',
    ]);
  });

  it('確かめること A2: @keel/ モジュールを名指しした節に出る keel 公開 export 名がすべてその節のモジュールの公開 export に実在する', async () => {
    const workspaceExports = loadWorkspaceModuleExports();
    expect(workspaceExports.errors).toEqual([]);

    const pluginGuidance = collectPluginGuidance();
    expect(pluginGuidance.errors).toEqual([]);
    const depcruiseGuidance = await collectDepcruiseGuidance();
    expect(depcruiseGuidance.errors).toEqual([]);

    const entries: readonly GuidanceEntry[] = [
      ...pluginGuidance.entries,
      ...collectPresetGuidance(),
      ...depcruiseGuidance.entries,
    ];

    const result = evaluateClauseModules({
      entries,
      modules: workspaceExports.modules,
    });
    expect(result.violations).toEqual([]);
    expect(result.checkedPairCount).toBeGreaterThanOrEqual(MIN_CLAUSE_MODULE_PAIRS);
  });

  it('確かめること B: 案内文に出る 2 語以上の識別子がすべて keel 公開 export か閉じた明示の一覧にあり、廃止済み名が残らない', async () => {
    const workspaceExports = loadWorkspaceModuleExports();
    expect(workspaceExports.errors).toEqual([]);

    const allKeelExports = new Set(
      workspaceExports.modules.flatMap((entry) => entry.exportedNames),
    );
    expect(allKeelExports.size).toBeGreaterThan(0);

    const pluginGuidance = collectPluginGuidance();
    expect(pluginGuidance.errors).toEqual([]);
    const depcruiseGuidance = await collectDepcruiseGuidance();
    expect(depcruiseGuidance.errors).toEqual([]);

    const entries: readonly GuidanceEntry[] = [
      ...pluginGuidance.entries,
      ...collectPresetGuidance(),
      ...depcruiseGuidance.entries,
    ];

    const violations = evaluateCompoundIdentifiers({
      entries,
      allKeelExports,
      allowedGroups: ALLOWED_NON_EXPORT_IDENTIFIER_GROUPS,
      retiredNames: RETIRED_KEEL_NAMES,
    });
    expect(violations).toEqual([]);
  });

  it('確かめること C: 明示の一覧（keel-public-members）の全メンバーが keel の本番ソースの公開型宣言に実在する', () => {
    const workspaceMembers = loadWorkspacePublicMemberNames();
    expect(workspaceMembers.errors).toEqual([]);
    expect(workspaceMembers.members.length).toBeGreaterThan(0);

    const violations = evaluatePublicMembers({
      allowedMembers: KEEL_PUBLIC_MEMBERS,
      workspacePublicMembers: new Set(workspaceMembers.members),
    });
    expect(violations).toEqual([]);
  });
});

describe('案内文検査関数の単体検証', () => {
  const sampleModules: readonly WorkspaceModuleExportEntry[] = [
    {
      specifier: '@keel/runtime',
      sourceFile: 'packages/runtime/src/index.ts',
      exportedNames: ['createScopedRepo', 'keelBaseColumns'],
    },
    {
      specifier: '@keel/runtime/http',
      sourceFile: 'packages/runtime/src/http.ts',
      exportedNames: ['createKeelApp', 'keelMutationRoute', 'keelPublicRoute', 'keelRoute'],
    },
    {
      specifier: '@keel/ui',
      sourceFile: 'packages/ui/src/index.ts',
      exportedNames: ['Button', 'TextField'],
    },
  ];

  it('A: 実在するモジュールと export の組み合わせは通過する', () => {
    const result = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:ok',
          text: '@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute を使ってください。',
        },
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:okImportParticle',
          text: 'keelRoute を @keel/runtime/http から import してください。',
        },
        {
          kind: 'depcruise',
          source: 'depcruise:forbidden:sample',
          text: 'use createKeelApp / keelRoute from @keel/runtime/http',
        },
      ],
      modules: sampleModules,
    });
    expect(result.violations).toEqual([]);

    const clauseResult = evaluateClauseModules({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:okImportParticle',
          text: 'keelRoute を @keel/runtime/http から import してください。',
        },
      ],
      modules: sampleModules,
    });
    expect(clauseResult.checkedPairCount).toBe(1);
    expect(clauseResult.violations).toEqual([]);
  });

  it('A / A2: 文型に依存せず誤ったサブパスと 1 語誤記をすべて検出する', () => {
    const wrongSubpathEntries: readonly GuidanceEntry[] = [
      {
        kind: 'eslint-plugin',
        source: '@keel/sample:particleWo',
        text: 'keelRoute を @keel/runtime から import してください。',
      },
      {
        kind: 'eslint-plugin',
        source: '@keel/sample:commaJa',
        text: '@keel/runtime の createScopedRepo、keelRoute を使ってください。',
      },
      {
        kind: 'eslint-plugin',
        source: '@keel/sample:particleTo',
        text: '@keel/runtime の createScopedRepo と keelRoute を使ってください。',
      },
      {
        kind: 'eslint-plugin',
        source: '@keel/sample:commaEn',
        text: '@keel/runtime の createScopedRepo, keelRoute を使ってください。',
      },
      {
        kind: 'eslint-plugin',
        source: '@keel/sample:particleGa',
        text: '@keel/runtime が公開する keelRoute を使ってください。',
      },
      {
        kind: 'depcruise',
        source: 'depcruise:forbidden:inModule',
        text: 'use the keelRoute in @keel/runtime',
      },
    ];

    const clauseResult = evaluateClauseModules({
      entries: wrongSubpathEntries,
      modules: sampleModules,
    });
    expect(clauseResult.checkedPairCount).toBe(9);
    expect(clauseResult.violations).toEqual([
      '案内文（@keel/sample:particleWo）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
      '案内文（@keel/sample:commaJa）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
      '案内文（@keel/sample:particleTo）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
      '案内文（@keel/sample:commaEn）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
      '案内文（@keel/sample:particleGa）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
      '案内文（depcruise:forbidden:inModule）は `keelRoute` を @keel/runtime と並べて案内していますが、そのどれの公開 export にもありません。`keelRoute` を export しているモジュール名に直してください。',
    ]);

    const singleWordTypoResult = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:typoSingleWord',
          text: 'Buton を @keel/ui から import してください。',
        },
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:particleWo',
          text: 'keelRoute を @keel/runtime から import してください。',
        },
      ],
      modules: sampleModules,
    });
    expect(singleWordTypoResult.violations).toEqual([
      '案内文（@keel/sample:typoSingleWord）は `@keel/ui` の `Buton` を案内していますが、`@keel/ui` の公開 export に `Buton` は存在しません。正しいモジュール名または公開 export 名に直してください。',
      '案内文（@keel/sample:particleWo）は `@keel/runtime` の `keelRoute` を案内していますが、`@keel/runtime` の公開 export に `keelRoute` は存在しません。正しいモジュール名または公開 export 名に直してください。',
    ]);
  });

  it('A: モジュールに存在しない名前や誤ったサブパスを検出する', () => {
    const result = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:wrongModule',
          text: '@keel/runtime の keelRoute を使ってください。',
        },
        {
          kind: 'depcruise',
          source: 'depcruise:forbidden:missing',
          text: 'use KeelContext / createKeelApp from @keel/runtime/http',
        },
      ],
      modules: sampleModules,
    });
    expect(result.violations).toEqual([
      '案内文（@keel/sample:wrongModule）は `@keel/runtime` の `keelRoute` を案内していますが、`@keel/runtime` の公開 export に `keelRoute` は存在しません。正しいモジュール名または公開 export 名に直してください。',
      '案内文（depcruise:forbidden:missing）は `@keel/runtime/http` の `KeelContext` を案内していますが、`@keel/runtime/http` の公開 export に `KeelContext` は存在しません。正しいモジュール名または公開 export 名に直してください。',
    ]);
  });

  it('A: @keel/ を名指ししているのに名前の並びを読み取れない案内文を失敗にする', () => {
    const result = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:unparsed',
          text: '@keel/runtime/http の「謎の書き方」を使ってください。',
        },
      ],
      modules: sampleModules,
    });
    expect(result.violations).toEqual([
      '案内文（@keel/sample:unparsed）の `@keel/runtime/http` の周辺から公開 export 名の並びを読み取れませんでした。表現を「@keel/runtime/http の A / B」などの明示的な形にそろえるか、テストの構文パターンを見直してください。',
    ]);
  });

  it('A: 未登録のテンプレート差し込みや公開 export に無い差し込み候補を失敗にする', () => {
    const unregisteredResult = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:unregistered',
          text: '@keel/ui の <{{other}}> を使ってください。',
        },
      ],
      modules: sampleModules,
      templateReplacementRegistry: new Map(),
    });
    expect(unregisteredResult.violations).toEqual([
      '案内文（@keel/sample:unregistered）の `@keel/ui` の名前の位置に未登録のテンプレート差し込み `{{other}}` があります。差し込まれうる名前の出どころを登録してください。',
    ]);

    const missingExportResult = evaluateModuleQualifiedReferences({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/no-raw-form-elements:noRawElement',
          text: '生の <{{name}}> は禁止されています。@keel/ui の <{{replacement}}>（testId 必須）を使用してください。',
        },
      ],
      modules: [
        {
          specifier: '@keel/ui',
          sourceFile: 'packages/ui/src/index.ts',
          exportedNames: ['Button', 'Checkbox', 'FileInput', 'RadioGroup', 'Select', 'TextField'],
        },
      ],
    });
    expect(missingExportResult.violations).toEqual([
      '案内文（@keel/no-raw-form-elements:noRawElement）の `@keel/ui` に差し込まれうる `TextArea`（`{{replacement}}`）は、`@keel/ui` の公開 export に存在しません。正しいモジュール名または公開 export 名に直してください。',
    ]);
  });

  it('B: 未登録名・廃止済み名・未使用の一覧項目・重複・keel を含む例外をすべて検出する', () => {
    const violations = evaluateCompoundIdentifiers({
      entries: [
        {
          kind: 'eslint-plugin',
          source: '@keel/sample:bad',
          text: 'createKeelRouter と requireRole と useQuery を使ってください。',
        },
      ],
      allKeelExports: new Set(['createKeelApp']),
      allowedGroups: {
        external: ['createKeelApp', 'keelCustomHelper', 'requireRole', 'unusedName', 'useQuery'],
      },
      retiredNames: ['requireRole'],
    });

    expect(violations).toEqual([
      '案内文（@keel/sample:bad）に出る `createKeelRouter` は、keel の公開 export にも、明示の一覧にもありません。keel の API を消した・改名したなら案内文を直してください。外部ライブラリや例示の名前なら明示の一覧に足してください。',
      '案内文（@keel/sample:bad）に廃止済みの keel API 名 `requireRole` が残っています。現行の公開 API 名に書き直してください。',
      '明示の一覧に keel を含む名前 `createKeelApp` は入れられません。公開 export に実在する名前だけを使ってください。',
      '明示の一覧の `createKeelApp` は keel の公開 export と重複しています。明示の一覧から削除してください。',
      '明示の一覧の `createKeelApp` は案内文に 1 回も登場していません。古い項目を残さず削除してください。',
      '明示の一覧に keel を含む名前 `keelCustomHelper` は入れられません。公開 export に実在する名前だけを使ってください。',
      '明示の一覧の `keelCustomHelper` は案内文に 1 回も登場していません。古い項目を残さず削除してください。',
      '明示の一覧に廃止済みの keel API 名 `requireRole` は入れられません。案内文から削除してください。',
      '明示の一覧の `unusedName` は案内文に 1 回も登場していません。古い項目を残さず削除してください。',
    ]);
  });

  it('C: 実在しない公開型メンバー名を keel-public-members に含めると失敗する', () => {
    const violations = evaluatePublicMembers({
      allowedMembers: ['findPage', 'removedMethod'],
      workspacePublicMembers: new Set(['findPage', 'softDelete']),
    });
    expect(violations).toEqual([
      '明示の一覧（keel-public-members）の `removedMethod` は、keel の公開型のメンバーにありません。改名・削除したなら、案内文を今の名前に直し、一覧から消してください。',
    ]);
  });

  it('収集: meta.messages が無いルール・meta が壊れたルール・壊れた depcruise 設定を失敗にする', () => {
    const pluginResult = collectPluginGuidance({
      rules: {
        'broken-meta': { meta: { messages: 'invalid' } },
        'empty-messages': { meta: { messages: {} } },
        'missing-messages': { meta: {} },
        'valid-rule': { meta: { messages: { ok: '有効な案内文' } } },
      },
    });
    expect(pluginResult.entries).toEqual([
      { kind: 'eslint-plugin', source: '@keel/valid-rule:ok', text: '有効な案内文' },
    ]);
    expect(pluginResult.errors).toHaveLength(3);
    expect(pluginResult.errors[0]).toContain('@keel/broken-meta');
    expect(pluginResult.errors[1]).toContain('@keel/empty-messages');
    expect(pluginResult.errors[2]).toContain('@keel/missing-messages');

    const depcruiseResult = extractDepcruiseGuidanceFromConfig({
      forbidden: 'not-an-array',
    });
    expect(depcruiseResult.entries).toEqual([]);
    expect(depcruiseResult.errors).toHaveLength(1);
    expect(depcruiseResult.errors[0]).toContain('dependency-cruiser 設定の形式が不正です');
  });
});
