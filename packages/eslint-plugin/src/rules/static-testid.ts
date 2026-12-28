import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readModuleExportName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  isModuleReference,
  readModuleExport,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';
import type { TestIdAttributeState } from './static-testid.type.ts';

const KEEL_UI_MODULE = '@keel/ui';

const PASCAL_CASE_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

export const KEEL_UI_TESTID_EXEMPT_COMPONENTS: ReadonlySet<string> = new Set(['ToastProvider']);

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isKeelUiModule = (source: string): boolean => source === KEEL_UI_MODULE;

const isInteractiveKeelUiComponent = (name: string): boolean =>
  PASCAL_CASE_NAME_PATTERN.test(name) && !KEEL_UI_TESTID_EXEMPT_COMPONENTS.has(name);

const VALID_TEST_ID_PATTERN = /^[^\s.]+(?:\.[^\s.]+)+$/;

const isInteractiveKeelUiOrigin = (origin: ValueOrigin): boolean => {
  const moduleExport = readModuleExport(origin);
  return (
    moduleExport !== null &&
    isKeelUiModule(moduleExport.source) &&
    moduleExport.path.length === 0 &&
    isInteractiveKeelUiComponent(moduleExport.name)
  );
};

const isInteractiveOrNamespaceReference = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).some(isInteractiveKeelUiOrigin) ||
  isModuleReference(node, sourceCode, isKeelUiModule, [], TRACE_OPTIONS);

const resolveTestIdAttribute = (
  attributes: readonly (TSESTree.JSXAttribute | TSESTree.JSXSpreadAttribute)[],
): TestIdAttributeState =>
  attributes.reduce<TestIdAttributeState>(
    (state, attribute) => {
      if (attribute.type === AST_NODE_TYPES.JSXSpreadAttribute) {
        return state.kind === 'missing' ? state : { kind: 'overwritten', node: attribute };
      }
      if (
        attribute.name.type === AST_NODE_TYPES.JSXIdentifier &&
        attribute.name.name === 'testId'
      ) {
        return { kind: 'found', node: attribute };
      }
      return state;
    },
    { kind: 'missing' },
  );

const readJsxTagChain = (
  name: TSESTree.JSXTagNameExpression,
): {
  readonly root: TSESTree.JSXIdentifier;
  readonly path: readonly string[];
  readonly displayName: string;
} | null => {
  if (name.type === AST_NODE_TYPES.JSXIdentifier) {
    return { root: name, path: [], displayName: name.name };
  }
  if (name.type === AST_NODE_TYPES.JSXMemberExpression) {
    const objectChain = readJsxTagChain(name.object);
    if (objectChain === null) {
      return null;
    }
    return {
      root: objectChain.root,
      path: [...objectChain.path, name.property.name],
      displayName: `${objectChain.displayName}.${name.property.name}`,
    };
  }
  return null;
};

const traceVariableOrigins = (
  variable: TSESLint.Scope.Variable,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] => {
  const definitionOrigins = variable.defs.flatMap((definition): readonly ValueOrigin[] => {
    if (definition.type === TSESLint.Scope.DefinitionType.ImportBinding) {
      return [{ node: definition.node, path: [] }];
    }
    if (
      definition.type === TSESLint.Scope.DefinitionType.Variable ||
      definition.type === TSESLint.Scope.DefinitionType.Parameter
    ) {
      return traceBindingTarget(definition.name, sourceCode, TRACE_OPTIONS);
    }
    return [];
  });
  const writeOrigins = variable.references
    .filter((reference) => reference.isWrite() && reference.init !== true)
    .flatMap((reference) => traceBindingTarget(reference.identifier, sourceCode, TRACE_OPTIONS));
  return [...definitionOrigins, ...writeOrigins];
};

const stepPropertyKey = (
  origins: readonly ValueOrigin[],
  key: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visitedObjects: ReadonlySet<TSESTree.ObjectExpression>,
): readonly ValueOrigin[] =>
  origins.flatMap((origin): readonly ValueOrigin[] => {
    if (origin.path.length === 0 && origin.node.type === AST_NODE_TYPES.ObjectExpression) {
      if (visitedObjects.has(origin.node)) {
        return [];
      }
      const nextVisited = new Set([...visitedObjects, origin.node]);
      const collected: ValueOrigin[] = [];
      for (const property of origin.node.properties.toReversed()) {
        if (property.type === AST_NODE_TYPES.SpreadElement) {
          collected.push(
            ...stepPropertyKey(
              traceOrigins(property.argument, sourceCode, TRACE_OPTIONS),
              key,
              sourceCode,
              nextVisited,
            ),
          );
        } else if (readResolvedPropertyKeyName(property, sourceCode) === key) {
          return [...collected, ...traceOrigins(property.value, sourceCode, TRACE_OPTIONS)];
        }
      }
      return collected;
    }
    return [{ node: origin.node, path: [...origin.path, key] }];
  });

const resolveTargetComponentName = (
  name: TSESTree.JSXTagNameExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const chain = readJsxTagChain(name);
  if (chain === null) {
    return null;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(chain.root), chain.root.name);
  if (variable === null) {
    return null;
  }
  const rootOrigins = traceVariableOrigins(variable, sourceCode);
  const resolvedOrigins = chain.path.reduce<readonly ValueOrigin[]>(
    (current, key) => stepPropertyKey(current, key, sourceCode, new Set()),
    rootOrigins,
  );
  return resolvedOrigins.some(isInteractiveKeelUiOrigin) ? chain.displayName : null;
};

export const staticTestIdRule = createRule({
  name: 'static-testid',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require static string literal testId prop on @keel/ui interactive components',
    },
    schema: [],
    messages: {
      missingTestId:
        '<{{name}}> にはドット区切りの静的文字列リテラル testId prop（例: testId="invoice.save"）が必須です。',
      dynamicTestId:
        'testId は Feature Map の静的解析のためドット区切りの文字列リテラル限定です（例: testId="invoice.save"。変数・式・埋め込みテンプレート・空白・空セグメントは不可）。',
      overwrittenTestId:
        '<{{name}}> の testId がスプレッド属性で上書きされる可能性があります。スプレッド属性より後ろに静的な testId（例: testId="invoice.save"）を置いてください。',
      reexportInteractive:
        '@keel/ui の操作系コンポーネントを再 export すると static-testid の検査を迂回できるため、利用側で @keel/ui から直接 import してください。',
    },
  },
  create(context) {
    const { sourceCode } = context;

    return {
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (node.source === null) {
          const exportsFromSpecifiers = node.specifiers.some(
            (specifier) =>
              specifier.exportKind !== 'type' &&
              isInteractiveOrNamespaceReference(specifier.local, sourceCode),
          );
          const exportsFromDeclaration =
            node.declaration?.type === AST_NODE_TYPES.VariableDeclaration &&
            sourceCode
              .getDeclaredVariables(node.declaration)
              .some((variable) =>
                variable.identifiers.some((identifier) =>
                  isInteractiveOrNamespaceReference(identifier, sourceCode),
                ),
              );
          if (exportsFromSpecifiers || exportsFromDeclaration) {
            context.report({ node, messageId: 'reexportInteractive' });
          }
          return;
        }
        if (!isKeelUiModule(node.source.value)) {
          return;
        }
        const reexportsInteractive = node.specifiers.some(
          (specifier) =>
            specifier.exportKind !== 'type' &&
            isInteractiveKeelUiComponent(readModuleExportName(specifier.local)),
        );
        if (reexportsInteractive) {
          context.report({ node, messageId: 'reexportInteractive' });
        }
      },
      ExportDefaultDeclaration(node) {
        if (isInteractiveOrNamespaceReference(node.declaration, sourceCode)) {
          context.report({ node, messageId: 'reexportInteractive' });
        }
      },
      ExportAllDeclaration(node) {
        if (!isKeelUiModule(node.source.value) || node.exportKind === 'type') {
          return;
        }
        context.report({ node, messageId: 'reexportInteractive' });
      },
      JSXOpeningElement(node) {
        const componentName = resolveTargetComponentName(node.name, sourceCode);
        if (!componentName) {
          return;
        }
        const testIdAttribute = resolveTestIdAttribute(node.attributes);
        if (testIdAttribute.kind === 'missing') {
          context.report({
            node,
            messageId: 'missingTestId',
            data: { name: componentName },
          });
          return;
        }
        if (testIdAttribute.kind === 'overwritten') {
          context.report({
            node: testIdAttribute.node,
            messageId: 'overwrittenTestId',
            data: { name: componentName },
          });
          return;
        }
        const staticValue = readStaticString(testIdAttribute.node.value);
        if (staticValue === null || !VALID_TEST_ID_PATTERN.test(staticValue)) {
          context.report({
            node: testIdAttribute.node,
            messageId: 'dynamicTestId',
          });
        }
      },
    };
  },
});
