/** Host 服务入口（装配 + 帧循环）。 */

export * from './service.js'
export {
  assertContractSemantics,
  commandKey,
  ContractLoadError,
  contractPathEscapes,
  loadWorkspaceContract,
} from './contract.js'
export {
  runHostProcess,
  serveHostProcess,
  type HostPort,
  type HostProcessHandle,
  type HostProcessOptions,
} from './entry.js'
