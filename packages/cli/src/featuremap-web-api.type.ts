import type { InvalidArgumentError } from '@keel/runtime';
import type { Result } from 'neverthrow';
import type { ExportDeclaration, ImportDeclaration, SourceFile } from 'ts-morph';
import type { FeatureApiCall } from './featuremap.type.ts';

export type WebApiCallName = 'apiGet' | 'apiMutation';

export type WebApiFilePath = string;

export type WebApiFile = {
  readonly sourceFile: SourceFile;
  readonly filePath: WebApiFilePath;
};

export type WebApiFileScope = WebApiFile & {
  readonly resolveApiFile: (
    declaration: ImportDeclaration | ExportDeclaration,
  ) => Result<WebApiFile | undefined, InvalidArgumentError>;
};

export type FeatureApiCallsResult = Result<readonly FeatureApiCall[], InvalidArgumentError>;
