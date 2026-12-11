import { defineConfig } from 'vite';

export default defineConfig({
  // The app uses native ES modules. Keep the offline runtime free of injected polyfills.
  build: { modulePreload: { polyfill: false } },
});
