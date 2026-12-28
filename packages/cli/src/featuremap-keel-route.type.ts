import type { Node } from 'ts-morph';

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
