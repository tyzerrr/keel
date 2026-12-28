# keel Review 観点カタログ

全 PR で共通の観点 ID を使ってレビュー指摘を行うための一覧。各項目は「何を疑うか」「なぜ壊れるか」「どこへラチェットするか」を定義している。

- 「ラチェット候補」は検討の出発点である。レビュー時点の Lint・型設定を確認し、既に機械強制されている項目については抜け道の有無だけを確認する（`SKILL.md` Step 2）。
- 機械強制が完全に完了した項目は、このファイルから削除する。

## TS — 型安全の抜け穴

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TS-01 | `any` の混入（明示的な `any`、`JSON.parse`、`Response.json()`、`catch (e)`、型定義のない外部パッケージ、`Function` 型、`any[]` の rest 引数） | `any` が伝播し、関わる値すべての型チェックが無効化される | `no-explicit-any` と `no-unsafe-*` 系ルール（型情報を使う Lint）。外部境界は `unknown` で受けて Zod でパースする |
| TS-02 | `as` / `!` / `<T>x` / `as unknown as T` | コンパイラの型チェックを人間側の思い込みで強制上書きしてしまう | `consistent-type-assertions`（`never`）、`no-non-null-assertion` |
| TS-03 | `@ts-ignore` / `@ts-expect-error` / `eslint-disable` | 機械的な強制そのものを局所的に無効化してしまう | `ban-ts-comment`、`eslint-comments/no-use`、`reportUnusedDisableDirectives` |
| TS-04 | 戻り値にしか現れない型パラメータ（`const get = <T>(k: string): T`） | 呼び出し側が任意の型を指定でき、実質的に隠れた `as` キャストになる | `no-unnecessary-type-parameters`。Zod スキーマを引数に取り `z.infer` の型を返す |
| TS-06 | プリミティブ型の取り違え（`TenantId` と `RecordId`、税抜金額と税込金額、件数とページ番号などがすべて素の `string` / `number`） | 構造的型付けのため、同じプリミティブ型同士は取り違えてもコンパイルが通ってしまう | Zod の `.brand()` による Branded Type（Newtype）。`*.type.ts` の生プリミティブ禁止セレクタを引数・戻り値へ拡張 |
| TS-07 | Branded Type の不正生成（パース関数を通さずにブランド付きの値が作られる経路） | ブランドは「バリデーション済み」の証明であり、生成経路が複数あると証明にならない | ブランド付きの値を生成する入口を `parseXxx` のみに絞り、内部スキーマの直接 export を控える |
| TS-08 | 余剰プロパティチェックのすり抜け（一度変数に入れたオブジェクト、スプレッド構文、`Object.assign`） | TypeScript の余剰プロパティチェックはオブジェクトリテラルを直接渡したときにしか効かず、想定外のフィールドが混入する | 外部入力は Zod の `.strict()` でパースし、更新用の値は許可するキーを型で明示的に列挙する |
| TS-09 | オプショナルプロパティの乱用（`a?: X; b?: Y` の組で状態を表す、更新用の型に `Partial<T>` を使う） | 「両方ある」「両方ない」といった不正な状態の組を表現できてしまう。`Partial<T>` は空オブジェクト `{}` も許容する | `kind` を持つ判別可能なユニオン型（Discriminated Union）にする。`exactOptionalPropertyTypes` の有効化を検討 |
| TS-10 | 網羅性チェックのない分岐（`switch` の `default` で吸収する、`if / else if` の連鎖、`Record<string, T>` での参照） | ユニオン型に新しいケースを追加した際、分岐の追加漏れがコンパイルエラーにならない | `switch-exhaustiveness-check`、`Record<Union, T>` と `satisfies` の併用 |
| TS-11 | 緩いインデックスアクセス（`Record<string, T>`、インデックスシグネチャ、`Object.keys` / `Object.entries` の戻り値をそのままキー型として扱う） | 存在しないキーへのアクセス結果が `T` 扱いになり `undefined` を見落とす（`Object.keys` の戻り値は `string[]`） | `noUncheckedIndexedAccess` の維持、`noPropertyAccessFromIndexSignature`、`Map` または判別可能なユニオン型の利用 |
| TS-12 | `readonly` の欠落（オブジェクトのプロパティ、配列引数、`as const` のない定数定義） | 受け取った側で破壊的変更が可能になり、リテラル型も `string` などに拡大（widening）してしまう | `functional/prefer-readonly-type` / `prefer-immutable-types`、`functional/immutable-data` |
| TS-13 | boolean フラグ引数や、位置だけで意味が決まる同型の複数引数（`f(id, true, false)`、`f(from, to)`） | 呼び出し側で引数の順番を入れ替えても型エラーにならない | 名前付きオブジェクト引数と Branded Type にする。新ルール候補：`@keel/no-boolean-positional-params` |
| TS-15 | 型注釈による意図しない型の拡大（`const x: Wide = {...}` で狭い型情報を潰す）と、型推論任せの公開 API 戻り値 | 前者はリテラル型情報が失われ、後者は内部実装の変更が意図せず公開 API の型変更に直結する | 前者には `satisfies` を使い、公開関数には `explicit-module-boundary-types` で戻り値型を明記する |
| TS-16 | 型とランタイムスキーマの二重定義（手書きの `type` と Zod スキーマが別々に存在する） | 片方だけ更新されて型と実行時バリデーションが乖離する | 型定義は Zod スキーマからの `z.infer` に一本化する |

## ERR — エラーハンドリング

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| ERR-01 | `throw` / `try` / `Promise.reject` / reject し得る生 `Promise` をそのまま返す関数 | 失敗の可能性が戻り値の型に現れず、呼び出し側にエラーハンドリングを強制できない | `functional/no-throw-statements` ほか。非同期処理は `ResultAsync` に統一する |
| ERR-02 | エラーの握りつぶし（安易な `unwrapOr(デフォルト値)`、`orElse(() => ok(...))`、`match` の err 側が空実装、`.catch(() => undefined)`） | 本来異常であるはずの失敗が正常値に化けたまま後続処理へ進んでしまう | `@keel/no-swallowed-result`（`unwrapOr`・silent / identity `orElse`（point-free の `orElse(ok)` を含む）・空 / 恒等 `match`・`isOk()` / `isErr()` の恒等三項・空 `.catch` を検出済み）。恒等関数を変数に入れてから渡す形など、データフローを追わないと分からない握りつぶしは検出できないため、引き続きレビューで確認する。フォールバック値が業務仕様なら名前付き関数に切り出してテストで固定する |
| ERR-03 | 戻り値の `Result` の放置 / `await` されない `Promise` | 発生したエラーが誰にも検知されず黙殺される | `no-floating-promises`、`neverthrow/must-use-result` 相当（型情報を使う Lint） |
| ERR-04 | エラー型が素の `string` / `Error` / `unknown`、または判別用の `kind` を持たないオブジェクト | 呼び出し側がエラー種別ごとに型安全に分岐できない | `AppError` の判別可能なユニオン型に限定し、`Result<T, E>` の `E` を型で制約する |
| ERR-05 | `fromPromise` / `fromThrowable` のエラー変換での型キャスト（`(e) => e as DbError`） | 実行時に捕捉される例外の実体は任意の値（`unknown`）であり、想定外の値が来ると壊れる | エラー変換時は Zod でパースし、想定外の形式なら `Internal` エラーへ落とす |
| ERR-06 | `Internal.cause` や DB の生エラー内容が HTTP レスポンス・UI・外部ログへそのまま露出している | テーブル構造やスタックトレースなどの内部情報が外部へ漏洩する | HTTP レスポンス変換の出口を `toHttpResponse` に一本化し、レスポンス型から `cause` を型レベルで除外する |
| ERR-07 | `Result` の合成で `safeTry` / ジェネレータを使う、または `isOk()` で分岐して `.value` を直接読む手続き的な記述 | `keel` では `andThen` / `map` / `match` によるパイプライン記述に統一している | 既存の `no-restricted-syntax` / `no-restricted-imports`。`isOk` / `isErr` の直接使用禁止を検討 |
| ERR-08 | エラー型の過剰な拡大（どの関数でも常に `AppError` 全体を返す） | 起こり得ないエラーケースの処理まで呼び出し側に強いり、実際に発生し得る失敗が型から読み取れなくなる | 戻り値の `E` は、その関数で実際に発生し得る `kind` だけのユニオン型に絞る |

## FN — 関数型・値ベース設計

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| FN-01 | `class` / `this` / プロトタイプ操作 | データ（値）と振る舞い（関数）を分離する設計方針に反する | `functional/no-classes`、`functional/no-this-expressions` |
| FN-02 | ミュータブルな状態（`let`、`push` / `splice` / `sort` などの破壊的操作、引数の書き換え、モジュールスコープの可変変数） | 呼び出し順序で結果が変わり、並列実行時の競合バグを招く | `functional/no-let`、`functional/immutable-data`、`prefer-const` |
| FN-03 | 暗黙の外部入力（`Date.now()`、`new Date()`、`Math.random()`、`process.env`、`process.cwd()` をロジック内で直接参照する） | 関数の出力が決定的（deterministic）でなくなり、テストがモック頼みになる | 引数として外部から渡す。新ルール候補：`@keel/no-ambient-inputs`（エントリポイント以外で禁止） |
| FN-04 | 副作用と純粋な計算の混在（I/O を行う関数の中に業務判定ロジックが埋め込まれている） | I/O を伴わずに業務ロジック単体をテストできない | 判定ロジックを純粋関数へ切り出し、I/O は境界層へ寄せる。`dependency-cruiser` に加え、`@keel/api-directory-structure`・`@keel/web-directory-structure`・`@keel/no-orm-name-in-db-repository` でレイヤー配置と ORM 境界を機械強制 |
| FN-05 | `*.type.ts` 以外での型定義、`*.type.ts` 内での関数実装、`toXxx` 命名の関数 | `keel` のファイル分割・命名規約への違反 | `@keel/types-in-type-files`、`@keel/no-functions-in-type-files`、`@keel/no-to-prefix-functions` |
| FN-06 | コンストラクタ関数の命名と責務の不一致（`newXxx` 内でバリデーションする、`parseXxx` が無検証で値を返す） | 関数名から「失敗し得るかどうか」を判別できなくなる | 検証を伴う `parseXxx` は `Result` を返し、失敗しない生成のみ `newXxx` とする。新ルール候補：`@keel/parse-returns-result` |
| FN-07 | `default export`、`index.ts` 内への実装直書き、循環 import | パッケージの公開 API 境界が曖昧になり、初期化順序バグの原因にもなる | `@keel/no-default-export`、`dependency-cruiser` の `no-circular` |

## DOM — keel の B2B 不変条件

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| DOM-01 | テナント分離の迂回（生 `db` の直接利用、`scopedRepo` を通らないクエリ、`where` 条件で `tenantId` を上書き・省略できる API、JOIN 先テーブルの `tenantId` 未検証） | 他テナントのデータを閲覧・改ざんできる重大事故（IDOR）につながる | `@keel/no-raw-db`（`db(ctx)` リゾルバ呼び出し経由の生メソッド呼び出し、および `apps/api/src/usecase/` での `KeelDatabaseClient` / `KeelDatabaseResolver` / `ScopedRepoDb` / `ScopedRepoTransaction` import・型参照禁止を含む）。`scopedRepo` の型で呼び出し側から `tenantId` を上書き不可にする。テナント越境の自動テスト |
| DOM-02 | 物理削除（`DELETE`）、または `deletedAt` をフィルタしない読み取り | 論理削除を前提とする監査・復元・整合性が崩れる | `@keel/no-physical-delete`。読み取り時は `scopedRepo` で論理削除済みレコードを常に除外する |
| DOM-03 | `version` チェックを伴わない更新、`expectedVersion` 引数が省略可能 | 同時編集時に後から保存した内容で静かに上書き（ロストアップデート）される | `update` の型引数で `expectedVersion` を必須化。競合時に `Aborted` を返すテスト |
| DOM-04 | 金額の生 `number` 演算、四捨五入・切り上げ、浮動小数点数による税率計算、負数・`NaN`・`MAX_SAFE_INTEGER` 超過 | 請求金額や消費税額に 1 円単位の誤差が生じる | `Money` ブランド型と `calcTax` ユーティリティ。新ルール候補：`@keel/no-raw-money-arithmetic`。`fast-check` による Property-Based Test |
| DOM-05 | タイムゾーンなしの `timestamp` カラム、生 `Date` メソッドでの文字列整形、実行環境のローカルタイムゾーンへの依存 | サーバー・CI・ブラウザのタイムゾーン差で日付がずれる | `@keel/no-naive-timestamp`、`@keel/no-raw-date-format`、`<DateTime>` コンポーネント |
| DOM-06 | 件数無制限の一覧取得、ページサイズの上限未設定、デフォルト 20 件以外の独自設定 | 大量レコードの全件取得による DB・メモリ負荷、および案件ごとの仕様ブレが生じる | `scopedRepo` の `findPage`（`pagination` 必須）と `findAllBounded`（`max` 必須、超過時は `FailedPrecondition`）の型で強制済み。`max` に業務上の根拠がない過大な値を渡していないかをレビューで確認する |
| DOM-07 | ロール認可チェックの位置がハンドラごとにバラバラ、`Role` が素の `string` 型 | 認可漏れ（BFLA）が起きても型チェックで検出できない | `requireRole` ミドルウェアと `Role` ブランド型。ルートの `allowedRoles` と API 側の認可定義を Feature Map で突合する |
| DOM-08 | 書き込み系 API（`POST` / `PUT` / `PATCH` / `DELETE`）に `requireIdempotency()` が欠落している、または認証ガードより前に配置している | 二重クリックやネットワーク再送で重複登録・二重更新が発生し、認証前の 400 で情報漏洩も起きる | `@keel/require-idempotency-key`（`recommended`）・`@keel/static-api-route`・`@keel/require-idempotency-unique-index`（`recommended`）・`@keel/require-idempotency-store-in-app`（`strict`）・`@keel/require-idempotency-header-in-mutating-fetch`（`recommended`）・`@keel/require-idempotency-key-in-app-mutation`（`recommended`、Web `useAppMutation` の `idempotencyKey` 伝播必須化）で機械強制済み。`@hono/zod-openapi` のローカル再 export 経由をレビューで確認する |
| DOM-09 | 複数リポジトリへの書き込みや `lockById` を `readWriteTransaction` 外で実行している、`readOnlyTransaction` 内で書き込み / `lockById` を行っている、トランザクションをネストしている、または `readOnlyTransaction(ctx, (txCtx) => ...)` / `readWriteTransaction(ctx, (txCtx) => ...)` 内で外側の `ctx` を参照している | 途中の失敗で部分コミットが残り、`lockById` の行ロックが即時解放され、外側 `ctx` 経由のクエリはトランザクション外のプール接続で実行されロールバックされない | `@keel/require-transaction-for-multi-write`（`recommended`）・`@keel/no-cloned-tx-context`（`recommended`）・`@keel/no-transaction-outside-usecase`（`recommended`）・`@keel/require-keel-database-client-in-repository`（`recommended`）・`@keel/no-duplicate-keel-database`（`recommended`）・`@keel/require-read-transaction-for-paginated-read`（`recommended`）・`@keel/no-parallel-queries-in-transaction`（`recommended`、TX 内 `ResultAsync.combine` / `Promise.all` 等を禁止）で機械強制済み。別ファイルヘルパー経由の外側 `ctx` 捕捉や別名リポジトリ経由のページネーション読み取りは引き続きレビューで確認する |

## UI — `@keel/ui` と画面コード

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| UI-01 | 操作可能な UI コンポーネントの `testId` が省略可能・動的文字列生成・素の `string` 型 | Feature Map の静的抽出と E2E テストでの要素特定ができなくなる | `TestId` ブランド型の必須 prop 化、`@keel/static-testid` |
| UI-02 | 生の HTML フォーム要素（`<button>` / `<input>` / `<select>` / `<textarea>`）の直接使用 | `@keel/ui` 共通コンポーネントが担保するラベル関連付け・エラー表示・`testId` 必須化を迂回してしまう | `@keel/no-raw-form-elements` |
| UI-03 | `<label>` と入力要素の関連付け欠落、エラー時の `aria-describedby` / `aria-invalid` 欠落、モーダルのフォーカス管理欠落 | スクリーンリーダー等の支援技術で操作できず、E2E テストでも `getByRole`（ロール指定）で要素を取得できない | コンポーネントの型で `label` を必須化する。Testing Library の `getByRole` ベースで検証する |
| UI-04 | 非同期状態などを複数の boolean prop の組み合わせ（`isLoading`・`isError`・`data`）で表現している | 「ロード中かつエラー」などの矛盾した状態の組み合わせを表現できてしまう | 判別可能なユニオン型の prop で状態を表現する |
| UI-05 | 派生状態の `useEffect` による同期、リストの `key` への配列 `index` 指定、レンダリング中の副作用 | 再レンダリング時の表示ズレや、要素並び替え・再マウント時の状態混線が起きる | `react-hooks` 系ルール、`no-array-index-key` |
| UI-06 | ルート定義での `staticData` の欠落、または変数・関数呼び出しなどの非リテラル指定 | AST 静的解析で Feature Map を自動抽出できなくなる | `@keel/static-route-metadata`、`KeelRouteStaticData` 型 |
| UI-07 | API エラーレスポンスを各画面・各コンポーネントで独自にパース・表示処理している | トーストや項目別エラーの表示挙動が画面ごとに不統一になる | `parseApiError` と `useAppMutation` にエラー処理を集約する |

## CLI — `packages/cli`

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| CLI-01 | CLI 内からの LLM 呼び出しやネットワーク越しの非決定的な判定処理 | `keel` CLI は完全に決定論的なツールであるという原則が崩れる | `dependency-cruiser` で LLM 系 SDK への依存を禁止する |
| CLI-02 | `--json` 指定時の標準出力（stdout）に JSON 以外の文字列（ヘッダ、進捗表示、子プロセスのログ、警告）が混入する | パイプ先の `JSON.parse` や `jq` がパースエラーで失敗する | JSON 出力処理を単一関数に集約し、全コマンドで `JSON.parse(stdout)` が成功することをテストする |
| CLI-03 | 出力内容が非決定的（オブジェクトのキー順や配列順がファイル走査順・`Map` 挿入順に依存、環境依存の絶対パスや実行時刻の混入） | 同じ入力に対して実行するたびに出力差分が発生する | 出力前に決定的な順序でソートし、同一入力に対する 2 回実行の結果一致をテストする |
| CLI-04 | プロセスの終了コード（exit code）と出力 JSON 内の成否フラグの不一致、または失敗時に stdout が空になる | CI や呼び出し元の Agent がコマンドの成否を誤判定する | 結果型から終了コードと JSON 出力を一元的に導出する共通関数にまとめる |
| CLI-05 | 子プロセス実行時のシェル文字列連結、または `cwd`・環境変数の暗黙的な引き継ぎ | コマンドインジェクションの脆弱性や、実行環境に依存した再現不能バグを招く | シェルを介さず引数配列で実行し、runner の型で生文字列コマンドを受け付けない設計にする |
| CLI-06 | AST 解析が一部の構文パターンにしか対応しておらず、別名 import・再 export・変数参照などを無言でスキップする | エラーが出ないまま Feature Map からルートや API が抜け落ちる | 解析不能な記述パターンは `Result` の `err` として明示的に失敗させ、許可する書き方を Lint で静的リテラルに制限する |

## LINT — `packages/eslint-plugin` と設定

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| LINT-01 | `RuleTester` に `valid` / `invalid` の片方しかない、または自明な最小ケース 1 件しかない | 誤検知（false positive）や見逃し（false negative）を防げない | TDD を徹底し、ルール生成雛形（`keel rule new`）の時点で両方のテストケースを含める |
| LINT-02 | ルールのすり抜け経路（別名 import、名前空間 import、再 export、分割代入、ブラケット記法 `db['delete']`、スプレッド、一度変数に代入してからの呼び出し、`.call` / `.apply`） | AI Agent は単純な AST パターン禁止を別の書き方で回避しがちである | 代表的な回避パターンをすべて `invalid` テストに追加する。型情報で解決すべきものは型情報を使う Lint ルールにする |
| LINT-03 | 誤検知（同名の無関係なローカル識別子、テストファイル内での正当な利用、型注釈内での参照） | 誤検知が多いルールは `eslint-disable` を誘発し、ガードレール全体が形骸化する | 紛らわしい正常パターンを `valid` テストに網羅する |
| LINT-04 | エラーメッセージに「何が禁止か」だけ書かれており、「代わりに何を使うべきか」が書かれていない | Agent が自己流の回避コードを書いて手戻りが増える | エラーメッセージに代替 API 名や正しい書き方が含まれることをテストで検証する |
| LINT-05 | 実行時の意味を変えてしまう危険な自動修正（`fix`）の提供 | `--fix` 実行時に意図せずコードの挙動が書き換わる | 意味が変わり得る修正は自動適用される `fix` ではなく `suggest` に留める |
| LINT-06 | ルールを実装しただけで、共有プリセット（`recommended` / `strict`）やルートの `eslint.config.js` に登録されていない | ルールが存在するだけで実際にはどこにも適用されない | 実装済みの全ルールがいずれかのプリセットに含まれていることをテストで検証する |
| LINT-07 | Lint・型設定の緩和（ルールの `off` 化、`ignores` やテスト用 override の対象拡大、`.tsx` / `.mts` / `.cts` などの `files` glob 漏れ） | ガードレールに気づかない抜け穴が開く | プリセット設定のスナップショットテスト。緩和が必要な場合は PR 本文への理由明記を必須とする |
| LINT-08 | ルールオプション次第で事実上無効化できる設計（例：`allow` オプションに任意の文字列やワイルドカードを渡せる） | 設定 1 行でガードレールを骨抜きにできてしまう | オプションの型を厳格に絞り、デフォルト設定の挙動をテストで固定する |

## TEST — テスト

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TEST-01 | 実装追加に対応するテストがない、または正常系テストしかない | エラー系を含めた仕様がテストで固定されない | カバレッジ閾値の設定、`Result` の `err` 分岐ごとのテスト必須化 |
| TEST-02 | 外部依存以外のモック化（自作モジュール、`scopedRepo`、時刻以外の内部関数のモック） | 実際の統合挙動ではなく、モックの都合の良い振る舞いをテストしているだけになる | 実 DB（PGlite / Postgres）・実ブラウザで検証し、モック対象は外部システム境界のみに限定する |
| TEST-03 | 検証の甘いアサーション（`toBeTruthy`、`toBeDefined`、`isOk()` だけ確認して中身の値を見ない、`err` の `kind` を検証しない） | 誤った値や別種のエラーが返っていてもテストがパスしてしまう | 具体的な期待値や `err.kind` まで厳密に比較する。新ルール候補：`@keel/no-weak-result-assertion` |
| TEST-04 | テストコード内で `as` / `any` / `!` を使って型を無理やり合わせたテストデータを作っている | 本番コードの経路では生成され得ない不正なデータ形状でテストしてしまう | テストデータも本番同様に `parseXxx` 経由で生成し、テストファイル向けの Lint 緩和を増やさない |
| TEST-05 | 境界値・競合ケースの欠落（`0`、負数、空配列、上限値、`NaN`、重複、同時更新による楽観ロック競合、同一 `Idempotency-Key` の並列実行・再送・本文不一致、別キーでの並列更新、`readWriteTransaction` ロールバック、`readOnlyTransaction` 書き込み・ネスト TX 拒否、他テナントのデータ指定） | B2B 業務アプリの不具合の大半は境界値と競合条件で発生する | `fast-check` による Property-Based Test、テナント越境・競合検証（`Promise.all` での同一キー / 別キー検証・PGlite での部分ユニークインデックス・`lockById`）の共通テストフィクスチャ |
| TEST-06 | 実装ロジックの引き写し（テストの期待値を実装コードと同じ計算式で算出している） | 実装の計算式自体が間違っていてもテストがパスしてしまう | テストの期待値は計算式ではなく具体的なリテラル値で記述する |
| TEST-07 | テスト間の実行順序依存・共有状態の汚染・`setTimeout` などの実時間待機・`await Promise.resolve()` の盲目待機 | Flaky テスト（不安定なテスト）になり、やがてテスト失敗が無視されるようになる | `@keel/no-real-time-wait-in-tests`（`strict`）・`@keel/no-blind-async-wait-in-tests`（`strict`）・`playwright/no-wait-for-timeout` で待機系パターンを機械強制済み。テストケースごとに独立した状態を初期化し、時刻は引数から注入して制御する |

## PKG — パッケージ境界と依存

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PKG-02 | `package.json` の `exports` / サブパス設定の不整合（型定義と実体ファイルのパス不一致、ブラウザ向けサブパスへの Node.js 専用依存の混入） | 利用側でのビルドエラーや、フロントエンドバンドルへのサーバー専用コード混入を招く | `packages/config/presets/package-boundaries.test.ts` で全ワークスペースの `exports` 実在と `@keel/config` 依存宣言を機械検証。`publint` / `attw`・`dependency-cruiser` によるサブパス単位の依存制限も併用 |
| PKG-03 | 依存定義の種別誤り（`dependencies` / `peerDependencies` / `devDependencies`）やパッケージバージョンの重複 | 利用側で `zod`・`react`・`neverthrow` などの実体が二重ロードされ、`instanceof` 判定や Context・型整合性が壊れる | `packages/config/presets/package-boundaries.test.ts` で `@keel/runtime`・`@keel/e2e` の `peerDependencies` 境界と `@keel/config` の外部 import 宣言を機械検証。`pnpm dedupe --check` も併用 |
| PKG-04 | Node.js 26 / pnpm 12 以外を前提とした記述、または `engines` フィールドとの不一致 | ローカル・CI・本番コンテナ間でランタイム挙動の差異が生じる | `packages/config/presets/package-boundaries.test.ts` で全 `package.json` の `engines.node`（`>=26`）一致を機械検証し、`flake.nix` とも整合を保つ |
| PKG-05 | 既存の固定技術スタックと役割が重複する新規ライブラリの追加 | 「A 案と B 案のどちらで書くか」という迷いを再び持ち込んでしまう | 新規依存追加時は PR 本文に理由明記を必須化し、`dependency-cruiser` で許可パッケージを制御する |

## PR — PR の構成と Non-Goals

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PR-01 | 変更ファイル数が 6 ファイル以上あり、かつ分割できない理由が PR 本文の「メモ」に記載されていない | レビュー負荷が上がり、見落としが発生しやすくなる | `create-pr` スキル準拠。CI で変更ファイル数をチェックする |
| PR-02 | 1 つの PR に複数の変更意図が混在している（機能追加とフォーマット修正、機能追加と Lint 設定変更など） | 問題発生時に revert（切り戻し）すると無関係な変更まで巻き込まれる | PR の変更内容を 1 文で説明できるかで判定する |
| PR-03 | `pnpm-lock.yaml` の変更がコード変更と同じ PR に同居している、またはロックファイル PR に意図しない差分が含まれる | ロックファイルの大量差分に埋もれてコードや依存変化の精査ができなくなる | ロックファイル更新は独立した 1 ファイル PR に分離する |
| PR-04 | PR Description が 6 項目テンプレートに沿っていない、「テストで確かめたこと」が空欄、Stacked PR の base 記載がない | 設計意図や検証実施の証跡を追跡できない | `create-pr` スキル準拠。CI で PR 本文の必須見出しをチェックする |
| PR-05 | Non-Goals（やらないと決めたこと）の復活（`spec.yaml`、PostgreSQL RLS、AWS Amplify、自前 Dispatcher、初期からの Merge Queue） | 合意済みのアーキテクチャ決定を覆し、不要な複雑性を持ち込む | 該当ファイル名やパッケージ名を `dependency-cruiser` / `ls-lint` で禁止する |
| PR-06 | コード内コメントの追加、または腐りやすい手書き仕様書・設計メモの追加 | コードと乖離して陳腐化するドキュメントが増える | `@keel/no-comments`。`docs/` 配下は正本である `blueprint` のみに限定する |
| PR-07 | Stacked PR の依存順序の誤り（下位 PR が上位 PR の型・関数を参照しており、その PR 単体で型チェックが通らない） | スタックの下から順番に安全にマージできなくなる | 各 PR 単体で base ブランチに対して `pnpm typecheck` が通ることを検証する |
