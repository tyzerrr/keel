const COMPONENT_NAME_PATTERN = /^[A-Z]/;

const HOOK_NAME_PATTERN = /^use[A-Z0-9]/;

const COMPONENT_WRAPPERS: ReadonlySet<string | null> = new Set(['memo', 'forwardRef']);

const ELEMENT_FACTORIES: ReadonlySet<string | null> = new Set([
  'createElement',
  'jsx',
  'jsxs',
  'jsxDEV',
]);

export const isComponentName = (name: string | null): boolean =>
  name !== null && COMPONENT_NAME_PATTERN.test(name);

export const isHookName = (name: string | null): boolean =>
  name !== null && HOOK_NAME_PATTERN.test(name);

export const isComponentWrapperName = (name: string | null): boolean =>
  COMPONENT_WRAPPERS.has(name);

export const isElementFactoryName = (name: string | null): boolean => ELEMENT_FACTORIES.has(name);
