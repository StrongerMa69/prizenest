import { defineConfig } from 'vite';

// Official AnomaPay SDK hosting rule: exclude arm-bindings from dep
// pre-bundling (prevents dev CompileError); `vite build` emits the
// .wasm binary natively. base matches the GitHub Pages subpath.
export default defineConfig({
  base: '/prizenest/',
  optimizeDeps: { exclude: ['@anomaorg/arm-bindings'] },
});
