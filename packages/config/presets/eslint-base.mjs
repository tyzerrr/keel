import keelPlugin, { SOURCE_EXTENSION_GLOB, TS_EXTENSION_GLOB } from '@keel/eslint-plugin';
import functional from 'eslint-plugin-functional';
import tseslint from 'typescript-eslint';

const sourceFiles = [`**/*.${SOURCE_EXTENSION_GLOB}`];
const typeFiles = [`**/*.type.${TS_EXTENSION_GLOB}`];
const testFiles = [`**/*.{test,spec}.${SOURCE_EXTENSION_GLOB}`];

const unsafeUnwrapMessage =
  'Result を無理に取り出さず、map / andThen / match で扱ってください。';

const zCoerceMessage =
  'z.coerce は空文字や null を黙って 0 に変換するため禁止です。API のクエリパラメータの整数は @keel/runtime の newIntegerQueryParamSchema、それ以外（web を含む）の整数は z.string().regex(/^-?\\d+$/).transform(Number).pipe(z.number().int().safe()) を使ってください。';

const zPreprocessMessage =
  'z.preprocess は任意の前処理で型検証を迂回できるため禁止です。API のクエリパラメータの整数は @keel/runtime の newIntegerQueryParamSchema、それ以外（web を含む）の整数は z.string().regex(/^-?\\d+$/).transform(Number).pipe(z.number().int().safe())、既定値は .default() と .pipe() を使ってください。';

const zCustomMessage =
  '検証関数なしの z.custom() は型検証を素通しするため禁止です。具体的な Zod スキーマを使うか、z.custom(fn) に検証関数を渡してください。';

const createRequireMessage =
  'createRequire は CommonJS の require を迂回導入できるため禁止です。静的な ES Modules の import を使ってください。';

const getBuiltinModuleMessage =
  'process から組み込みモジュールを取り出す読み込みは、import 文を使わず、依存関係の静的解析をすり抜けるため禁止です。トップレベルの静的な import 文を使ってください。';

const dynamicImportMessage =
  '動的 import() は依存関係やガードレールの静的解析をすり抜けるため禁止です。トップレベルの静的な import 文を使ってください。';

const reflectProxyMessage =
  'Reflect / Proxy は型検査や静的ガードレールを迂回するため禁止です。通常のプロパティ参照と明示的な型定義を使ってください。';

const objectMutationMessage =
  'Object.defineProperty / defineProperties / setPrototypeOf / assign は型や不変条件を壊すため禁止です。スプレッド構文で新しいオブジェクトを生成してください。';

const typeofMemberFunctionMessage =
  "typeof <メンバーアクセス> === 'function' による実行時のダックタイピングは禁止です。判別可能なユニオン型か Zod スキーマで型を絞ってください。";

const instanceofFunctionMessage =
  'instanceof Function による実行時の型判定は禁止です。判別可能なユニオン型か明示的な関数型を使ってください。';

const qaAuthHeaderNames = [
  ['x-keel', 'tenant-id'].join('-'),
  ['x-keel', 'role'].join('-'),
  ['x-keel', 'user-id'].join('-'),
];

const qaAuthCookieNames = [
  ['keel_qa', 'tenant'].join('_'),
  ['keel_qa', 'role'].join('_'),
  ['keel_qa', 'user'].join('_'),
];

const qaAuthProtocolPattern = `/(${[...qaAuthHeaderNames, ...qaAuthCookieNames].join('|')})/i`;
const qaAuthCookieNamePattern = `/^(${qaAuthCookieNames.join('|')})$/i`;

const qaAuthProtocolMessage =
  'QA 認証のヘッダー名・Cookie 名を直接書かないでください。サーバーと食い違うと操作者の判定が誤ります。@keel/runtime/qa-protocol が公開する定数を import してください。';

const builtinGlobalNames = [
  'Object',
  'Array',
  'Reflect',
  'Proxy',
  'Function',
  'Promise',
  'Symbol',
  'JSON',
  'Math',
  'Date',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'AggregateError',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
  'Number',
  'String',
  'Boolean',
  'BigInt',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'URL',
  'URLSearchParams',
  'Headers',
  'Request',
  'Response',
  'FormData',
  'Blob',
  'File',
  'AbortController',
  'AbortSignal',
  'TextEncoder',
  'TextDecoder',
  'structuredClone',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'decodeURI',
  'encodeURIComponent',
  'decodeURIComponent',
  'Temporal',
  'Intl',
  'crypto',
  'fetch',
  'globalThis',
  'window',
  'self',
  'global',
  'process',
  'document',
  'navigator',
  'console',
];

const builtinGlobalNamePattern = `/^(${builtinGlobalNames.join('|')})$/`;

const builtinGlobalBindingSelectors = [
  'VariableDeclarator > Identifier.id',
  'ObjectPattern > Property > Identifier.value',
  'ArrayPattern > Identifier.elements',
  'AssignmentPattern > Identifier.left',
  'RestElement > Identifier.argument',
  ':function > Identifier.params',
  'TSParameterProperty > Identifier.parameter',
  'FunctionDeclaration > Identifier.id',
  'FunctionExpression > Identifier.id',
  'ClassDeclaration > Identifier.id',
  'ClassExpression > Identifier.id',
  'CatchClause > Identifier.param',
  "ImportDeclaration[importKind!='type'] > ImportSpecifier[importKind!='type'] > Identifier.local",
  "ImportDeclaration[importKind!='type'] > ImportDefaultSpecifier > Identifier.local",
  "ImportDeclaration[importKind!='type'] > ImportNamespaceSpecifier > Identifier.local",
  "TSImportEqualsDeclaration[importKind!='type'] > Identifier.id",
];

const builtinGlobalShadowingSelector = `:matches(${builtinGlobalBindingSelectors.join(', ')})[name=${builtinGlobalNamePattern}]`;

const builtinGlobalShadowingMessage =
  '組み込みグローバル（Object・Promise・Date・globalThis・window・self・process・fetch 等）と同名の変数・引数・関数・クラス・値 import は、実行時の振る舞いや Lint のグローバル判定を崩すため禁止です。別の識別子名を使ってください。';

export const crossCuttingGroups = [
  {
    name: 'result-composition',
    scope: 'all',
    syntax: [
      {
        selector: 'FunctionDeclaration[generator=true], FunctionExpression[generator=true]',
        message: 'ジェネレータ関数は使わず、Result は andThen / map でつないでください。',
      },
      {
        selector: 'YieldExpression',
        message: 'yield は使わず、Result は andThen / map でつないでください。',
      },
    ],
    importPaths: [
      {
        name: 'neverthrow',
        importNames: ['safeTry'],
        message: 'safeTry は使わず、Result は andThen / map でつないでください。',
      },
    ],
  },
  {
    name: 'no-unsafe-unwrap',
    scope: 'non-test',
    properties: [
      { property: '_unsafeUnwrap', message: unsafeUnwrapMessage },
      { property: '_unsafeUnwrapErr', message: unsafeUnwrapMessage },
    ],
  },
  {
    name: 'no-throw',
    scope: 'non-test',
    rules: { 'functional/no-throw-statements': 'error' },
  },
  {
    name: 'no-exception-flow',
    scope: 'all',
    rules: {
      'functional/no-try-statements': 'error',
      'functional/no-promise-reject': 'error',
    },
  },
  {
    name: 'no-classes',
    scope: 'all',
    rules: {
      'functional/no-classes': 'error',
      'functional/no-this-expressions': 'error',
    },
  },
  {
    name: 'no-type-assertions',
    scope: 'all',
    rules: {
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    name: 'sound-type-declarations',
    scope: 'all',
    rules: {
      '@typescript-eslint/method-signature-style': ['error', 'property'],
      '@typescript-eslint/no-empty-object-type': 'error',
      '@typescript-eslint/no-wrapper-object-types': 'error',
      '@typescript-eslint/no-unsafe-function-type': 'error',
    },
  },
  {
    name: 'no-enum-or-namespace',
    scope: 'all',
    syntax: [
      {
        selector: 'TSEnumDeclaration',
        message:
          "enum はランタイムコードを生成し値と型の対応が崩れやすいため禁止です。z.enum([...]) か文字列リテラルのユニオン型 (type Role = 'admin' | 'viewer') を使ってください。",
      },
      {
        selector: 'TSModuleDeclaration',
        message:
          'namespace / module / declare global は宣言マージやグローバル名前空間の汚染を招くため禁止です。ES Modules の import / export で公開範囲を明示してください。',
      },
    ],
  },
  {
    name: 'no-zod-any',
    scope: 'all',
    syntax: [
      {
        selector:
          "CallExpression[callee.object.name='z']:matches([callee.property.name='any'], [callee.property.value='any'])",
        message:
          'z.any() は型検証を無効化するため禁止です。具体的なスキーマか z.unknown() を使ってください。',
      },
    ],
  },
  {
    name: 'no-zod-passthrough',
    scope: 'all',
    syntax: [
      {
        selector:
          "CallExpression:matches([callee.property.name='passthrough'], [callee.property.value='passthrough'])",
        message:
          '.passthrough() は未知のキーを素通しするため禁止です。.strict() を使ってください。',
      },
    ],
  },
  {
    name: 'no-zod-coerce',
    scope: 'all',
    syntax: [
      {
        selector:
          "MemberExpression:matches([computed=false][property.name='coerce'], [computed=true][property.value='coerce'], [computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked='coerce'])",
        message: zCoerceMessage,
      },
      {
        selector:
          "ObjectPattern > Property:matches([key.name='coerce'], [key.value='coerce'], [computed=true][key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked='coerce'])",
        message: zCoerceMessage,
      },
      {
        selector:
          "ImportDeclaration[source.value=/^zod/] > ImportSpecifier:matches([imported.name='coerce'], [imported.value='coerce'])",
        message: zCoerceMessage,
      },
      {
        selector:
          "ExportNamedDeclaration[source.value=/^zod/] > ExportSpecifier:matches([local.name='coerce'], [local.value='coerce'])",
        message: zCoerceMessage,
      },
    ],
  },
  {
    name: 'no-zod-coerce-option',
    scope: 'all',
    syntax: [
      {
        selector:
          "ObjectExpression > Property:matches([computed=false][key.name='coerce'], [key.value='coerce'], [key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked='coerce'])",
        message: zCoerceMessage,
      },
    ],
  },
  {
    name: 'no-zod-preprocess',
    scope: 'all',
    syntax: [
      {
        selector:
          "MemberExpression:matches([computed=false][property.name=/^(preprocess|createWithPreprocess)$/], [computed=true][property.value=/^(preprocess|createWithPreprocess)$/], [computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked=/^(preprocess|createWithPreprocess)$/])",
        message: zPreprocessMessage,
      },
      {
        selector:
          "ObjectPattern > Property:matches([key.name=/^(preprocess|createWithPreprocess)$/], [key.value=/^(preprocess|createWithPreprocess)$/], [computed=true][key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked=/^(preprocess|createWithPreprocess)$/])",
        message: zPreprocessMessage,
      },
      {
        selector:
          "ImportDeclaration[source.value=/^zod/] > ImportSpecifier:matches([imported.name='preprocess'], [imported.value='preprocess'])",
        message: zPreprocessMessage,
      },
      {
        selector:
          "ExportNamedDeclaration[source.value=/^zod/] > ExportSpecifier:matches([local.name='preprocess'], [local.value='preprocess'])",
        message: zPreprocessMessage,
      },
    ],
  },
  {
    name: 'no-zod-custom-without-validator',
    scope: 'all',
    syntax: [
      {
        selector:
          "CallExpression[callee.type='MemberExpression']:matches([callee.computed=false][callee.property.name='custom'], [callee.computed=true][callee.property.value='custom'], [callee.computed=true][callee.property.type='TemplateLiteral'][callee.property.expressions.length=0][callee.property.quasis.0.value.cooked='custom']):matches([arguments.length=0], [arguments.0.type='Identifier'][arguments.0.name='undefined'], [arguments.0.type='UnaryExpression'][arguments.0.operator='void'])",
        message: zCustomMessage,
      },
      {
        selector:
          ":matches(VariableDeclarator[init.name=/^(z|zod)$/], VariableDeclarator[init.property.name='z'], Property[key.name='z']) > ObjectPattern > Property:matches([key.name='custom'], [key.value='custom'], [computed=true][key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked='custom'])",
        message: zCustomMessage,
      },
      {
        selector:
          "ObjectPattern[typeAnnotation.typeAnnotation.type='TSTypeQuery']:matches([typeAnnotation.typeAnnotation.exprName.name=/^(z|zod)$/], [typeAnnotation.typeAnnotation.exprName.right.name='z']) > Property:matches([key.name='custom'], [key.value='custom'], [computed=true][key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked='custom'])",
        message: zCustomMessage,
      },
      {
        selector:
          "ImportDeclaration[source.value=/^zod/] > ImportSpecifier:matches([imported.name='custom'], [imported.value='custom'])",
        message: zCustomMessage,
      },
      {
        selector:
          "ExportNamedDeclaration[source.value=/^zod/] > ExportSpecifier:matches([local.name='custom'], [local.value='custom'])",
        message: zCustomMessage,
      },
    ],
  },
  {
    name: 'no-create-require',
    scope: 'all',
    importPaths: ['node:module', 'module'].map((name) => ({
      name,
      importNames: ['createRequire', 'default', 'Module', '_load', 'register', 'registerHooks'],
      message: createRequireMessage,
    })),
  },
  {
    name: 'no-get-builtin-module',
    scope: 'all',
    properties: [{ property: 'getBuiltinModule', message: getBuiltinModuleMessage }],
    importPaths: ['node:process', 'process'].map((name) => ({
      name,
      importNames: ['getBuiltinModule'],
      message: getBuiltinModuleMessage,
    })),
  },
  {
    name: 'no-dynamic-import',
    scope: 'non-test',
    syntax: [
      {
        selector: 'ImportExpression',
        message: dynamicImportMessage,
      },
    ],
  },
  {
    name: 'no-partial',
    scope: 'non-test',
    syntax: [
      {
        selector:
          ":matches(TSTypeReference, TSInterfaceHeritage):matches([typeName.name='Partial'], [typeName.right.name='Partial'], [expression.name='Partial'], [expression.property.name='Partial'])",
        message:
          'Partial<T> は空オブジェクトや不正な部分状態を許してしまうため禁止です。更新に必要なフィールドを明示的に列挙するか、判別可能なユニオン型を使ってください。',
      },
      {
        selector:
          "CallExpression:matches([callee.property.name=/^(partial|deepPartial)$/], [callee.property.value=/^(partial|deepPartial)$/], [callee.computed=true][callee.property.type='TemplateLiteral'][callee.property.expressions.length=0][callee.property.quasis.0.value.cooked=/^(partial|deepPartial)$/])",
        message:
          'Zod の .partial() は全フィールドを省略可能にして空オブジェクトを許すため禁止です。許可するフィールドを明示的に定義したスキーマを使ってください。',
      },
    ],
  },
  {
    name: 'no-runtime-type-escape',
    scope: 'non-test',
    globals: [
      { name: 'Reflect', message: reflectProxyMessage },
      { name: 'Proxy', message: reflectProxyMessage },
    ],
    properties: [
      ...['globalThis', 'window', 'self', 'global'].flatMap((object) => [
        { object, property: 'Reflect', message: reflectProxyMessage },
        { object, property: 'Proxy', message: reflectProxyMessage },
      ]),
      ...['defineProperty', 'defineProperties', 'setPrototypeOf', 'assign'].map((property) => ({
        object: 'Object',
        property,
        message: objectMutationMessage,
      })),
    ],
    syntax: [
      {
        selector:
          "MemberExpression[computed=true]:matches([object.name=/^(globalThis|window|self)$/], [object.property.name=/^(globalThis|window|self)$/])[property.value=/^(Reflect|Proxy)$/]",
        message: reflectProxyMessage,
      },
      {
        selector:
          "VariableDeclarator:matches([init.name=/^(globalThis|window|self)$/], [init.property.name=/^(globalThis|window|self)$/]) > ObjectPattern > Property:matches([key.name=/^(Reflect|Proxy)$/], [key.value=/^(Reflect|Proxy)$/])",
        message: reflectProxyMessage,
      },
      {
        selector:
          "MemberExpression:matches([object.name='Object'], [object.property.name='Object'], [object.property.value='Object']):matches([computed=false][property.name=/^(defineProperty|defineProperties|setPrototypeOf|assign)$/], [computed=true][property.value=/^(defineProperty|defineProperties|setPrototypeOf|assign)$/])",
        message: objectMutationMessage,
      },
      {
        selector:
          "VariableDeclarator:matches([init.name='Object'], [init.property.name='Object'], [init.property.value='Object']) > ObjectPattern > Property:matches([key.name=/^(defineProperty|defineProperties|setPrototypeOf|assign)$/], [key.value=/^(defineProperty|defineProperties|setPrototypeOf|assign)$/])",
        message: objectMutationMessage,
      },
      {
        selector:
          "BinaryExpression[operator=/^[!=]==?$/]:matches([left.type='UnaryExpression'][left.operator='typeof'][left.argument.type='MemberExpression'][right.type='Literal'][right.value='function'], [left.type='UnaryExpression'][left.operator='typeof'][left.argument.type='ChainExpression'][left.argument.expression.type='MemberExpression'][right.type='Literal'][right.value='function'], [right.type='UnaryExpression'][right.operator='typeof'][right.argument.type='MemberExpression'][left.type='Literal'][left.value='function'], [right.type='UnaryExpression'][right.operator='typeof'][right.argument.type='ChainExpression'][right.argument.expression.type='MemberExpression'][left.type='Literal'][left.value='function'])",
        message: typeofMemberFunctionMessage,
      },
      {
        selector:
          "SwitchStatement[discriminant.type='UnaryExpression'][discriminant.operator='typeof']:matches([discriminant.argument.type='MemberExpression'], [discriminant.argument.type='ChainExpression']) > SwitchCase[test.value='function']",
        message: typeofMemberFunctionMessage,
      },
      {
        selector:
          "BinaryExpression[operator='instanceof']:matches([right.type='Identifier'][right.name='Function'], [right.type='MemberExpression']:matches([right.property.name='Function'], [right.property.value='Function']))",
        message: instanceofFunctionMessage,
      },
    ],
  },
  {
    name: 'no-qa-auth-protocol-literals',
    scope: 'non-test',
    syntax: [
      {
        selector: `:not(TSLiteralType, TSPropertySignature, TSMethodSignature) > Literal:not([regex])[value=${qaAuthProtocolPattern}]`,
        message: qaAuthProtocolMessage,
      },
      {
        selector: `TemplateLiteral > TemplateElement:matches([value.raw=${qaAuthProtocolPattern}], [value.cooked=${qaAuthProtocolPattern}])`,
        message: qaAuthProtocolMessage,
      },
      {
        selector: `Literal[regex.pattern=${qaAuthProtocolPattern}]`,
        message: qaAuthProtocolMessage,
      },
      {
        selector: `:matches(MemberExpression[computed=false] > Identifier.property, ObjectExpression > Property[computed=false] > Identifier.key, ObjectPattern > Property[computed=false] > Identifier.key)[name=${qaAuthCookieNamePattern}]`,
        message: qaAuthProtocolMessage,
      },
    ],
  },
  {
    name: 'no-var',
    scope: 'all',
    rules: { 'no-var': 'error' },
  },
  {
    name: 'prefer-const',
    scope: 'all',
    rules: { 'prefer-const': 'error' },
  },
  {
    name: 'consistent-type-imports',
    scope: 'all',
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
    },
  },
  {
    name: 'no-builtin-global-shadowing',
    scope: 'all',
    rules: {
      'no-shadow-restricted-names': ['error', { reportGlobalThis: true }],
    },
    syntax: [
      {
        selector: builtinGlobalShadowingSelector,
        message: builtinGlobalShadowingMessage,
      },
    ],
  },
  {
    name: 'branded-properties',
    scope: 'type',
    syntax: [
      {
        selector:
          'TSPropertySignature TSStringKeyword, TSPropertySignature TSNumberKeyword, TSPropertySignature TSBigIntKeyword',
        message:
          'プロパティにプリミティブ型を直接使わず、zod の .brand() でブランド化した型を使ってください。',
      },
    ],
  },
];

const kindsByScope = {
  all: ['source', 'type', 'test'],
  'non-test': ['source', 'type'],
  type: ['type'],
};

const collectEntries = (groups, key) => groups.flatMap((group) => group[key] ?? []);

const newListRule = (entries) => (entries.length === 0 ? 'off' : ['error', ...entries]);

const newImportRule = (paths, patterns) =>
  paths.length === 0 && patterns.length === 0 ? 'off' : ['error', { paths, patterns }];

const newRules = (groups, isActive) => {
  const activeGroups = groups.filter(isActive);
  const contributedRuleIds = groups.flatMap((group) => Object.keys(group.rules ?? {}));
  return {
    ...Object.fromEntries(contributedRuleIds.map((ruleId) => [ruleId, 'off'])),
    ...Object.fromEntries(activeGroups.flatMap((group) => Object.entries(group.rules ?? {}))),
    'no-restricted-syntax': newListRule(collectEntries(activeGroups, 'syntax')),
    'no-restricted-properties': newListRule(collectEntries(activeGroups, 'properties')),
    'no-restricted-globals': newListRule(collectEntries(activeGroups, 'globals')),
    'no-restricted-imports': newImportRule(
      collectEntries(activeGroups, 'importPaths'),
      collectEntries(activeGroups, 'importPatterns'),
    ),
  };
};

export const newFileIntersection = (files, narrowingFiles) =>
  files.flatMap((file) => narrowingFiles.map((narrowing) => [file, narrowing].flat()));

export const newRestrictionConfigs = ({
  files,
  ignores = [],
  groups = [],
  exemptGroupNames = [],
}) => {
  const allGroups = [...crossCuttingGroups, ...groups];
  const newConfig = (kind, kindFiles) => ({
    files: kindFiles,
    ignores,
    rules: newRules(
      allGroups,
      ({ name, scope }) => kindsByScope[scope].includes(kind) && !exemptGroupNames.includes(name),
    ),
  });
  return [
    newConfig('source', files),
    newConfig('type', newFileIntersection(files, typeFiles)),
    newConfig('test', newFileIntersection(files, testFiles)),
  ];
};

const newRuleExemptions = (targets) => {
  const ruleTargets = targets.filter(({ rule }) => rule !== undefined);
  const ruleIds = [...new Set(ruleTargets.map(({ rule }) => rule))];
  return Object.fromEntries(
    ruleIds.map((ruleId) => {
      const sameRule = ruleTargets.filter(({ rule }) => rule === ruleId);
      return [
        ruleId,
        sameRule.some(({ names }) => names === undefined)
          ? 'off'
          : ['error', { allow: [...new Set(sameRule.flatMap(({ names }) => names))] }],
      ];
    }),
  );
};

export const newExemptionConfigs = (exemptions) => {
  const files = [...new Set(exemptions.flatMap((exemption) => exemption.files))];
  return files.flatMap((file) => {
    const targets = exemptions.flatMap((exemption) =>
      exemption.files.includes(file) ? [exemption.exempt] : [],
    );
    const exemptGroupNames = targets.flatMap(({ group }) => (group === undefined ? [] : [group]));
    const rules = newRuleExemptions(targets);
    return [
      ...(exemptGroupNames.length === 0
        ? []
        : newRestrictionConfigs({ files: [file], exemptGroupNames })),
      ...(Object.keys(rules).length === 0 ? [] : [{ files: [file], rules }]),
    ];
  });
};

export const crossCuttingConfigs = [
  keelPlugin.configs.strict,
  {
    files: sourceFiles,
    languageOptions: {
      parser: tseslint.parser,
      sourceType: 'module',
    },
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      functional,
    },
  },
  ...newRestrictionConfigs({ files: sourceFiles }),
];
