/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'domain-not-to-pi',
      comment: 'packages/domain must not depend on Pi or runtime-pi (v0.7 C2).',
      severity: 'error',
      from: { path: '^packages/domain/' },
      to: { path: '(^packages/runtime-pi/|^@earendil-works/pi-|node_modules/@earendil-works/pi-)' },
    },
    {
      name: 'only-runtime-pi-imports-pi',
      comment: 'Only packages/runtime-pi may import @earendil-works/pi-* (v0.7 C2).',
      severity: 'error',
      from: { path: '^packages/', pathNot: '^packages/runtime-pi/' },
      to: { path: '(^@earendil-works/pi-|node_modules/@earendil-works/pi-)' },
    },
    {
      name: 'no-dsh-runtime',
      comment: 'No package may import @deepseek-ai/* runtime dependencies (v0.7 C3).',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '(^@deepseek-ai/|node_modules/@deepseek-ai/)' },
    },
    {
      name: 'renderer-no-node-builtins',
      comment: 'Electron renderer must not import Node builtins directly.',
      severity: 'error',
      from: { path: '^apps/desktop/renderer/' },
      to: { path: '^node:' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
}
