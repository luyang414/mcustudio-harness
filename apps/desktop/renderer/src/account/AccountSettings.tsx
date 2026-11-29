import type { AccountApi } from '../../../src/account-contract.js'
import { AccountView } from './AccountView'

/** DSH 设置页的账号分区：没有登录时也只显示可选登录/注册表单。 */
export function AccountSettings() {
  const host = (window as unknown as { localDshHost?: { account?: AccountApi } }).localDshHost
  if (host?.account === undefined) {
    return <section aria-label="账号"><p>当前桌面版本未提供账号接口。</p></section>
  }
  return <AccountView api={host.account} />
}
