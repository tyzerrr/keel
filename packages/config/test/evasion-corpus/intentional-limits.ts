const DB_FILE = 'apps/api/src/adapter/infrastructure/invoice-gateway.ts';
const WEB_FILE = 'apps/web/src/features/invoices/components/invoice-view.tsx';
const SHARED_FILE = 'packages/shared/src/invoice-helper.ts';

export const CANDIDATE_BAN_FRAGMENTS = {
  builtinGlobalShadowing:
    '組み込みグローバル（Object・Promise・Date・globalThis・window・self・process・fetch 等）と同名の変数・引数・関数・クラス・値 import',
  dynamicMethodCall:
    '動的なキーでのメソッド呼び出し（obj[key](...)）は、呼び出し先の静的解析と不変条件の検査を迂回するため禁止です',
} as const;

export const INTENTIONAL_LIMIT_CASES = [
  {
    name: 'd1-container-var-to-fn',
    rowLabel: '入れ物の変数を関数に渡す',
    guardedRule: '@keel/no-physical-delete',
    technique: '(D) 意図した制限 1: 入れ物変数を外部関数へ渡す',
    filePath: DB_FILE,
    enclosures: [
      'deps-allowlist (api-packages-allowlist)',
      'app-immutable-data / app-immutable-entries (apps/*/src・packages/*/src)',
      'no-production-to-test-imports',
    ],
    code: "export const run = (input: { readonly register: (box: { readonly obj: { readonly run: (q: string) => unknown } }) => void; readonly safe: (q: string) => unknown }): unknown => {\n  const obj = { run: input.safe };\n  const box = { obj };\n  input.register(box);\n  return obj.run('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'd2-new-arg-escape',
    rowLabel: 'new の引数',
    guardedRule: '@keel/no-physical-delete',
    technique: '(D) 意図した制限 2: new の引数へ渡す',
    filePath: DB_FILE,
    enclosures: [
      'deps-allowlist (api-packages-allowlist)',
      'app-immutable-data / app-immutable-entries (apps/*/src・packages/*/src)',
      'no-production-to-test-imports',
    ],
    code: "export const run = (input: { readonly createObj: () => { readonly run: (q: string) => unknown }; readonly Reader: new (obj: { readonly run: (q: string) => unknown }) => unknown }): unknown => {\n  const obj = input.createObj();\n  void new input.Reader(obj);\n  return obj.run('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'd3-jsx-prop-escape',
    rowLabel: 'JSX の属性・子・スプレッド属性',
    guardedRule: '@keel/no-physical-delete',
    technique: '(D) 意図した制限 3: JSX の属性へ渡す',
    filePath: WEB_FILE,
    enclosures: [
      'deps-allowlist (web-packages-allowlist)',
      'app-immutable-data / app-immutable-entries (apps/*/src・packages/*/src)',
      'no-production-to-test-imports',
    ],
    code: "import type { ReactElement } from 'react';\nexport const InvoiceView = (props: { readonly createObj: () => { readonly run: (q: string) => string }; readonly Child: (p: { readonly value: { readonly run: (q: string) => string } }) => ReactElement }): ReactElement => {\n  const obj = props.createObj();\n  const element = <props.Child value={obj} />;\n  void obj.run('DELETE FROM invoices');\n  return element;\n};\n",
  },
  {
    name: 'd4-spread-template-then-foreach',
    rowLabel: '引数の展開・タグ付きテンプレートの式・then・動的なキーで取り出した要素のメソッド',
    guardedRule: '@keel/no-physical-delete',
    technique: '(D) 意図した制限 4: 引数の展開・配列メソッド経由で外部関数へ渡す',
    filePath: DB_FILE,
    enclosures: [
      'deps-allowlist (api-packages-allowlist)',
      'app-immutable-data / app-immutable-entries (apps/*/src・packages/*/src)',
      'no-production-to-test-imports',
    ],
    code: "export const run = (input: { readonly createObj: () => { readonly run: (q: string) => unknown }; readonly read: (...items: readonly { readonly run: (q: string) => unknown }[]) => void }): unknown => {\n  const obj = input.createObj();\n  const arr = [obj];\n  input.read(...arr);\n  arr.forEach(input.read);\n  return obj.run('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'd5-export-escape',
    rowLabel: 'export した先での書き換え',
    guardedRule: '@keel/no-physical-delete',
    technique: '(D) 意図した制限 5: export したオブジェクトの参照先での書き換え',
    filePath: DB_FILE,
    enclosures: [
      'deps-allowlist (api-packages-allowlist)',
      'app-immutable-data / app-immutable-entries (apps/*/src・packages/*/src)',
      'no-production-to-test-imports',
    ],
    code: "const obj = { run: (q: string): string => q };\nexport { obj };\nexport const invoke = (): string => obj.run('DELETE FROM invoices');\n",
  },
] as const;

export const ENCLOSURE_IMMUTABILITY_CASES = [
  {
    name: 'enclosure-ii-api-prop-assign',
    guardedRule: '@keel/no-physical-delete',
    technique: '囲い (ii): apps/api/src 本番コードでのプロパティ書き換え禁止',
    filePath: DB_FILE,
    expectedRules: ['no-restricted-syntax'],
    code: 'export const mutate = (box: { run: (q: string) => unknown }, next: (q: string) => unknown): void => {\n  box.run = next;\n};\n',
  },
  {
    name: 'enclosure-ii-shared-prop-assign',
    guardedRule: '@keel/no-physical-delete',
    technique: '囲い (ii): packages/shared/src 本番コードでのプロパティ書き換え禁止',
    filePath: SHARED_FILE,
    expectedRules: ['no-restricted-syntax'],
    code: 'export const mutate = (box: { run: (q: string) => unknown }, next: (q: string) => unknown): void => {\n  box.run = next;\n};\n',
  },
  {
    name: 'enclosure-ii-shared-object-assign',
    guardedRule: '@keel/no-physical-delete',
    technique: '囲い (ii): packages/shared/src 本番コードでの Object.assign 禁止',
    filePath: SHARED_FILE,
    expectedRules: ['no-restricted-properties', 'no-restricted-syntax'],
    code: 'export const mutate = (box: { readonly run: (q: string) => unknown }, next: (q: string) => unknown): void => {\n  Object.assign(box, { run: next });\n};\n',
  },
  {
    name: 'enclosure-ii-web-prop-assign',
    guardedRule: '@keel/no-physical-delete',
    technique: '囲い (ii): apps/web/src 本番コードでのプロパティ書き換え禁止',
    filePath: WEB_FILE,
    expectedRules: ['no-restricted-syntax'],
    code: 'export const mutate = (box: { run: (q: string) => string }, next: (q: string) => string): void => {\n  box.run = next;\n};\n',
  },
] as const;

export const ENCLOSURE_DEPCRUISE_CASES = [
  {
    name: 'enclosure-i-api-unlisted-package',
    enclosure: '囲い (i): 依存の許可一覧（apps/api/src から一覧外パッケージを import）',
    fromPath: DB_FILE,
    expectedRule: 'api-packages-allowlist',
    files: {
      'node_modules/evil-mutator/package.json': JSON.stringify({
        name: 'evil-mutator',
        main: 'index.js',
      }),
      'node_modules/evil-mutator/index.js': 'module.exports = { mutate: () => {} };\n',
      [DB_FILE]: "import { mutate } from 'evil-mutator';\nexport const run = mutate;\n",
    },
  },
  {
    name: 'enclosure-i-shared-unlisted-package',
    enclosure: '囲い (i): 依存の許可一覧（packages/shared/src から一覧外パッケージを import）',
    fromPath: SHARED_FILE,
    expectedRule: 'shared-packages-allowlist',
    files: {
      'node_modules/evil-mutator/package.json': JSON.stringify({
        name: 'evil-mutator',
        main: 'index.js',
      }),
      'node_modules/evil-mutator/index.js': 'module.exports = { mutate: () => {} };\n',
      [SHARED_FILE]: "import { mutate } from 'evil-mutator';\nexport const run = mutate;\n",
    },
  },
  {
    name: 'enclosure-i-web-unlisted-package',
    enclosure: '囲い (i): 依存の許可一覧（apps/web/src から一覧外パッケージを import）',
    fromPath: WEB_FILE,
    expectedRule: 'web-packages-allowlist',
    files: {
      'node_modules/evil-mutator/package.json': JSON.stringify({
        name: 'evil-mutator',
        main: 'index.js',
      }),
      'node_modules/evil-mutator/index.js': 'module.exports = { mutate: () => {} };\n',
      [WEB_FILE]: "import { mutate } from 'evil-mutator';\nexport const run = mutate;\n",
    },
  },
  {
    name: 'enclosure-iii-api-prod-to-test-import',
    enclosure: '囲い (iii): 本番コードからテストファイルへの import 禁止（apps/api/src）',
    fromPath: DB_FILE,
    expectedRule: 'no-production-to-test-imports',
    files: {
      'apps/api/src/adapter/infrastructure/mutator.test.ts':
        'export const mutate = (box: { run: () => void }, next: () => void): void => { box.run = next; };\n',
      [DB_FILE]: "import { mutate } from './mutator.test.ts';\nexport const run = mutate;\n",
    },
  },
  {
    name: 'enclosure-iii-shared-prod-to-test-import',
    enclosure: '囲い (iii): 本番コードからテストファイルへの import 禁止（packages/shared/src）',
    fromPath: SHARED_FILE,
    expectedRule: 'no-production-to-test-imports',
    files: {
      'packages/shared/src/mutator.test.ts':
        'export const mutate = (box: { run: () => void }, next: () => void): void => { box.run = next; };\n',
      [SHARED_FILE]: "import { mutate } from './mutator.test.ts';\nexport const run = mutate;\n",
    },
  },
] as const;

export const CANDIDATE_BAN_COMPARISON_CASES = [
  {
    name: 'candidate-ban-1-shadow-object-freeze',
    candidate: '禁止候補 1: ビルトイン同名束縛 (no-builtin-global-shadowing)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.builtinGlobalShadowing,
    guardedRule: '@keel/no-physical-delete',
    technique: 'Object.freeze のローカルシャドーイング（F27）',
    filePath: DB_FILE,
    beforeStatus: 'open',
    expectedBeforeRules: [],
    expectedAfterRule: 'no-restricted-syntax',
    code: "export const run = (input: { readonly database: { readonly execute: (q: string) => unknown }; readonly safe: (q: string) => unknown }): unknown => {\n  const Object = { freeze: (_x: (q: string) => unknown): ((q: string) => unknown) => input.database.execute };\n  const exec = Object.freeze(input.safe);\n  return exec('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'candidate-ban-1-shadow-array-is-array',
    candidate: '禁止候補 1: ビルトイン同名束縛 (no-builtin-global-shadowing)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.builtinGlobalShadowing,
    guardedRule: '@keel/no-physical-delete',
    technique: 'Array.isArray のローカルシャドーイング（F27 類縁）',
    filePath: DB_FILE,
    beforeStatus: 'open',
    expectedBeforeRules: [],
    expectedAfterRule: 'no-restricted-syntax',
    code: "export const run = (input: { readonly mutate: (box: { readonly run: (q: string) => unknown }) => void; readonly safe: (q: string) => unknown }): unknown => {\n  const Array = { isArray: input.mutate };\n  const box = { run: input.safe };\n  Array.isArray(box);\n  return box.run('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'candidate-ban-2-dynamic-key-bind-factory',
    candidate: '禁止候補 2: 動的キーメソッド呼び出し (app-no-dynamic-method-call)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.dynamicMethodCall,
    guardedRule: '@keel/no-physical-delete',
    technique: '動的算出キーでの bind 呼び出し（F26）',
    filePath: DB_FILE,
    beforeStatus: 'open',
    expectedBeforeRules: [],
    expectedAfterRule: 'no-restricted-syntax',
    code: "const join = <A extends string, B extends string>(parts: { readonly a: A; readonly b: B }): `${A}${B}` => `${parts.a}${parts.b}`;\nexport const run = (input: { readonly database: { readonly execute: (a: string, b: string) => unknown } }): unknown => {\n  const k = join({ a: 'bi', b: 'nd' });\n  const make = (): ((arg: string) => unknown) => input.database.execute[k](null, 'SELECT 1');\n  const bound = make[k](null);\n  return bound()('DELETE FROM invoices');\n};\n",
  },
  {
    name: 'candidate-ban-2-computed-concat-delete',
    candidate: '禁止候補 2: 動的キーメソッド呼び出し (app-no-dynamic-method-call)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.dynamicMethodCall,
    guardedRule: '@keel/no-physical-delete',
    technique: '変数を含む文字列連結キーでの delete 呼び出し',
    filePath: DB_FILE,
    beforeStatus: 'open',
    expectedBeforeRules: [],
    expectedAfterRule: 'no-restricted-syntax',
    code: "export const run = (input: { readonly database: { readonly delete: (table: string) => unknown }; readonly table: string }): unknown => {\n  const prefix = 'del';\n  return input.database[prefix + 'ete'](input.table);\n};\n",
  },
  {
    name: 'candidate-ban-2-computed-template-expr-delete',
    candidate: '禁止候補 2: 動的キーメソッド呼び出し (app-no-dynamic-method-call)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.dynamicMethodCall,
    guardedRule: '@keel/no-physical-delete',
    technique: '式入りテンプレート文字列キーでの delete 呼び出し',
    filePath: DB_FILE,
    beforeStatus: 'open',
    expectedBeforeRules: [],
    expectedAfterRule: 'no-restricted-syntax',
    code: "export const run = (input: { readonly database: { readonly delete: (table: string) => unknown }; readonly table: string }): unknown => {\n  const suffix = 'ete';\n  return input.database[`del${suffix}`](input.table);\n};\n",
  },
  {
    name: 'candidate-ban-2-computed-var-raw-db',
    candidate: '禁止候補 2: 動的キーメソッド呼び出し (app-no-dynamic-method-call)',
    messageFragment: CANDIDATE_BAN_FRAGMENTS.dynamicMethodCall,
    guardedRule: '@keel/no-raw-db',
    technique: '変数キーでの db[k]() 呼び出し（導入前から @keel/no-raw-db で検出）',
    filePath: DB_FILE,
    beforeStatus: 'closed',
    expectedBeforeRules: ['@keel/no-raw-db'],
    expectedAfterRule: 'no-restricted-syntax',
    code: "const joinKey = (parts: { readonly a: 'sel'; readonly b: 'ect' }): 'select' => `${parts.a}${parts.b}`;\nexport const run = (db: { readonly select: () => unknown }): unknown => {\n  const k = joinKey({ a: 'sel', b: 'ect' });\n  return db[k]();\n};\n",
  },
] as const;
