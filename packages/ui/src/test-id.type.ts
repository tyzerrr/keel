type LowerAlpha =
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z';

export type TestId = `${LowerAlpha}${string}.${LowerAlpha}${string}`;

type ValidSegments<S extends string> = S extends `${infer Head}.${infer Tail}`
  ? Head extends `${LowerAlpha}${string}`
    ? ValidSegments<Tail>
    : false
  : S extends `${LowerAlpha}${string}`
    ? true
    : false;

export type ValidTestId<T extends string> = T extends `${string}.${string}`
  ? ValidSegments<T> extends true
    ? T
    : never
  : never;

export type TestIdProps<T extends string> = {
  readonly testId: T & ValidTestId<T>;
  readonly 'data-testid'?: never;
};
