import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(import.meta.dirname, '..');
const consumerPath = resolve(packageRoot, 'src/consumer-fixture.ts');
const COMPILE_TIMEOUT_MS = 60_000;

const readBuildOptions = (): ts.CompilerOptions => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    resolve(packageRoot, 'tsconfig.build.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  if (parsed === undefined) {
    throw new Error('tsconfig.build.json を読めませんでした');
  }
  return parsed.options;
};

const compileConsumer = (code: string): readonly string[] => {
  const compilerOptions: ts.CompilerOptions = {
    ...readBuildOptions(),
    noEmit: true,
    noUncheckedSideEffectImports: true,
    types: [],
  };
  const host = ts.createCompilerHost(compilerOptions);
  const program = ts.createProgram([consumerPath], compilerOptions, {
    ...host,
    fileExists: (fileName) => fileName === consumerPath || host.fileExists(fileName),
    getSourceFile: (fileName, languageVersion) =>
      fileName === consumerPath
        ? ts.createSourceFile(fileName, code, languageVersion)
        : host.getSourceFile(fileName, languageVersion),
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, ' '));
};

describe('@keel/ui/styles.css の型宣言', () => {
  it(
    '公開した CSS の副作用 import は型エラーにならない',
    () => {
      expect(compileConsumer("import '@keel/ui/styles.css';\n")).toEqual([]);
    },
    COMPILE_TIMEOUT_MS,
  );

  it(
    '存在しない CSS の副作用 import は型エラーになる',
    () => {
      expect(compileConsumer("import '@keel/ui/nonexistent.css';\n")).toEqual([
        expect.stringContaining("'@keel/ui/nonexistent.css'"),
      ]);
    },
    COMPILE_TIMEOUT_MS,
  );
});
