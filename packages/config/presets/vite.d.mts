export interface KeelViteConfig {
  readonly resolve: {
    readonly dedupe: string[];
  };
}

export interface KeelVitePlugin {
  readonly name: '@keel/config/vite';
  readonly config: () => KeelViteConfig;
}

export declare const KEEL_UI_DEDUPE_PACKAGES: readonly string[];

export declare const keelVite: () => KeelVitePlugin;
