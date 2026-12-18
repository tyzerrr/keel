import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  Node,
  Project,
  SyntaxKind,
  type CallExpression,
  type JsxAttribute,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  type ObjectLiteralExpression,
  type SourceFile,
} from 'ts-morph';

export interface FeatureUiElement {
  readonly testId: string;
  readonly kind: string;
  readonly label?: string;
}

export interface FeatureApiEndpoint {
  readonly method: string;
  readonly path: string;
  readonly roles: readonly string[];
  readonly feature: string;
}

export interface FeatureEntry {
  readonly id: string;
  readonly title: string;
  readonly route: string;
  readonly allowedRoles: readonly string[];
  readonly deniedRoles: readonly string[];
  readonly seedScenario: string;
  readonly sourceFile: string;
  readonly ui: readonly FeatureUiElement[];
  readonly apis: readonly FeatureApiEndpoint[];
}

export interface FeatureMap {
  readonly schemaVersion: 1;
  readonly roles: readonly string[];
  readonly features: readonly FeatureEntry[];
  readonly allApis: readonly FeatureApiEndpoint[];
}

interface KeelProjectConfig {
  readonly roles?: readonly string[];
}

const DEFAULT_ROLES = ['admin', 'accounting', 'viewer'] as const;

function readRolesConfig(cwd: string): readonly string[] {
  const cfgPath = join(cwd, 'keel.config.json');
  if (!existsSync(cfgPath)) return DEFAULT_ROLES;
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as KeelProjectConfig;
    if (Array.isArray(parsed.roles) && parsed.roles.length > 0) {
      return parsed.roles;
    }
  } catch {
    return DEFAULT_ROLES;
  }
  return DEFAULT_ROLES;
}

function extractStaticString(node: Node | undefined): string | null {
  if (!node) return null;
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isJsxExpression(node)) {
    return extractStaticString(node.getExpression());
  }
  return null;
}

function extractStringArray(node: Node | undefined): string[] {
  if (!node || !Node.isArrayLiteralExpression(node)) return [];
  const out: string[] = [];
  for (const el of node.getElements()) {
    const val = extractStaticString(el);
    if (val !== null) out.push(val);
  }
  return out;
}

function getObjectProp(obj: ObjectLiteralExpression, name: string): Node | undefined {
  const prop = obj.getProperty(name);
  if (prop && Node.isPropertyAssignment(prop)) {
    return prop.getInitializer();
  }
  return undefined;
}

function collectJsxTestIds(
  sourceFile: SourceFile,
  webSrcRoot: string,
  visitedFiles: Set<string>,
  elements: Map<string, FeatureUiElement>,
): void {
  const filePath = resolve(sourceFile.getFilePath());
  if (visitedFiles.has(filePath)) return;
  visitedFiles.add(filePath);

  const inspectTag = (tag: JsxOpeningElement | JsxSelfClosingElement, parentText?: string) => {
    const kind = tag.getTagNameNode().getText();
    let testId: string | null = null;
    let label: string | undefined;

    for (const attr of tag.getAttributes()) {
      if (!Node.isJsxAttribute(attr)) continue;
      const attrName = (attr as JsxAttribute).getNameNode().getText();
      if (attrName === 'testId' || attrName === 'data-testid') {
        testId = extractStaticString(attr.getInitializer());
      } else if (attrName === 'label') {
        const labelVal = extractStaticString(attr.getInitializer());
        if (labelVal) label = labelVal;
      }
    }

    if (testId) {
      const resolvedLabel = label ?? (parentText && parentText.length <= 60 ? parentText : undefined);
      elements.set(testId, {
        testId,
        kind,
        ...(resolvedLabel ? { label: resolvedLabel } : {}),
      });
    }
  };

  for (const el of sourceFile.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)) {
    inspectTag(el);
  }
  for (const el of sourceFile.getDescendantsOfKind(SyntaxKind.JsxElement)) {
    const opening = el.getOpeningElement();
    const rawText = el
      .getJsxChildren()
      .filter((c) => Node.isJsxText(c))
      .map((c) => c.getText().trim())
      .filter(Boolean)
      .join(' ');
    inspectTag(opening, rawText || undefined);
  }

  for (const imp of sourceFile.getImportDeclarations()) {
    const modSpec = imp.getModuleSpecifierValue();
    if (!modSpec.startsWith('.') && !modSpec.startsWith('@/')) continue;
    const resolved = imp.getModuleSpecifierSourceFile();
    if (resolved) {
      const targetPath = resolve(resolved.getFilePath());
      if (targetPath.startsWith(webSrcRoot)) {
        collectJsxTestIds(resolved, webSrcRoot, visitedFiles, elements);
      }
    } else {
      const base = modSpec.startsWith('@/')
        ? join(webSrcRoot, modSpec.slice(2))
        : resolve(dirname(filePath), modSpec.replace(/\.js$/, ''));
      for (const candidate of [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx')]) {
        const candidateFile = sourceFile.getProject().getSourceFile(candidate);
        if (candidateFile) {
          collectJsxTestIds(candidateFile, webSrcRoot, visitedFiles, elements);
          break;
        }
      }
    }
  }
}

function extractApiEndpoints(project: Project, apiRoot: string): FeatureApiEndpoint[] {
  const endpoints: FeatureApiEndpoint[] = [];
  if (!existsSync(apiRoot)) return endpoints;

  const files = project.addSourceFilesAtPaths(join(apiRoot, 'src', 'features', '**', 'routes.ts'));
  for (const sf of files) {
    const rel = relative(join(apiRoot, 'src', 'features'), sf.getFilePath()).replaceAll('\\', '/');
    const featureName = rel.split('/')[0] ?? 'unknown';

    const routeDefs = new Map<string, { method: string; path: string }>();
    for (const varDecl of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      const init = varDecl.getInitializer();
      if (!init || !Node.isCallExpression(init)) continue;
      if (init.getExpression().getText() !== 'createRoute') continue;
      const arg = init.getArguments()[0];
      if (!arg || !Node.isObjectLiteralExpression(arg)) continue;
      const method = extractStaticString(getObjectProp(arg, 'method'));
      const path = extractStaticString(getObjectProp(arg, 'path'));
      if (method && path) {
        routeDefs.set(varDecl.getName(), { method: method.toUpperCase(), path });
      }
    }

    const rolesByRouteVar = new Map<string, string[]>();
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression();
      if (!Node.isPropertyAccessExpression(expr)) continue;
      if (expr.getName() !== 'openapi') continue;
      const args = call.getArguments();
      const routeArg = args[0];
      if (!routeArg) continue;

      let routeKey: string | null = null;
      let inlineRoute: { method: string; path: string } | null = null;
      if (Node.isIdentifier(routeArg)) {
        routeKey = routeArg.getText();
      } else if (Node.isCallExpression(routeArg) && routeArg.getExpression().getText() === 'createRoute') {
        const cfg = routeArg.getArguments()[0];
        if (cfg && Node.isObjectLiteralExpression(cfg)) {
          const method = extractStaticString(getObjectProp(cfg, 'method'));
          const path = extractStaticString(getObjectProp(cfg, 'path'));
          if (method && path) inlineRoute = { method: method.toUpperCase(), path };
        }
      }

      const roles: string[] = [];
      for (const arg of args.slice(1)) {
        for (const innerCall of arg.getDescendantsOfKind(SyntaxKind.CallExpression)) {
          if (innerCall.getExpression().getText() === 'requireRole') {
            roles.push(...extractStringArray(innerCall.getArguments()[0]));
          }
        }
        if (Node.isCallExpression(arg) && arg.getExpression().getText() === 'requireRole') {
          roles.push(...extractStringArray(arg.getArguments()[0]));
        }
      }

      if (routeKey && routeDefs.has(routeKey)) {
        rolesByRouteVar.set(routeKey, roles);
      } else if (inlineRoute) {
        endpoints.push({
          method: inlineRoute.method,
          path: inlineRoute.path,
          roles: [...new Set(roles)],
          feature: featureName,
        });
      }
    }

    for (const [varName, def] of routeDefs.entries()) {
      endpoints.push({
        method: def.method,
        path: def.path,
        roles: [...new Set(rolesByRouteVar.get(varName) ?? [])],
        feature: featureName,
      });
    }
  }

  return endpoints.sort((a, b) => `${a.path}:${a.method}`.localeCompare(`${b.path}:${b.method}`));
}

export function extractFeatureMap(cwd: string): FeatureMap {
  const roles = readRolesConfig(cwd);
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      jsx: 4,
      target: 99,
      module: 99,
      moduleResolution: 100,
    },
  });

  const webSrcRoot = resolve(cwd, 'apps', 'web', 'src');
  const apiRoot = resolve(cwd, 'apps', 'api');

  const allApis = extractApiEndpoints(project, apiRoot);

  const features: FeatureEntry[] = [];
  if (existsSync(webSrcRoot)) {
    project.addSourceFilesAtPaths(join(webSrcRoot, '**', '*.{ts,tsx}'));
    const routeFiles = project
      .getSourceFiles()
      .filter((sf) => {
        const p = resolve(sf.getFilePath()).replaceAll('\\', '/');
        return p.includes('/apps/web/src/routes/') && !p.endsWith('/__root.tsx');
      });

    for (const sf of routeFiles) {
      const calls = sf.getDescendantsOfKind(SyntaxKind.CallExpression);
      for (const call of calls) {
        const inner = call.getExpression();
        if (!Node.isCallExpression(inner)) continue;
        if (inner.getExpression().getText() !== 'createFileRoute') continue;

        const routePath = extractStaticString((inner as CallExpression).getArguments()[0]);
        const configObj = call.getArguments()[0];
        if (!routePath || !configObj || !Node.isObjectLiteralExpression(configObj)) continue;

        const staticDataInit = getObjectProp(configObj, 'staticData');
        if (!staticDataInit || !Node.isObjectLiteralExpression(staticDataInit)) continue;

        const featureId = extractStaticString(getObjectProp(staticDataInit, 'featureId'));
        const title = extractStaticString(getObjectProp(staticDataInit, 'title'));
        const seedScenario = extractStaticString(getObjectProp(staticDataInit, 'seedScenario'));
        const allowedRoles = extractStringArray(getObjectProp(staticDataInit, 'allowedRoles'));

        if (!featureId || !title || !seedScenario) continue;

        const deniedRoles = roles.filter((r) => !allowedRoles.includes(r));
        const uiMap = new Map<string, FeatureUiElement>();
        collectJsxTestIds(sf, webSrcRoot, new Set<string>(), uiMap);

        const featurePrefix = featureId.split('.')[0] ?? featureId;
        const relatedApis = allApis.filter(
          (api) =>
            api.feature === featurePrefix ||
            api.feature === `${featurePrefix}s` ||
            `${api.feature}s` === featurePrefix,
        );

        features.push({
          id: featureId,
          title,
          route: routePath,
          allowedRoles,
          deniedRoles,
          seedScenario,
          sourceFile: relative(cwd, sf.getFilePath()).replaceAll('\\', '/'),
          ui: [...uiMap.values()].sort((a, b) => a.testId.localeCompare(b.testId)),
          apis: relatedApis,
        });
      }
    }
  }

  features.sort((a, b) => a.id.localeCompare(b.id));

  return {
    schemaVersion: 1,
    roles,
    features,
    allApis,
  };
}
