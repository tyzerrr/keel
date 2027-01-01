import type { ProjectPath } from './lint-config.type.ts';
import type { CheckResult, CommandName } from './runner.type.ts';
import type { PackageVersion } from './verify.type.ts';

export type KeelTypeScript = {
  readonly command: CommandName;
  readonly version: PackageVersion;
};

export type TsconfigOutcome = {
  readonly tsconfig: ProjectPath;
  readonly check: CheckResult;
};
