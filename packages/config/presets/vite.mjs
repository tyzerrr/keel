export const KEEL_UI_DEDUPE_PACKAGES = Object.freeze([
  '@tanstack/react-query',
  'neverthrow',
  'react',
  'react-dom',
  'zod',
]);

export const keelVite = () => ({
  name: '@keel/config/vite',
  config: () => ({
    resolve: {
      dedupe: [...KEEL_UI_DEDUPE_PACKAGES],
    },
  }),
});
