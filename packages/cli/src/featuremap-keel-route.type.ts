import type { Node } from 'ts-morph';
import type { ApiExtraction } from './featuremap.type.ts';

export type RouteFactoryName = 'keelPublicRoute' | 'keelRoute' | 'keelMutationRoute';

export type RouteFactoryReference =
  | { readonly kind: 'factory'; readonly factory: RouteFactoryName; readonly node: Node }
  | { readonly kind: 'namespace'; readonly node: Node };

export type RouteFilePath = string;

export type RouteFeatureKey = string;

export type RouteFileScope = {
  readonly filePath: RouteFilePath;
  readonly feature: RouteFeatureKey;
};

export type ApiFileExtraction = ApiExtraction & {
  readonly filePath: RouteFilePath;
};
