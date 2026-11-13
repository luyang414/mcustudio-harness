/**
 * Providers settings section plugin (browser half). Registers the McuStudio
 * "providers" section and binds it to the local DSH transport's generic
 * `providers/call` endpoint. Lives outside the generated Remote system on
 * purpose: the Host is the Pi agent host, not a DSH typert Host.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pull the settings.section slot + cordis ctx.connection merges.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { ProvidersSection } from './ProvidersSection.tsx'
import type { ProviderRequestView, ProvidersInjected } from './ProvidersSection.tsx'
import { en, zh, type ProvidersKey } from './locales.ts'

export type { ProvidersInjected, ProviderRequestView } from './ProvidersSection.tsx'
export type { ProvidersKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.providers': ProvidersKey
  }
}

const NS = 'settings.providers'

export const inject = ['slots', 'locale', 'connection']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-providers: copy dictionaries')
  const t = ctx.locale.bind(NS) as ProvidersInjected['t']

  const call = async (request: ProviderRequestView): Promise<unknown> => {
    const result = await ctx.connection.rpc.call('/api', 'providers/call', { args: request })
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'providers',
    order: 20,
    label: () => (t as (k: ProvidersKey) => string)('nav'),
    locale: NS,
    inject: (): ProvidersInjected => ({ call, t }),
  }, ProvidersSection))
}
