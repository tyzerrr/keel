import type { Linter } from 'eslint';

interface RestrictedSyntax {
  readonly selector: string;
  readonly message: string;
}

interface RestrictedImportPath {
  readonly name: string;
  readonly importNames?: readonly string[];
  readonly allowTypeImports?: boolean;
  readonly message: string;
}

type RestrictedImportPattern =
  | { readonly group: readonly string[]; readonly message: string }
  | { readonly regex: string; readonly message: string };

interface RestrictedProperty {
  readonly object?: string;
  readonly property: string;
  readonly message: string;
}

interface RestrictedGlobal {
  readonly name: string;
  readonly message: string;
}

export interface RestrictionGroup {
  readonly name: string;
  readonly scope: 'all' | 'non-test' | 'type';
  readonly syntax?: readonly RestrictedSyntax[];
  readonly importPaths?: readonly RestrictedImportPath[];
  readonly importPatterns?: readonly RestrictedImportPattern[];
  readonly properties?: readonly RestrictedProperty[];
  readonly globals?: readonly RestrictedGlobal[];
  readonly rules?: Linter.RulesRecord;
}

export interface Exemption {
  readonly files: readonly string[];
  readonly exempt:
    | { readonly group: string }
    | { readonly rule: string; readonly names?: readonly string[] };
  readonly reason: string;
}

type FilePatterns = readonly (string | readonly string[])[];

export declare const crossCuttingGroups: readonly RestrictionGroup[];

export declare const newFileIntersection: (
  files: FilePatterns,
  narrowingFiles: FilePatterns,
) => string[][];

export declare const newRestrictionConfigs: (options: {
  readonly files: FilePatterns;
  readonly ignores?: readonly string[];
  readonly groups?: readonly RestrictionGroup[];
  readonly exemptGroupNames?: readonly string[];
}) => Linter.Config[];

export declare const newExemptionConfigs: (exemptions: readonly Exemption[]) => Linter.Config[];

export declare const crossCuttingConfigs: Linter.Config[];
