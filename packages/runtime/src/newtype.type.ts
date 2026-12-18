declare const __newtype: unique symbol;

export type newtype<Constructor extends string, Type> = Type & {
  readonly [__newtype]: Constructor;
};
