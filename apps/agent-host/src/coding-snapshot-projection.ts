import {
  boundJournalRecords, projectJournalMessages, summarizeJournalUsage,
  type CodingJournalUsage, type CodingMessageView,
} from '@agent-desktop/desktop-protocol'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import { projectCodingMessages } from './coding-messages.js'

type ProjectionInput = Parameters<typeof projectCodingMessages>
const TAIL_SIZE = 100

const callIds = (entry: HostMessageEntry['message'] | undefined): string[] => entry?.role === 'assistant'
  ? entry.content.flatMap(block => block.type === 'toolCall' ? [block.id] : [])
  : entry?.role === 'toolResult' ? [entry.toolCallId] : []

function mergeUsage(prefixMeasured: boolean, prefixUsage: CodingJournalUsage | undefined, suffix: readonly CodingMessageView[]) {
  const tail = summarizeJournalUsage(suffix)
  if (prefixUsage === undefined) return prefixMeasured ? undefined : tail
  if (tail === undefined) return suffix.some(message => message.usage !== undefined) ? undefined : prefixUsage
  const total = {
    uncachedInputTokens: prefixUsage.uncachedInputTokens + tail.uncachedInputTokens,
    outputTokens: prefixUsage.outputTokens + tail.outputTokens,
    cacheReadTokens: prefixUsage.cacheReadTokens + tail.cacheReadTokens,
    cacheWriteTokens: prefixUsage.cacheWriteTokens + tail.cacheWriteTokens,
  }
  return Object.values(total).every(Number.isSafeInteger) ? total : undefined
}

/** Keep the completed prefix stable while Pi emits deltas in the last user turn. */
export function createCodingSnapshotProjection() {
  type Options = { activeTurnId?: string; activeMessageTurnId?: string;
    changesByTurnId?: ReadonlySet<string>; changesRevision?: number }
  const build = (history: ProjectionInput[0], active: boolean, metadata: ProjectionInput[4], retries: ProjectionInput[5],
    supportsImages: boolean, options: Options) => {
    let split = history.length - 1
    while (split > 0 && history[split]?.message.role !== 'user') split--
    // A system patch immediately before the user belongs to that same turn.
    while (split > 0 && history[split - 1]?.message.role === 'system') split--
    split = Math.max(0, split)
    const prefix = history.slice(0, split)
    const suffix = history.slice(split)
    const earlierCallIds = new Set(prefix.flatMap(entry => callIds(entry.message)))
    const crossesBoundary = suffix.some(entry => callIds(entry.message).some(id => earlierCallIds.has(id)))
    const prefixMessages = projectCodingMessages(prefix, undefined, false, [], metadata, retries, supportsImages, undefined, false)
    // Preserve the full projector's treatment of old failed/aborted steps while
    // a new turn is active. The prefix never contains the active user message.
    const prefixRecords = projectJournalMessages(prefixMessages, undefined,
      { ...(options.activeTurnId === undefined ? {} : { activeTurnId: options.activeTurnId }),
        ...(options.changesByTurnId === undefined ? {} : { changesByTurnId: options.changesByTurnId }) })
    return { history, active, metadata, retries, supportsImages, hasActiveTurn: options.activeTurnId !== undefined,
      changesRevision: options.changesRevision,
      split, suffix, earlierCallIds, crossesBoundary, seqOffset: prefixRecords.length,
      turnOffset: new Set(prefixMessages.map(message => message.turnId)).size,
      createdAt: prefixMessages[0]?.timestamp, prefixUsage: summarizeJournalUsage(prefixMessages),
      prefixMeasured: prefixMessages.some(message => message.usage !== undefined),
      boundedPrefixMessages: prefixMessages.slice(-TAIL_SIZE),
      boundedPrefix: boundJournalRecords(prefixRecords.slice(-TAIL_SIZE)),
    }
  }
  let cache: ReturnType<typeof build> | undefined

  return ([history, live, active, liveCalls, metadata, retries, supportsImages = true]: ProjectionInput, options: Options) => {
    if (cache === undefined || cache.history !== history || cache.active !== active || cache.metadata !== metadata
      || cache.retries !== retries || cache.supportsImages !== supportsImages || cache.hasActiveTurn !== (options.activeTurnId !== undefined)
      || cache.changesRevision !== options.changesRevision) {
      cache = build(history, active, metadata, retries, supportsImages, options)
    }
    const prefix = cache
    const split = prefix.split > 0 && !prefix.crossesBoundary && !callIds(live).some(id => prefix.earlierCallIds.has(id))
      && (options.activeMessageTurnId === undefined || prefix.suffix.find(entry => entry.message.role === 'user')?.id === options.activeMessageTurnId)
    const tail = projectCodingMessages(split ? prefix.suffix : history, live, active, liveCalls, metadata, retries, supportsImages,
      split ? history[prefix.split - 1]?.id : undefined, false)
    const tailRecords = projectJournalMessages(tail, undefined, {
      ...options, seqOffset: split ? prefix.seqOffset : 0, turnOffset: split ? prefix.turnOffset : 0,
    })
    const tailCount = Math.max(0, TAIL_SIZE - tailRecords.length)
    const head = split && tailCount > 0 ? prefix.boundedPrefix.slice(-tailCount) : []
    const total = (split ? prefix.seqOffset : 0) + tailRecords.length
    const usage = split ? mergeUsage(prefix.prefixMeasured, prefix.prefixUsage, tail) : summarizeJournalUsage(tail)
    const messages = (split && tail.length < TAIL_SIZE ? prefix.boundedPrefixMessages.slice(-(TAIL_SIZE - tail.length)) : []).concat(tail.slice(-TAIL_SIZE))
    return { messages, journal: { cursor: total - 1, records: head.concat(boundJournalRecords(tailRecords.slice(-TAIL_SIZE))),
      hasMore: total > TAIL_SIZE, createdAt: (split ? prefix.createdAt : undefined) ?? tail[0]?.timestamp ?? 0,
      ...(usage === undefined ? {} : { usage }),
    } }
  }
}
