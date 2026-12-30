import { posix } from 'node:path';
import { isTypeFile, normalizeFilename } from './ast.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;

const QA_DIRECTORY_PATTERN = /(?:^|\/)__qa\//;

const API_SOURCE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?[jt]sx?$/;

const API_ROUTE_PATTERN =
  /(?:^|\/)apps\/api\/src\/(?:adapter\/presentation\/routes\/.+|features\/(?:.+\/)?routes)\.[cm]?[jt]sx?$/;

const API_USECASE_PATTERN = /(?:^|\/)apps\/api\/src\/usecase\/.+\.[cm]?[jt]sx?$/;

const WEB_SOURCE_PATTERN = /(?:^|\/)apps\/web\/src\/.+\.[cm]?[jt]sx?$/;

const WEB_FEATURE_API_FILE_PATTERN = /(?:^|\/)apps\/web\/src\/features\/[^/]+\/api\.[cm]?[jt]sx?$/;

const WEB_FEATURE_API_MODULE_PATTERN = /(?:^|[/@~#])features\/[^/]+\/api$/;

const SOURCE_EXTENSION_PATTERN = /\.[cm]?[jt]sx?$/;

const QUERY_OR_FRAGMENT_PATTERN = /(?!^)[?#].*$/;

const newFileMatcher =
  (pattern: RegExp) =>
  (filename: string): boolean =>
    pattern.test(normalizeFilename(filename));

export const isTestFile = newFileMatcher(TEST_FILE_PATTERN);

export const isDeclarationFile = newFileMatcher(DECLARATION_FILE_PATTERN);

export const isQaFile = newFileMatcher(QA_DIRECTORY_PATTERN);

export const isApiSourceFile = newFileMatcher(API_SOURCE_PATTERN);

export const isApiRouteFile = newFileMatcher(API_ROUTE_PATTERN);

export const isApiUsecaseFile = newFileMatcher(API_USECASE_PATTERN);

export const isWebSourceFile = newFileMatcher(WEB_SOURCE_PATTERN);

export const isWebFeatureApiFile = newFileMatcher(WEB_FEATURE_API_FILE_PATTERN);

export const isApiProductionFile = (filename: string): boolean =>
  isApiSourceFile(filename) &&
  !isTestFile(filename) &&
  !isTypeFile(filename) &&
  !isDeclarationFile(filename);

export const extractRelativeSegment = (filePath: string, marker: `${string}/`): string | null => {
  const normalized = normalizeFilename(filePath);
  const directory = marker.replace(/^\/+/, '');
  if (directory === '') {
    return null;
  }
  const bounded = `/${directory}`;
  const idx = normalized.lastIndexOf(bounded);
  if (idx !== -1) {
    return normalized.slice(idx + bounded.length);
  }
  return normalized.startsWith(directory) ? normalized.slice(directory.length) : null;
};

export const resolveModulePath = ({
  filename,
  source,
}: {
  readonly filename: string;
  readonly source: string;
}): string => {
  const base = source.startsWith('.') ? posix.dirname(normalizeFilename(filename)) : '';
  const path = source.replace(QUERY_OR_FRAGMENT_PATTERN, '');
  return posix.join(base, path).replace(SOURCE_EXTENSION_PATTERN, '');
};

export const isWebFeatureApiSource = (reference: {
  readonly filename: string;
  readonly source: string;
}): boolean => WEB_FEATURE_API_MODULE_PATTERN.test(resolveModulePath(reference));
