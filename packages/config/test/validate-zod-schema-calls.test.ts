import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const packagesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FUNCTION_NAME = 'validateZodSchema';
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const CONTROL_TIMEOUT_MS = 60_000;
const SCAN_TIMEOUT_MS = 120_000;

type Call = { readonly place: string; readonly resultType: string };

type Report = {
  readonly name: string;
  readonly calls: readonly Call[];
  readonly importsWithoutCalls: readonly string[];
};

const listDirectoriesWith = (fileName: string): readonly string[] =>
  readdirSync(packagesDir).filter((name) => existsSync(join(packagesDir, name, fileName)));

const listScannedPackages = (): readonly string[] => listDirectoriesWith('tsconfig.json');

const readConfig = (packageDir: string): ts.ParsedCommandLine => {
  const configPath = join(packageDir, 'tsconfig.json');
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  if (parsed === undefined) {
    throw new Error(`${configPath} を読めませんでした`);
  }
  return parsed;
};

const isTargetSignature = ({ declaration }: ts.Signature): boolean =>
  declaration !== undefined &&
  ts.isVariableDeclaration(declaration.parent) &&
  declaration.parent.name.getText() === FUNCTION_NAME;

const describeResultType = (checker: ts.TypeChecker, signature: ts.Signature): string => {
  const valueType = checker.getReturnTypeOfSignature(signature).aliasTypeArguments?.[0];
  return valueType === undefined ? '不明' : checker.typeToString(valueType);
};

const listNodes = (root: ts.Node): readonly ts.Node[] => {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return nodes;
};

const isNamePath = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) || (ts.isPropertyAccessExpression(node) && isNamePath(node.expression));

const isTargetCall = (checker: ts.TypeChecker, { expression }: ts.CallExpression): boolean =>
  isNamePath(expression) &&
  checker.getTypeAtLocation(expression).getCallSignatures().some(isTargetSignature);

const isTargetImport = (node: ts.Node): boolean =>
  ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === FUNCTION_NAME;

const inspectFile = (checker: ts.TypeChecker, source: ts.SourceFile, baseDir: string) => {
  const nodes = listNodes(source);
  const file = relative(baseDir, source.fileName).split(sep).join('/');
  const calls = nodes.filter(ts.isCallExpression).flatMap((node): readonly Call[] => {
    const signature = isTargetCall(checker, node) ? checker.getResolvedSignature(node) : undefined;
    if (signature === undefined) {
      return [];
    }
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    return [{ place: `${file}:${line + 1}`, resultType: describeResultType(checker, signature) }];
  });
  return { file, calls, imported: nodes.some(isTargetImport) };
};

const inspectProgram = (program: ts.Program, name: string, packageDir: string): Report => {
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter(
      ({ fileName, isDeclarationFile }) =>
        !isDeclarationFile &&
        fileName.startsWith(`${packageDir}/`) &&
        !fileName.includes('/node_modules/'),
    )
    .map((source) => inspectFile(checker, source, packageDir));
  return {
    name,
    calls: files.flatMap(({ calls }) => calls),
    importsWithoutCalls: files
      .filter(({ calls, imported }) => imported && calls.length === 0)
      .map(({ file }) => file),
  };
};

const inspectPackages = (names: readonly string[]): readonly Report[] => {
  const declarationFiles = new Map<string, ts.SourceFile | undefined>();
  return names.map((name) => {
    const packageDir = join(packagesDir, name);
    const { fileNames, options } = readConfig(packageDir);
    const host = ts.createCompilerHost(options);
    const program = ts.createProgram(fileNames, options, {
      ...host,
      getSourceFile: (fileName, languageVersion) => {
        if (!DECLARATION_FILE.test(fileName)) {
          return host.getSourceFile(fileName, languageVersion);
        }
        if (!declarationFiles.has(fileName)) {
          declarationFiles.set(fileName, host.getSourceFile(fileName, languageVersion));
        }
        return declarationFiles.get(fileName);
      },
    });
    return inspectProgram(program, name, packageDir);
  });
};

const listProblems = (reports: readonly Report[]): readonly string[] => [
  ...(reports.every(({ calls }) => calls.length === 0)
    ? [`${FUNCTION_NAME} の呼び出しが 1 件も見つかりません`]
    : []),
  ...reports.flatMap(({ name, calls, importsWithoutCalls }) => [
    ...importsWithoutCalls.map(
      (file) =>
        `${name}/${file}: ${FUNCTION_NAME} を import しているのに、型を調べられた呼び出しがありません（pnpm build を先に実行してください）`,
    ),
    ...calls
      .filter(({ resultType }) => resultType === 'any' || resultType === '不明')
      .map(({ place, resultType }) => `${name}/${place}: 結果の型が ${resultType} です`),
  ]),
];

describe('validateZodSchema の呼び出しの結果の型', () => {
  it(
    '全パッケージで、any になる呼び出しが 0 件である',
    () => {
      expect(listProblems(inspectPackages(listScannedPackages()))).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  it('packages/ のパッケージを、1 つも漏らさずに調べる', () => {
    expect(listScannedPackages()).toEqual(listDirectoriesWith('package.json'));
  });
});

describe('any の数え方の対照', () => {
  const runtimeDir = join(packagesDir, 'runtime');
  const declarationPath = join(runtimeDir, 'src', 'control-declaration.ts');
  const callsPath = join(runtimeDir, 'src', 'control-calls.ts');

  const inspectControl = (declaration: string, calls: readonly string[]): Report => {
    const files = new Map([
      [
        declarationPath,
        [
          "import type { Result } from 'neverthrow';",
          "import type { z } from 'zod';",
          declaration,
        ].join('\n'),
      ],
      [callsPath, calls.join('\n')],
    ]);
    const { options } = readConfig(runtimeDir);
    const host = ts.createCompilerHost(options);
    const program = ts.createProgram([callsPath], options, {
      ...host,
      fileExists: (fileName) => files.has(fileName) || host.fileExists(fileName),
      readFile: (fileName) => files.get(fileName) ?? host.readFile(fileName),
      getSourceFile: (fileName, languageVersion) => {
        const text = files.get(fileName);
        return text === undefined
          ? host.getSourceFile(fileName, languageVersion)
          : ts.createSourceFile(fileName, text, languageVersion);
      },
    });
    return inspectProgram(program, 'control', runtimeDir);
  };

  const INFERRED_FROM_OUTPUT =
    'export declare const validateZodSchema: <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown) => Result<T, Error>;';

  it(
    'スキーマの出力から T を推論する宣言では、ブランドつきのスキーマの呼び出しだけを any と数える',
    () => {
      const report = inspectControl(INFERRED_FROM_OUTPUT, [
        "import { z } from 'zod';",
        "import { validateZodSchema } from './control-declaration.ts';",
        "validateZodSchema(z.string().brand<'X'>(), 'keel');",
        "validateZodSchema(z.string(), 'keel');",
      ]);

      expect(report.calls).toEqual([
        { place: 'src/control-calls.ts:3', resultType: 'any' },
        { place: 'src/control-calls.ts:4', resultType: 'string' },
      ]);
      expect(listProblems([report])).toEqual([
        'control/src/control-calls.ts:3: 結果の型が any です',
      ]);
    },
    CONTROL_TIMEOUT_MS,
  );

  it(
    '別名の import・名前空間の import・変数への代入を通した呼び出しも拾う',
    () => {
      const report = inspectControl(INFERRED_FROM_OUTPUT, [
        "import { z } from 'zod';",
        "import { validateZodSchema as renamed } from './control-declaration.ts';",
        "import * as namespace from './control-declaration.ts';",
        'const assigned = renamed;',
        "renamed(z.string().brand<'X'>(), 'keel');",
        "namespace.validateZodSchema(z.string().brand<'X'>(), 'keel');",
        "assigned(z.string().brand<'X'>(), 'keel');",
      ]);

      expect(listProblems([report])).toEqual([
        'control/src/control-calls.ts:5: 結果の型が any です',
        'control/src/control-calls.ts:6: 結果の型が any です',
        'control/src/control-calls.ts:7: 結果の型が any です',
      ]);
    },
    CONTROL_TIMEOUT_MS,
  );

  it(
    '結果が Result でない宣言は、不明と報告する',
    () => {
      const report = inspectControl(
        'export declare const validateZodSchema: (schema: z.ZodTypeAny, value: unknown) => any;',
        [
          "import { z } from 'zod';",
          "import { validateZodSchema } from './control-declaration.ts';",
          "validateZodSchema(z.string(), 'keel');",
        ],
      );

      expect(listProblems([report])).toEqual([
        'control/src/control-calls.ts:3: 結果の型が 不明 です',
      ]);
    },
    CONTROL_TIMEOUT_MS,
  );

  it.each([
    ['そのままの名前', 'validateZodSchema', 'validateZodSchema'],
    ['別名', 'validateZodSchema as renamed', 'renamed'],
  ])(
    '宣言を読めない import は、0 件として通さない: %s',
    (_name, specifier, callee) => {
      const report = inspectControl('', [
        "import { z } from 'zod';",
        `import { ${specifier} } from './missing-declaration.ts';`,
        `${callee}(z.string().brand<'X'>(), 'keel');`,
      ]);

      expect(listProblems([report])).toEqual([
        'validateZodSchema の呼び出しが 1 件も見つかりません',
        'control/src/control-calls.ts: validateZodSchema を import しているのに、型を調べられた呼び出しがありません（pnpm build を先に実行してください）',
      ]);
    },
    CONTROL_TIMEOUT_MS,
  );

  it('呼び出しの総数が 0 なら、問題として報告する', () => {
    expect(listProblems([{ name: 'control', calls: [], importsWithoutCalls: [] }])).toEqual([
      'validateZodSchema の呼び出しが 1 件も見つかりません',
    ]);
  });
});
