import type { ResultAsync } from 'neverthrow';
import type { InternalError } from './errors.type.ts';
import type { RoTxContext } from './tx-context.type.ts';

export type UnpreparedMethod = (tx: RoTxContext) => ResultAsync<never, InternalError>;

type FunctionOrArray =
  | ((...args: never[]) => unknown)
  | (abstract new (
      ...args: never[]
    ) => unknown)
  | readonly unknown[];

type FakeableRepository<TRepository> = TRepository extends FunctionOrArray
  ? never
  : TRepository extends object
    ? {
        readonly [TMethod in keyof TRepository]: TMethod extends symbol
          ? never
          : UnpreparedMethod extends TRepository[TMethod]
            ? TRepository[TMethod]
            : never;
      }
    : never;

export type FakeableRepositories<TRepositories> = object &
  Readonly<
    Record<
      TRepositories extends FunctionOrArray
        ? 'base には、リポジトリを並べたオブジェクトを渡してください'
        : never,
      never
    >
  > & {
    readonly [TName in keyof TRepositories]-?: TName extends symbol
      ? never
      : FakeableRepository<TRepositories[TName]>;
  };

export type FakeRepositoryOverrides<TRepositories> = {
  readonly [TName in keyof TRepositories]?: {
    readonly [TMethod in keyof TRepositories[TName]]?: TRepositories[TName][TMethod];
  };
};
