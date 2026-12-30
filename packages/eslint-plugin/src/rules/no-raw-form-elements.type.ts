export type RawInputReplacement = 'TextField' | 'Checkbox' | 'RadioGroup' | 'FileInput';

export type RawFormElementReplacement = 'Button' | 'Select' | 'TextArea' | RawInputReplacement;

export type InputTypeResolution =
  | { readonly kind: 'static'; readonly replacement: RawInputReplacement }
  | { readonly kind: 'dynamic' };
