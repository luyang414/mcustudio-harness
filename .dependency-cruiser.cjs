/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'packages-no-app-imports',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'desktop-main-no-host-business-imports',
      severity: 'error',
      from: { path: '^apps/desktop/src/' },
      to: { path: '^apps/agent-host/src/(?!process[.]ts$)' },
    },
    {
      name: 'desktop-no-load-host-process',
      comment: 'Desktop Main resolves the utility process entry as a path for Electron to launch.',
      severity: 'error',
      from: { path: '^apps/desktop/src/' },
      to: { path: '^apps/agent-host/src/process[.]ts$' },
    },
    {
      name: 'desktop-host-imports-resolve',
      severity: 'error',
      from: { path: '^(apps|packages)/', pathNot: '^(apps|packages)/[^/]+/(lib|renderer-dist)/' },
      to: { path: '^@agent-desktop/desktop-host(?:/|$)', couldNotResolve: true },
    },
    {
      name: 'workspace-fs-no-agent-host',
      severity: 'error',
      from: { path: '^packages/workspace-fs/' },
      to: { path: '(^packages/agent-host/|(^|node_modules/)@agent-desktop/agent-host(?:/|$))' },
    },
    {
      name: 'coding-knowledge-no-coding-runtime',
      comment: 'Knowledge uses the shared Coding context validator to keep the runtime dependency one-way.',
      severity: 'error',
      from: { path: '^packages/desktop-protocol/src/coding-knowledge[.]ts$' },
      to: { path: '^packages/desktop-protocol/src/coding[.]ts$', dependencyTypesNot: ['type-only'] },
    },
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
    baseline: { staleEntriesSeverity: 'error' },
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
}
