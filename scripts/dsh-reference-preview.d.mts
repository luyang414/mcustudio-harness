export function prepareLocalReferenceAssets(options?: { localHost?: boolean }): Promise<{
  count: number
  handle(request: Request): Promise<Response>
}>
