import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const QA_DIRECTORY_PATTERN = /(?:^|\/)apps\/(?:[^/]+\/)*src\/__qa\//;

const RUNTIME_MODULE = '@keel/runtime';

const SEED_FUNCTION_NAME = 'defineSeedScenarios';

const REQUIRED_SCENARIOS: readonly string[] = ['default', 'empty'];

const REGISTRY_KEYS: readonly string[] = ['scenarios', 'names', 'resolve', 'run'];

const climbWrappers = (node: TSESTree.Node): TSESTree.Node =>
  node.parent !== undefined &&
  (node.parent.type === AST_NODE_TYPES.ChainExpression ||
    node.parent.type === AST_NODE_TYPES.TSAsExpression ||
    node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.parent.type === AST_NODE_TYPES.TSNonNullExpression)
    ? climbWrappers(node.parent)
    : node;

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readStaticObjectKey = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal) {
    return String(property.key.value);
  }
  return null;
};

const collectStaticKeys = (objectExpression: TSESTree.ObjectExpression): ReadonlySet<string> =>
  new Set(
    objectExpression.properties.flatMap((property) => {
      if (property.type !== AST_NODE_TYPES.Property) {
        return [];
      }
      const key = readStaticObjectKey(property);
      return key === null ? [] : [key];
    }),
  );

const unwrapSatisfies = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ? unwrapSatisfies(node.expression) : node;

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
    const filename = normalizeFilename(context.filename);
    if (TEST_FILE_PATTERN.test(filename)) {
      return {};
    }
    const isQaFile = QA_DIRECTORY_PATTERN.test(filename);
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
      const scenarios = unwrapSatisfies(firstArgument);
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
      if (!isQaFile) {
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
      const outermost = climbWrappers(node);
      const parent = outermost.parent;
      if (parent === undefined) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.TSTypeQuery) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee === outermost) {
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
        const keyName = readPatternKeyName(property);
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
      const outermost = climbWrappers(reference.identifier);
      const parent = outermost.parent;
      if (
        parent === undefined ||
        parent.type === AST_NODE_TYPES.TSTypeQuery ||
        parent.type === AST_NODE_TYPES.TSQualifiedName
      ) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === outermost) {
        if (parent.computed && readMemberPropertyName(parent) === null) {
          reportAlias(parent);
          return;
        }
        if (readMemberPropertyName(parent) === SEED_FUNCTION_NAME) {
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
        if (!isQaFile) {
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
