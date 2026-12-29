export type UnwrapOptions = {
  readonly wrappers?: 'transparent' | 'checked';
  readonly awaited?: boolean;
};

export type ClimbOptions = UnwrapOptions & {
  readonly branches?: boolean;
};
