# keel Review 観点カタログ

全 PR で同じ ID を使って指摘するための一覧。各項目は「何を疑うか」「なぜ壊れるか」「どこへラチェットするか」を持つ。

- 「ラチェット候補」は出発点である。レビュー時点の Lint・型設定を読み、既に機械強制されている項目は抜け道の有無だけを確認する（`SKILL.md` Step 2）。
- 機械強制が完了した項目は、このファイルから削除する。

## TS — 型安全の抜け穴

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TS-01 | `any` の流入（明示、`JSON.parse`、`Response.json()`、`catch (e)`、型定義の無い依存、`Function`、`any[]` の rest 引数） | `any` は接触した値すべての検査を止める | `no-explicit-any` と `no-unsafe-*` 系（型検査つき Lint）。境界は `unknown` で受けて zod で parse |
| TS-02 | `as` / `!` / `<T>x` / `as unknown as T` | コンパイラの判断を人間の主張で上書きする | `consistent-type-assertions`（never）、`no-non-null-assertion` |
| TS-03 | `@ts-ignore` / `@ts-expect-error` / `eslint-disable` | 機械強制そのものを局所的に無効化する | `ban-ts-comment`、`eslint-comments/no-use`、`reportUnusedDisableDirectives` |
| TS-04 | 戻り値にしか現れない型引数（`const get = <T>(k: string): T`） | 呼び出し側が型を自由に決められる、見た目が安全なキャスト | `no-unnecessary-type-parameters`。スキーマを引数に取り `z.infer` で返す |
| TS-05 | 手書きの型ガード `(x): x is T` と `asserts x is T` | 本体の検査内容と型の主張が一致している保証が無い | zod スキーマの `safeParse` に寄せる。新ルール候補：`@keel/no-handwritten-type-guards` |
| TS-06 | プリミティブの取り違え（`TenantId` と `RecordId`、税抜と税込、件数とページ番号がどれも `string` / `number`） | 構造的型付けでは形が同じなら代入できる | zod `.brand()` による Newtype。`*.type.ts` のプリミティブ禁止セレクタを引数・戻り値へ拡張 |
| TS-07 | ブランド型の偽造（parse 関数を通らずにブランド値が作られる経路） | ブランドは「検証済み」の証明。経路が 1 つでないと証明にならない | ブランドを発行するのは `parseXxx` のみ。スキーマの直接 export を絞る |
| TS-08 | 余剰プロパティ検査のすり抜け（一度変数に入れたオブジェクト、スプレッド、`Object.assign`） | オブジェクトリテラルを直接渡したときしか余剰プロパティは検査されない | 入力は zod の `.strict()` で parse。更新値は許可キーを型で列挙 |
| TS-09 | オプショナルの乱用（`a?: X; b?: Y` の組で状態を表す、`Partial<T>` を更新型に使う） | 「両方ある」「両方ない」という不正な組が表現できる。`Partial` は空オブジェクトを許す | `kind` を持つ判別可能ユニオン。`exactOptionalPropertyTypes` の有効化を検討 |
| TS-10 | 網羅性検査の無い分岐（`switch` の `default` で握る、`if / else if` の連鎖、`Record<string, T>` での引き当て） | ユニオンに要素を足しても、足し忘れがコンパイルエラーにならない | `switch-exhaustiveness-check`、`Record<Union, T>` と `satisfies` |
| TS-11 | 緩い索引（`Record<string, T>`、インデックスシグネチャ、`Object.keys` / `entries` の結果をキー型として扱う） | 存在しないキーが `T` として読める。`Object.keys` は `string[]` | `noUncheckedIndexedAccess` の維持、`noPropertyAccessFromIndexSignature`、`Map` か判別可能ユニオン |
| TS-12 | `readonly` の欠落（プロパティ、配列引数、`as const` の無い定数表） | 受け取った側が書き換えられる。リテラル型が `string` に広がる | `functional/prefer-readonly-type` / `prefer-immutable-types`、`functional/immutable-data` |
| TS-13 | 真偽値引数・位置で意味が決まる同型の引数（`f(id, true, false)`、`f(from, to)`） | 順序を入れ替えても型が通る | オブジェクト引数とブランド型。新ルール候補：`@keel/no-boolean-positional-params` |
| TS-14 | `enum` / `namespace` / 宣言マージ / `declare global` / オーバーロード | 実行時コードの生成、グローバル汚染、実装と宣言の不一致 | `no-restricted-syntax`（`TSEnumDeclaration`、`TSModuleDeclaration`）。リテラルユニオンを使う |
| TS-15 | 型注釈による拡大（`const x: Wide = {...}` で狭い情報を捨てる）と、推論任せの公開 API 戻り値 | 前者はリテラル情報を失い、後者は実装変更が公開型の変更になる | `satisfies`、公開関数に `explicit-module-boundary-types` |
| TS-16 | 型と実行時スキーマの二重定義（手書きの `type` と別に zod スキーマがある） | 片方だけ更新される | 型は `z.infer` を唯一の源にする |
| TS-17 | メソッド記法のプロパティ（`{ f(x: T): void }`） | メソッド記法は引数が双変で検査される | `method-signature-style`（property） |
| TS-18 | `{}` / `object` / `Object` / 空のインターフェース、`unknown` を絞らないままの受け渡し | ほぼ全ての値を受け入れる型である | `no-empty-object-type`、`no-wrapper-object-types` |

## ERR — 失敗の扱い

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| ERR-01 | `throw` / `try` / `Promise.reject` / reject する Promise をそのまま返す関数 | 失敗が型に現れず、呼び出し側が処理を強制されない | `functional/no-throw-statements` ほか。非同期は `ResultAsync` |
| ERR-02 | 失敗の握りつぶし（`unwrapOr(既定値)`、`orElse(() => ok(...))`、`match` の err 側が空、`.catch(() => undefined)`） | 失敗が正常値に化けて下流へ進む | 新ルール候補：`@keel/no-swallowed-result`。既定値が仕様なら名前付き関数にしてテストで固定 |
| ERR-03 | 使われない `Result` / 待たれない Promise | 失敗が誰にも届かない | `no-floating-promises`、`neverthrow/must-use-result` 相当（型検査つき Lint） |
| ERR-04 | エラー型が `string` / `Error` / `unknown`、または `kind` の無いオブジェクト | 呼び出し側が失敗の種類で分岐できない | `AppError` の判別可能ユニオンに限定。`Result<T, E>` の `E` を型で制約 |
| ERR-05 | `fromPromise` / `fromThrowable` のエラー写像がキャスト（`(e) => e as DbError`） | 例外の実体は何でもあり得る | 写像は zod で parse し、失敗時は `Internal` に落とす |
| ERR-06 | `Internal.cause` や DB エラーの内容が HTTP 応答・UI・ログへそのまま出る | 内部構造の漏洩 | `toHttpResponse` を唯一の出口にし、応答型から `cause` を型で除く |
| ERR-07 | `Result` の合成に `safeTry` / ジェネレータ / `isOk()` で分岐して `.value` を読む手続き的記述 | keel は `andThen` / `map` / `match` に統一している | 既存の `no-restricted-syntax` / `no-restricted-imports`。`isOk` / `isErr` の禁止を検討 |
| ERR-08 | エラーの過大な合成（常に `AppError` 全体を返す） | 起こり得ない失敗の処理を呼び出し側に強いる。起こり得る失敗が読み取れない | 戻り値の `E` は実際に起こる `kind` のユニオンに絞る |

## FN — 関数型・値ベース設計

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| FN-01 | `class` / `this` / プロトタイプ操作 | 値とふるまいを分離する方針に反する | `functional/no-classes`、`functional/no-this-expressions` |
| FN-02 | 可変状態（`let`、`push` / `splice` / `sort` の破壊的操作、引数の書き換え、モジュールレベルの可変変数） | 呼び出し順で結果が変わる。並列実行で競合する | `functional/no-let`、`functional/immutable-data`、`prefer-const` |
| FN-03 | 隠れた入力（`Date.now()`、`new Date()`、`Math.random()`、`process.env`、`process.cwd()` をロジック内で読む） | 決定的でなくなり、テストがモック頼みになる | 引数で受け取る。新ルール候補：`@keel/no-ambient-inputs`（エントリポイント以外で禁止） |
| FN-04 | 副作用と計算の混在（I/O を行う関数の中に判定ロジックがある） | ロジックを I/O なしでテストできない | 純粋関数へ切り出し、I/O は端へ寄せる。`dependency-cruiser` で層を固定 |
| FN-05 | `*.type.ts` 以外での型定義、`*.type.ts` 内の関数、`toXxx` 命名 | keel の配置・命名規約 | `@keel/types-in-type-files`、`@keel/no-functions-in-type-files`、`@keel/no-to-prefix-functions` |
| FN-06 | 生成関数の命名と責務（`newXxx` が検証する、`parseXxx` が検証しない） | 名前から失敗可能性が読めない | `parseXxx` は `Result` を返す、`newXxx` は失敗しない、を型で揃える。新ルール候補：`@keel/parse-returns-result` |
| FN-07 | default export、`index.ts` 内の実装、循環 import | 公開面が曖昧になる | `no-default-export`、`dependency-cruiser` の `no-circular` |

## DOM — keel の B2B 不変条件

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| DOM-01 | テナント分離の迂回（生 `db`、`scopedRepo` を通らない条件、`where` で `tenantId` が上書き・欠落できる API、結合先テーブルの `tenantId` 未検査） | 他テナントのデータが読める・書ける | `@keel/no-raw-db`。`scopedRepo` の型で `tenantId` を呼び出し側から指定不可にする。越境の自動テスト |
| DOM-02 | 物理削除、`deletedAt` を見ない読み取り | 論理削除の前提が崩れる | `@keel/no-physical-delete`。読み取りは `scopedRepo` が常に除外 |
| DOM-03 | `version` を伴わない更新、`expectedVersion` が省略可能 | 後勝ちで上書きされる | `update` の引数で必須化。`Aborted` を返すテスト |
| DOM-04 | 金額の `number` 演算、四捨五入・切上げ、浮動小数の税率計算、負数・`NaN`・安全整数超過 | 請求額が 1 円ずれる | `Money` ブランドと `calcTax`。新ルール候補：`@keel/no-raw-money-arithmetic`。`fast-check` による性質テスト |
| DOM-05 | タイムゾーンなし `timestamp`、`Date` の生整形、ローカル時刻依存 | 実行環境で日付がずれる | `@keel/no-naive-timestamp`、`@keel/no-raw-date-format`、`<DateTime>` |
| DOM-06 | 無制限の一覧取得、ページサイズの上限なし、既定 20 件以外 | 全件取得による負荷、案件ごとの差異 | `PaginationSchema` を必須引数にし、`findMany` の型で強制 |
| DOM-07 | 認可（ロール）の検査位置がハンドラごとに異なる、`Role` が `string` | BFLA。検査漏れが型で見つからない | `requireRole` と `Role` ブランド。ルートの `allowedRoles` と API を Feature Map で突合 |

## UI — `@keel/ui` と画面コード

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| UI-01 | 操作可能部品の `testId` が省略可能・動的生成・`string` 型 | Feature Map と E2E が部品を特定できない | `TestId` ブランドの必須 prop、`@keel/static-testid` |
| UI-02 | 生の `<button>` / `<input>` / `<select>` / `<textarea>` | 共通部品の保証（ラベル関連付け、エラー表示）を迂回する | `@keel/no-raw-form-elements` |
| UI-03 | ラベルと入力の関連付け欠落、エラーの `aria-describedby` / `aria-invalid` 欠落、モーダルのフォーカス管理欠落 | 支援技術で操作できない。E2E が役割で要素を取れない | 部品の型で `label` を必須化。Testing Library の役割ベース検証 |
| UI-04 | 状態を表す真偽値 prop の組（`isLoading` と `isError` と `data`） | 不正な組が表現できる | 判別可能ユニオンの prop |
| UI-05 | 派生状態を `useEffect` で同期、`key` に配列の添字、レンダー中の副作用 | 表示のずれ、再マウント時の状態混線 | `react-hooks` 系ルール、`no-array-index-key` |
| UI-06 | `staticData` の欠落・非リテラル | Feature Map を静的抽出できない | `@keel/static-route-metadata`、`KeelRouteStaticData` 型 |
| UI-07 | API エラーを部品ごとに独自解釈 | エラー表示が画面ごとに変わる | `parseApiError` と `useAppMutation` に集約 |

## CLI — `packages/cli`

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| CLI-01 | LLM・ネットワーク越しの判断の呼び出し | CLI は決定的でなければならない | `dependency-cruiser` で該当 SDK への依存を禁止 |
| CLI-02 | `--json` 時の標準出力に JSON 以外が混ざる（ヘッダ、進捗、子プロセスの出力、警告） | `JSON.parse` / `jq` が失敗する | 出力を 1 関数に集約。`JSON.parse(stdout)` が通ることを全コマンドでテスト |
| CLI-03 | 出力が非決定的（キー順、配列順がファイル列挙順・`Map` 挿入順に依存、絶対パス、時刻） | 同じ入力で差分が出る | 出力前にソート。スナップショットテストを 2 回実行で比較 |
| CLI-04 | 終了コードと JSON の結果の不一致、失敗時に標準出力が空 | CI と Agent が成否を誤認する | 結果型から終了コードを導出する関数を 1 つにする |
| CLI-05 | 子プロセス実行でのシェル文字列連結、`cwd` / 環境変数の暗黙継承 | インジェクション、環境依存 | 引数配列で実行。runner の型で文字列コマンドを受け付けない |
| CLI-06 | AST 抽出が構文の一部の書き方にしか対応していない（別名 import、再 export、変数経由の値を無言で読み飛ばす） | 地図から機能が黙って抜ける | 読めない形は `Result` の err として報告。対応する書き方を Lint で静的リテラルに限定 |

## LINT — `packages/eslint-plugin` と設定

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| LINT-01 | `RuleTester` の `valid` / `invalid` の片方が無い、または自明な 1 例のみ | 誤検知・見逃しが固定されない | TDD 必須。ルール雛形（`keel rule new`）に両方を含める |
| LINT-02 | 見逃し経路（別名 import、名前空間 import、再 export、分割代入、計算プロパティ `db['delete']`、スプレッド、変数への代入後の呼び出し、`.call` / `.apply`） | Agent は禁止された書き方の隣を通る | 各経路を `invalid` に入れる。型情報で解決できる場合は型検査つきルール |
| LINT-03 | 誤検知（同名の無関係な識別子、テストコード、型位置での使用） | 誤検知は `eslint-disable` を呼び、ルール全体が死ぬ | `valid` に入れる |
| LINT-04 | エラーメッセージが「何がだめか」だけで「代わりに何を書くか」が無い | Agent が修正方法を推測する | メッセージに代替 API 名を含めることをテストで確認 |
| LINT-05 | 危険な自動修正（意味が変わる `fix`） | `--fix` で静かに挙動が変わる | 意味が変わるものは `suggest` にする |
| LINT-06 | ルールがプリセット（`recommended` / `strict`）とルート設定に載っていない | 作っただけで効いていない | 全ルールがプリセットに含まれることのテスト |
| LINT-07 | 設定の緩和（ルールの off、`ignores` / テスト用 override の拡大、`files` glob の漏れ：`.tsx` / `.mts` / `.cts`） | レールに穴が開く | プリセットのスナップショットテスト。緩和は PR 本文に理由を要求 |
| LINT-08 | ルールのオプションで無効化同然にできる（`allow` に任意の文字列） | 設定ひとつで形骸化する | オプションの型を絞る。既定値をテストで固定 |

## TEST — テスト

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TEST-01 | 実装と同時に追加されたはずのテストが無い、正常系のみ | 仕様が固定されていない | カバレッジ閾値、`Result` の err 分岐ごとのテスト |
| TEST-02 | 外部依存以外のモック（自作モジュール、`scopedRepo`、時刻以外の内部関数） | モックの挙動をテストしているだけになる | 実 DB・実ブラウザで検証。モック対象を外部依存に限定 |
| TEST-03 | 弱い検証（`toBeTruthy`、`toBeDefined`、`isOk()` だけ見て値を見ない、err の `kind` を見ない） | 誤った値でも通る | 値まで比較。新ルール候補：`@keel/no-weak-result-assertion` |
| TEST-04 | テスト内の `as` / `any` / `!` で型を曲げて入力を作る | 本番では作れない値をテストしている | テスト用の値も `parseXxx` 経由で作る。テスト用 override を増やさない |
| TEST-05 | 境界値の欠落（0、負数、空配列、上限、`NaN`、重複、同時更新、他テナント） | B2B の不具合はほぼ境界で起きる | `fast-check` の性質テスト、越境テストの共通フィクスチャ |
| TEST-06 | 実装の写し（期待値を実装と同じ式で計算している） | 実装が誤っていても通る | 期待値はリテラルで書く |
| TEST-07 | 順序依存・共有状態・実時間待ち | 不安定なテストは無視される | テストごとに状態を作る。時刻は引数で渡す |

## PKG — パッケージ境界と依存

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PKG-01 | 意図しない公開（`index.ts` からの内部型・スキーマの再 export、`export *`） | 利用側が内部に依存し、変更できなくなる | 明示的な名前付き export。公開面のスナップショットテスト |
| PKG-02 | `exports` / サブパスの不整合（型と実体のパスずれ、ブラウザ向けサブパスに Node 専用依存が混入） | 利用側でビルドが壊れる、バンドルにサーバコードが入る | `publint` / `attw`、`dependency-cruiser` でサブパスごとの依存を制限 |
| PKG-03 | 依存の種別誤り（`dependencies` / `peerDependencies` / `devDependencies`）、バージョンの重複 | 利用側で二重インスタンス（`zod`・`react`・`neverthrow` の `instanceof` や Context が食い違う） | `peerDependencies` 化、`pnpm dedupe --check` |
| PKG-04 | Node 26 / pnpm 12 以外を前提とする記述、`engines` との不一致 | ローカル・CI・本番で挙動が分かれる | `engines` と `flake.nix` の一致を検査 |
| PKG-05 | 依存の追加で、既存の固定スタックと役割が重なる | 「A 案と B 案どっち」を再び生む | 追加理由を PR 本文に要求。`dependency-cruiser` の許可リスト |

## PR — PR の形と Non-Goals

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PR-01 | 変更ファイルが 6 以上で、分割できない理由が「メモ」に無い | 人間が読み切れない | `create-pr` スキル。CI でファイル数を検査 |
| PR-02 | 複数の変更意図（機能追加と整形、機能追加と設定変更） | 戻すときに巻き添えが出る | タイトルを 1 文で言えるかで判定 |
| PR-03 | `pnpm-lock.yaml` がコード変更と同居、ロックファイル PR に想定外の差分 | 差分の検証ができない | ロックファイルは独立 PR |
| PR-04 | Description が 6 項目テンプレートに沿っていない、「テストで確かめたこと」が空、Stacked PR の base 記載なし | 検証の証跡が無い | `create-pr` スキル。本文の見出しを CI で検査 |
| PR-05 | Non-Goals の復活（`spec.yaml`、RLS、Amplify、自前 Dispatcher、Merge Queue） | 決定済みの判断を覆す | 該当ファイル名・依存名を `dependency-cruiser` / `ls-lint` で禁止 |
| PR-06 | コード内コメント、手書きの仕様書・設計メモの追加 | 腐るドキュメントになる | `@keel/no-comments`。`docs/` への追加は `blueprint` のみ |
| PR-07 | スタックの順序の誤り（上位 PR の型・関数を下位 PR が参照、この PR 単体で型検査が通らない） | 下から順にマージできない | PR ごとに base 上で `pnpm typecheck` |
