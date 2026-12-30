import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readPropertyKeyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isImmediatelyInvoked, readInvocation } from '../invocation.ts';
import { listPossibleInvocations, readModuleExport, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';
import { isElementFactoryName } from '../react-name.ts';
import type {
  InputTypeResolution,
  RawFormElementReplacement,
  RawInputReplacement,
} from './no-raw-form-elements.type.ts';

const ELEMENT_REPLACEMENTS: ReadonlyMap<string, RawFormElementReplacement> = new Map([
  ['button', 'Button'],
  ['input', 'TextField'],
  ['select', 'Select'],
  ['textarea', 'TextArea'],
]);

const INPUT_TYPE_REPLACEMENTS: ReadonlyMap<string, RawInputReplacement> = new Map([
  ['checkbox', 'Checkbox'],
  ['radio', 'RadioGroup'],
  ['file', 'FileInput'],
]);

const DYNAMIC_INPUT_REPLACEMENT = 'TextField / Checkbox / RadioGroup / FileInput';

const DEFAULT_INPUT_RESOLUTION: InputTypeResolution = {
  kind: 'static',
  replacement: 'TextField',
};

const UI_PACKAGE_PATH_PATTERN = /(?:^|\/)packages\/ui\//;

const INTRINSIC_JSX_TAG_PATTERN = /^[a-z]|-/;

const REACT_RENDER_MODULES: ReadonlySet<string> = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
]);

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isReactElementFactory = (origin: ValueOrigin): boolean => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null || !REACT_RENDER_MODULES.has(moduleExport.source)) {
    return false;
  }
  const { name, path } = moduleExport;
  const [factoryName, ...rest] = name === 'default' ? path : [name, ...path];
  return rest.length === 0 && isElementFactoryName(factoryName ?? null);
};

const resolveInputReplacementFromStaticType = (staticType: string | null): InputTypeResolution =>
  staticType === null
    ? { kind: 'dynamic' }
    : {
        kind: 'static',
        replacement: INPUT_TYPE_REPLACEMENTS.get(staticType.toLowerCase()) ?? 'TextField',
      };

const resolveJsxInputType = (
  attributes: readonly (TSESTree.JSXAttribute | TSESTree.JSXSpreadAttribute)[],
): InputTypeResolution =>
  attributes.reduce<InputTypeResolution>((state, attribute) => {
    if (attribute.type === AST_NODE_TYPES.JSXSpreadAttribute) {
      return { kind: 'dynamic' };
    }
    if (attribute.name.type === AST_NODE_TYPES.JSXIdentifier && attribute.name.name === 'type') {
      return resolveInputReplacementFromStaticType(readStaticString(attribute.value));
    }
    return state;
  }, DEFAULT_INPUT_RESOLUTION);

const resolvePropsArgumentInputType = (
  propsArg: TSESTree.CallExpressionArgument | undefined,
): InputTypeResolution => {
  if (propsArg === undefined) {
    return DEFAULT_INPUT_RESOLUTION;
  }
  if (propsArg.type === AST_NODE_TYPES.Literal && propsArg.value === null) {
    return DEFAULT_INPUT_RESOLUTION;
  }
  if (propsArg.type === AST_NODE_TYPES.Identifier && propsArg.name === 'undefined') {
    return DEFAULT_INPUT_RESOLUTION;
  }
  if (propsArg.type !== AST_NODE_TYPES.ObjectExpression) {
    return { kind: 'dynamic' };
  }
  return propsArg.properties.reduce<InputTypeResolution>((state, property) => {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      return { kind: 'dynamic' };
    }
    const keyName = readPropertyKeyName(property);
    if (keyName === null) {
      return { kind: 'dynamic' };
    }
    if (keyName === 'type') {
      return resolveInputReplacementFromStaticType(readStaticString(property.value));
    }
    return state;
  }, DEFAULT_INPUT_RESOLUTION);
};

export const noRawFormElementsRule = createRule({
  name: 'no-raw-form-elements',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow raw HTML form/button elements; use @keel/ui components with testId',
    },
    schema: [],
    messages: {
      noRawElement:
        '生の <{{name}}> は禁止されています。@keel/ui の <{{replacement}}>（testId 必須）を使用してください。',
      noRawDynamicInput:
        '生の <{{name}}> は禁止されています。type に応じて @keel/ui の {{replacement}}（いずれも testId 必須）を使用してください。',
    },
  },
  create(context) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (UI_PACKAGE_PATH_PATTERN.test(normalizedFilename)) {
      return {};
    }
    const { sourceCode } = context;

    const reportIfForbidden = (
      node: TSESTree.Node,
      rawName: string | undefined,
      resolveInputType: () => InputTypeResolution,
    ): void => {
      if (rawName === undefined) {
        return;
      }
      if (rawName === 'input') {
        const resolution = resolveInputType();
        if (resolution.kind === 'dynamic') {
          context.report({
            node,
            messageId: 'noRawDynamicInput',
            data: { name: rawName, replacement: DYNAMIC_INPUT_REPLACEMENT },
          });
          return;
        }
        context.report({
          node,
          messageId: 'noRawElement',
          data: { name: rawName, replacement: resolution.replacement },
        });
        return;
      }
      const replacement = ELEMENT_REPLACEMENTS.get(rawName);
      if (replacement !== undefined) {
        context.report({
          node,
          messageId: 'noRawElement',
          data: { name: rawName, replacement },
        });
      }
    };

    const listRawElementNames = (node: TSESTree.Node): readonly string[] =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS)
        .map((origin) => (origin.path.length === 0 ? readStaticString(origin.node) : null))
        .filter((name) => name !== null)
        .filter((name) => ELEMENT_REPLACEMENTS.has(name));

    const listJsxTagNames = (node: TSESTree.JSXOpeningElement): readonly string[] => {
      if (node.name.type !== AST_NODE_TYPES.JSXIdentifier) {
        return [];
      }
      if (INTRINSIC_JSX_TAG_PATTERN.test(node.name.name)) {
        return [node.name.name];
      }
      const variable = ASTUtils.findVariable(sourceCode.getScope(node), node.name.name);
      return (variable?.identifiers.slice(0, 1) ?? []).flatMap(listRawElementNames);
    };

    return {
      JSXOpeningElement(node) {
        reportIfForbidden(node, listJsxTagNames(node)[0], () =>
          resolveJsxInputType(node.attributes),
        );
      },
      CallExpression(node) {
        const { kind: callKind, arguments: supplied } = readInvocation(node);
        if (supplied === null || (callKind === 'bind' && isImmediatelyInvoked(node))) {
          return;
        }
        const [element] = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS)
          .filter(({ callee }) =>
            traceOrigins(callee, sourceCode, TRACE_OPTIONS).some(isReactElementFactory),
          )
          .flatMap(({ kind, arguments: args }) => {
            const [type, props] = args ?? [];
            return type === undefined || !supplied.includes(type)
              ? []
              : listRawElementNames(type).map((rawName) => ({ kind, rawName, props }));
          });
        reportIfForbidden(node, element?.rawName, () =>
          element?.kind === 'bind' && element.props === undefined
            ? { kind: 'dynamic' }
            : resolvePropsArgumentInputType(element?.props),
        );
      },
    };
  },
});
