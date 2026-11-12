/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'only-runtime-pi-imports-pi',
      comment: 'Only packages/runtime-pi may import @earendil-works/pi-*.',
      severity: 'error',
      from: { path: '^(packages|apps)/', pathNot: '^packages/runtime-pi/' },
      to: { path: '(^@earendil-works/pi-|node_modules/@earendil-works/pi-)' },
    },
    {
      name: 'no-dsh-runtime',
      comment: 'No package or app may import @deepseek-ai/* runtime dependencies.',
      severity: 'error',
      from: { path: '^(packages|apps)/' },
      to: { path: '(^@deepseek-ai/|node_modules/@deepseek-ai/)' },
    },
    {
      name: 'renderer-no-node-builtins',
      comment: 'Electron renderer must not import Node builtins directly.',
      severity: 'error',
      from: { path: '^apps/desktop/renderer/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'dsh-client-no-host-or-pi',
      comment: 'The DSH adapter stays browser-only: no Node builtins, Host internals, Pi SDK, or DSH server.',
      severity: 'error',
      from: { path: '^apps/desktop/renderer/src/adapters/' },
      to: {
        path: '(^node:|^apps/agent-host/|^apps/desktop/src/|^packages/(agent-host|runtime-pi|sandbox|event-store|proposal-store|verifier|approval-service|policy-engine)/|^@deepseek-ai/|^@earendil-works/pi-)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
}
