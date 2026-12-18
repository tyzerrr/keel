import type { Rule } from 'eslint';

interface AstNode {
  type: string;
  [key: string]: unknown;
}

function getStringLiteralValue(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'JSXExpressionContainer') {
    return getStringLiteralValue(node.expression as AstNode | undefined);
  }
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const quasi = node.quasis[0] as { value?: { cooked?: string } };
    return quasi.value?.cooked ?? null;
  }
  return null;
}

export const noRawDbRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow direct raw db import inside features; use createScopedRepo(ctx) instead',
    },
    schema: [],
    messages: {
      noRawDbImport:
        'features 配下では生の db を直接 import できません。RequestContext 経由の scopedRepo を使用してください。',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    const inFeatures = filename.includes('/features/');
    if (!inFeatures) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value ?? '');
        const importsDbModule =
          source.endsWith('/db/client') ||
          source.endsWith('/db/client.js') ||
          source.endsWith('/db/client.ts') ||
          source === '../db' ||
          source === '../../db' ||
          source.endsWith('/db/index') ||
          source.endsWith('/db/index.js');
        if (!importsDbModule) {
          return;
        }
        for (const spec of node.specifiers) {
          if (
            spec.type === 'ImportSpecifier' &&
            spec.imported.type === 'Identifier' &&
            spec.imported.name === 'db'
          ) {
            context.report({ node: spec, messageId: 'noRawDbImport' });
          }
        }
      },
    };
  },
};

export const noPhysicalDeleteRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow physical db.delete() calls; use scopedRepo.softDelete() instead',
    },
    schema: [],
    messages: {
      noPhysicalDelete:
        '物理削除 (db.delete / tx.delete) は禁止されています。scopedRepo.softDelete() を使用してください。',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (filename.includes('/__qa/') || filename.includes('/seed')) {
      return {};
    }
    return {
      CallExpression(node) {
        if (
          node.callee.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.property.type === 'Identifier' &&
          node.callee.property.name === 'delete' &&
          node.callee.object.type === 'Identifier' &&
          ['db', 'tx', 'database', 'drizzle'].includes(node.callee.object.name)
        ) {
          context.report({ node, messageId: 'noPhysicalDelete' });
        }
      },
    };
  },
};

const FORBIDDEN_RAW_ELEMENTS = new Set(['button', 'input', 'select', 'textarea']);

export const noRawFormElementsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow raw HTML form/button elements; use @keel/ui components with testId',
    },
    schema: [],
    messages: {
      noRawElement:
        '生の <{{name}}> は禁止されています。@keel/ui の共通コンポーネント（testId 必須）を使用してください。',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (filename.includes('packages/ui/')) {
      return {};
    }
    return {
      JSXOpeningElement(node: unknown) {
        const jsx = node as { name?: { type?: string; name?: string } };
        if (jsx.name?.type === 'JSXIdentifier' && jsx.name.name) {
          if (FORBIDDEN_RAW_ELEMENTS.has(jsx.name.name)) {
            context.report({
              node: node as Rule.Node,
              messageId: 'noRawElement',
              data: { name: jsx.name.name },
            });
          }
        }
      },
    };
  },
};

const KEEL_UI_INTERACTIVE = new Set([
  'Button',
  'TextField',
  'TextArea',
  'Select',
  'Modal',
  'Table',
  'DateTime',
]);

export const staticTestIdRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require static string literal testId prop on @keel/ui components',
    },
    schema: [],
    messages: {
      missingTestId: '<{{name}}> には静的な文字列リテラルの testId prop が必須です。',
      dynamicTestId:
        'testId は Feature Map の静的解析のため文字列リテラル限定です（変数・式は不可）。',
    },
  },
  create(context) {
    const keelUiImportedNames = new Set<string>();
    return {
      ImportDeclaration(node) {
        if (node.source.value === '@keel/ui') {
          for (const spec of node.specifiers) {
            if (
              spec.type === 'ImportSpecifier' &&
              spec.imported.type === 'Identifier' &&
              KEEL_UI_INTERACTIVE.has(spec.imported.name)
            ) {
              keelUiImportedNames.add(spec.local.name);
            }
          }
        }
      },
      JSXOpeningElement(node: unknown) {
        const jsx = node as {
          name?: { type?: string; name?: string };
          attributes?: Array<{
            type: string;
            name?: { name?: string };
            value?: AstNode;
          }>;
        };
        const compName = jsx.name?.type === 'JSXIdentifier' ? jsx.name.name : undefined;
        if (!compName || !keelUiImportedNames.has(compName)) {
          return;
        }
        const testIdAttr = (jsx.attributes ?? []).find(
          (attr) => attr.type === 'JSXAttribute' && attr.name?.name === 'testId',
        );
        if (!testIdAttr) {
          context.report({
            node: node as Rule.Node,
            messageId: 'missingTestId',
            data: { name: compName },
          });
          return;
        }
        const staticVal = getStringLiteralValue(testIdAttr.value);
        if (!staticVal || staticVal.trim().length === 0) {
          context.report({
            node: testIdAttr as unknown as Rule.Node,
            messageId: 'dynamicTestId',
          });
        }
      },
    };
  },
};

export const staticRouteMetadataRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require static staticData metadata on TanStack Router createFileRoute calls',
    },
    schema: [],
    messages: {
      missingStaticData:
        'createFileRoute には Feature Map 用の staticData ({ featureId, title, allowedRoles, seedScenario }) が必須です。',
      invalidField:
        'staticData.{{field}} は静的解析のため文字列リテラル（allowedRoles は文字列リテラル配列）にしてください。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== 'CallExpression' ||
          node.callee.callee.type !== 'Identifier' ||
          node.callee.callee.name !== 'createFileRoute'
        ) {
          return;
        }
        const configArg = node.arguments[0];
        if (!configArg || configArg.type !== 'ObjectExpression') {
          context.report({ node, messageId: 'missingStaticData' });
          return;
        }
        const staticDataProp = configArg.properties.find(
          (p) =>
            p.type === 'Property' &&
            p.key.type === 'Identifier' &&
            p.key.name === 'staticData',
        );
        if (!staticDataProp || staticDataProp.type !== 'Property') {
          context.report({ node: configArg, messageId: 'missingStaticData' });
          return;
        }
        if (staticDataProp.value.type !== 'ObjectExpression') {
          context.report({ node: staticDataProp.value, messageId: 'missingStaticData' });
          return;
        }

        const props = new Map<string, AstNode>();
        for (const p of staticDataProp.value.properties) {
          if (p.type === 'Property' && p.key.type === 'Identifier') {
            props.set(p.key.name, p.value as unknown as AstNode);
          }
        }

        for (const field of ['featureId', 'title', 'seedScenario'] as const) {
          const val = getStringLiteralValue(props.get(field));
          if (!val || val.trim().length === 0) {
            context.report({
              node: (props.get(field) as unknown as Rule.Node) ?? staticDataProp.value,
              messageId: 'invalidField',
              data: { field },
            });
          }
        }

        const rolesNode = props.get('allowedRoles');
        const isStaticRoles =
          rolesNode?.type === 'ArrayExpression' &&
          Array.isArray(rolesNode.elements) &&
          rolesNode.elements.length > 0 &&
          rolesNode.elements.every(
            (el) => getStringLiteralValue(el as AstNode | null) !== null,
          );
        if (!isStaticRoles) {
          context.report({
            node: (rolesNode as unknown as Rule.Node) ?? staticDataProp.value,
            messageId: 'invalidField',
            data: { field: 'allowedRoles' },
          });
        }
      },
    };
  },
};

export const noNaiveTimestampRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require { withTimezone: true } on Drizzle PostgreSQL timestamp() columns',
    },
    schema: [],
    messages: {
      requireTimezone:
        'Drizzle の timestamp() には { withTimezone: true } を必ず指定してください（UTC 保存規約）。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'timestamp') {
          return;
        }
        const opts = node.arguments[1];
        if (!opts || opts.type !== 'ObjectExpression') {
          context.report({ node, messageId: 'requireTimezone' });
          return;
        }
        const tzProp = opts.properties.find(
          (p) =>
            p.type === 'Property' &&
            p.key.type === 'Identifier' &&
            p.key.name === 'withTimezone' &&
            p.value.type === 'Literal' &&
            p.value.value === true,
        );
        if (!tzProp) {
          context.report({ node, messageId: 'requireTimezone' });
        }
      },
    };
  },
};

const FORBIDDEN_DATE_METHODS = new Set([
  'toLocaleDateString',
  'toLocaleString',
  'toLocaleTimeString',
]);

export const noRawDateFormatRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow raw Date locale formatting in web app; use <DateTime> from @keel/ui',
    },
    schema: [],
    messages: {
      noRawDateFormat:
        '日時の直接フォーマット (.{{method}}()) は禁止されています。@keel/ui の <DateTime> を使用してください。',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (filename.includes('packages/ui/') || filename.includes('apps/api/')) {
      return {};
    }
    return {
      CallExpression(node) {
        if (
          node.callee.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.property.type === 'Identifier' &&
          FORBIDDEN_DATE_METHODS.has(node.callee.property.name)
        ) {
          context.report({
            node,
            messageId: 'noRawDateFormat',
            data: { method: node.callee.property.name },
          });
        }
      },
    };
  },
};

export const noCommentsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow source code comments to avoid stale documentation slop',
    },
    schema: [],
    messages: {
      noComments: 'ソースコード内のコメントは禁止されています。型と明確な命名で意図を表現してください。',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          if (comment.loc) {
            context.report({
              loc: comment.loc,
              messageId: 'noComments',
            });
          }
        }
      },
    };
  },
};
