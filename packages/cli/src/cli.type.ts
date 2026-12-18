import { z } from 'zod';
import {
  type DirectoryPath,
  type ExecRunner,
  type ExitCode,
} from './runner.type.js';

export const StreamTextSchema = z.string().brand<'StreamText'>();

export type StreamText = z.infer<typeof StreamTextSchema>;

export const CliArgSchema = z.string().brand<'CliArg'>();

export type CliArg = z.infer<typeof CliArgSchema>;

export type CliIo = {
  readonly stdout: (text: StreamText) => void;
  readonly stderr: (text: StreamText) => void;
  readonly setExitCode: (code: ExitCode) => void;
  readonly cwd?: DirectoryPath;
  readonly exec?: ExecRunner;
};
