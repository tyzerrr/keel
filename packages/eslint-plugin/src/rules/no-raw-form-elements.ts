import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import {
  normalizeFilename,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import type {
  InputTypeResolution,
  RawFormElementReplacement,
  RawInputReplacement,
  ScopeVariable,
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

const CREATE_ELEMENT_CALLEES: ReadonlySet<string> = new Set([
  'createElement',
  'jsx',
  'jsxs',
  'jsxDEV',
]);

const UI_PACKAGE_PATH_PATTERN = /(?:^|\/)packages\/ui\//;

const REACT_RENDER_MODULES: ReadonlySet<string> = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
]);

const UPPERCASE_INITIAL_PATTERN = /^[A-Z]/;

const readReactImport = (variable: ScopeVariable): TSESTree.ImportClause | null => {
  const definitionNode = variable?.defs[0]?.node;
  if (
    definitionNode === undefined ||
    (definitionNode.type !== AST_NODE_TYPES.ImportSpecifier &&
      definitionNode.type !== AST_NODE_TYPES.ImportDefaultSpecifier &&
      definitionNode.type !== AST_NODE_TYPES.ImportNamespaceSpecifier) ||
    definitionNode.parent.type !== AST_NODE_TYPES.ImportDeclaration ||
    !REACT_RENDER_MODULES.has(definitionNode.parent.source.value)
  ) {
    return null;
  }
  return definitionNode;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readReactCalleeName = (
  callee: TSESTree.Expression,
  findVariable: (name: string) => ScopeVariable,
): string | null => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const reactImport = readReactImport(findVariable(callee.name));
    return reactImport?.type === AST_NODE_TYPES.ImportSpecifier
      ? readImportedName(reactImport)
      : null;
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier
  ) {
    const reactImport = readReactImport(findVariable(callee.object.name));
    return reactImport !== null && reactImport.type !== AST_NODE_TYPES.ImportSpecifier
      ? readMemberPropertyName(callee)
      : null;
  }
  return null;
};

const readConstStringInit = (variable: ScopeVariable): string | null => {
  const definitionNode = variable?.defs[0]?.node;
  if (
    definitionNode?.type !== AST_NODE_TYPES.VariableDeclarator ||
    definitionNode.parent.kind !== 'const'
  ) {
    return null;
  }
  return readStaticString(definitionNode.init);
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

    const reportIfForbidden = (
      node: TSESTree.Node,
      rawName: string | null,
      resolveInputType: () => InputTypeResolution,
    ): void => {
      if (rawName === null) {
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

    const resolveJsxTagName = (node: TSESTree.JSXOpeningElement): string | null => {
      if (node.name.type !== AST_NODE_TYPES.JSXIdentifier) {
        return null;
      }
      if (!UPPERCASE_INITIAL_PATTERN.test(node.name.name)) {
        return node.name.name;
      }
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node.name.name);
      return readConstStringInit(variable);
    };

    return {
      JSXOpeningElement(node) {
        reportIfForbidden(node, resolveJsxTagName(node), () =>
          resolveJsxInputType(node.attributes),
        );
      },
      CallExpression(node) {
        const calleeName = readReactCalleeName(node.callee, (name) =>
          ASTUtils.findVariable(context.sourceCode.getScope(node), name),
        );
        if (calleeName === null || !CREATE_ELEMENT_CALLEES.has(calleeName)) {
          return;
        }
        reportIfForbidden(node, readStaticString(node.arguments[0]), () =>
          resolvePropsArgumentInputType(node.arguments[1]),
        );
      },
    };
  },
});
