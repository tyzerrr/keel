import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readModuleExportName, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { extractRelativeSegment, isQaFile, isTestFile } from '../file-target.ts';

const TS_FILE_PATTERN = /\.(?:[cm]?ts|tsx)$/;

const RUNTIME_MODULE = '@keel/runtime';

const SEED_FUNCTION_NAME = 'defineSeedScenarios';

const REQUIRED_SCENARIOS: readonly string[] = ['default', 'empty'];

const REGISTRY_KEYS: readonly string[] = ['scenarios', 'names', 'resolve', 'run'];

const isTsTestFile = (filename: string): boolean =>
  isTestFile(filename) && TS_FILE_PATTERN.test(filename);

const isAppQaDirectory = (filename: string): boolean => {
  const relative = extractRelativeSegment(filename, 'apps/');
  if (relative === null || !isQaFile(relative)) {
    return false;
  }
  const segments = relative.split('/');
  return segments.some(
    (segment, index) =>
      segment === 'src' && segments[index + 1] === '__qa' && index + 2 < segments.length,
  );
};

const collectStaticKeys = (objectExpression: TSESTree.ObjectExpression): ReadonlySet<string> =>
  new Set(
    objectExpression.properties.flatMap((property) => {
      if (property.type !== AST_NODE_TYPES.Property || property.computed) {
        return [];
      }
      const key = readPropertyKeyName(property);
      return key === null ? [] : [key];
    }),
  );

export const staticSeedScenariosRule = createRule<
  [],
  | 'noAliasSeedScenarios'
  | 'nonObjectScenarios'
  | 'noSpreadScenario'
  | 'noComputedScenarioKey'
  | 'missingRequiredScenario'
  | 'noHandcraftedRegistry'
>({
  name: 'static-seed-scenarios',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require defineSeedScenarios from @keel/runtime to be called directly with a static object literal of scenarios',
    },
    schema: [],
    messages: {
      noAliasSeedScenarios:
        'defineSeedScenarios を変数への代入・分割代入・引数渡し・再 export などで間接参照することは禁止です。@keel/runtime から import した defineSeedScenarios({ ... }) を直接呼び出してください。',
      nonObjectScenarios:
        'defineSeedScenarios の第 1 引数にはオブジェクトリテラルを直接渡してください（satisfies は可）。変数や関数の戻り値を渡すとシナリオ一覧を静的に解析できません。',
      noSpreadScenario:
        'defineSeedScenarios のシナリオ定義でスプレッド構文は使えません。各シナリオを "名前: ハンドラ" の形で 1 つずつ列挙してください。',
      noComputedScenarioKey:
        'defineSeedScenarios のシナリオ名に算出キー ([...]) は使えません。default / empty のような静的なキーで記述してください。',
      missingRequiredScenario:
        'apps/**/src/__qa 配下の defineSeedScenarios には "{{name}}" シナリオが必須です。default（標準データ）と empty（空データ）の両方を静的キーで定義してください。',
      noHandcraftedRegistry:
        'scenarios / names / resolve / run を持つシードレジストリを手書きすることは禁止です。@keel/runtime の defineSeedScenarios({ default, empty, ... }) で生成してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (isTsTestFile(context.filename)) {
      return {};
    }
    const inQaDirectory = isAppQaDirectory(context.filename);
    const visitedVariables = new Set<TSESLint.Scope.Variable>();

    const reportAlias = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'noAliasSeedScenarios' });
    };

    const checkScenarios = (call: TSESTree.CallExpression): void => {
      const [firstArgument] = call.arguments;
      if (firstArgument === undefined) {
        context.report({ node: call, messageId: 'nonObjectScenarios' });
        return;
      }
      const scenarios = unwrapExpression(firstArgument, { wrappers: 'checked' });
      if (scenarios.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: firstArgument, messageId: 'nonObjectScenarios' });
        return;
      }
      for (const property of scenarios.properties) {
        if (property.type === AST_NODE_TYPES.SpreadElement) {
          context.report({ node: property, messageId: 'noSpreadScenario' });
        } else if (property.computed) {
          context.report({ node: property.key, messageId: 'noComputedScenarioKey' });
        }
      }
      if (!inQaDirectory) {
        return;
      }
      const keys = collectStaticKeys(scenarios);
      for (const name of REQUIRED_SCENARIOS) {
        if (!keys.has(name)) {
          context.report({ node: scenarios, messageId: 'missingRequiredScenario', data: { name } });
        }
      }
    };

    const handleSeedFunctionUsage = (node: TSESTree.Node): void => {
      const outermost = climbWrappers(node, { wrappers: 'checked' });
      const parent = outermost.parent;
      if (parent === undefined) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.TSTypeQuery) {
        return;
      }
      if (
        parent.type === AST_NODE_TYPES.CallExpression &&
        !parent.optional &&
        parent.callee === outermost
      ) {
        checkScenarios(parent);
        return;
      }
      reportAlias(outermost);
    };

    const checkNamespacePattern = (pattern: TSESTree.Node): void => {
      const target = pattern.type === AST_NODE_TYPES.AssignmentPattern ? pattern.left : pattern;
      if (target.type !== AST_NODE_TYPES.ObjectPattern) {
        return;
      }
      for (const property of target.properties) {
        if (property.type === AST_NODE_TYPES.RestElement) {
          reportAlias(property);
          continue;
        }
        const keyName = readPropertyKeyName(property);
        if (keyName === null || keyName === SEED_FUNCTION_NAME) {
          reportAlias(property);
        }
      }
    };

    const trackNamespaceVariables = (declaration: TSESTree.Node): void => {
      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        if (visitedVariables.has(variable)) {
          continue;
        }
        visitedVariables.add(variable);
        for (const reference of variable.references) {
          handleNamespaceReference(reference);
        }
      }
    };

    const handleNamespaceReference = (reference: TSESLint.Scope.Reference): void => {
      if (reference.init === true) {
        return;
      }
      const outermost = climbWrappers(reference.identifier, { wrappers: 'checked' });
      const parent = outermost.parent;
      if (
        parent === undefined ||
        parent.type === AST_NODE_TYPES.TSTypeQuery ||
        parent.type === AST_NODE_TYPES.TSQualifiedName
      ) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === outermost) {
        const propertyName = readMemberPropertyName(parent);
        if (parent.computed && propertyName === null) {
          reportAlias(parent);
          return;
        }
        if (propertyName === SEED_FUNCTION_NAME) {
          if (parent.optional) {
            reportAlias(parent);
            return;
          }
          handleSeedFunctionUsage(parent);
        }
        return;
      }
      if (
        parent.type === AST_NODE_TYPES.VariableDeclarator &&
        parent.init === outermost &&
        parent.parent.kind === 'const'
      ) {
        if (parent.id.type === AST_NODE_TYPES.Identifier) {
          trackNamespaceVariables(parent);
          return;
        }
        checkNamespacePattern(parent.id);
        return;
      }
      reportAlias(outermost);
    };

    const trackSeedFunctionVariables = (specifier: TSESTree.ImportSpecifier): void => {
      for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
        for (const reference of variable.references) {
          handleSeedFunctionUsage(reference.identifier);
        }
      }
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type' || node.source.value !== RUNTIME_MODULE) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            trackNamespaceVariables(specifier);
          } else if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.importKind !== 'type' &&
            readModuleExportName(specifier.imported) === SEED_FUNCTION_NAME
          ) {
            trackSeedFunctionVariables(specifier);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type' || node.source?.value !== RUNTIME_MODULE) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.exportKind !== 'type' &&
            readModuleExportName(specifier.local) === SEED_FUNCTION_NAME
          ) {
            reportAlias(specifier);
          }
        }
      },
      ObjectExpression(node) {
        if (!inQaDirectory) {
          return;
        }
        const keys = collectStaticKeys(node);
        if (REGISTRY_KEYS.every((key) => keys.has(key))) {
          context.report({ node, messageId: 'noHandcraftedRegistry' });
        }
      },
    };
  },
});
