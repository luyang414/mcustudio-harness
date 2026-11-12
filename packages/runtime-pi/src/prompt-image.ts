import { resizeImage } from '@earendil-works/pi-coding-agent'

/** Use Pi's decoder and default resize behavior before accepting a desktop upload. */
export function normalizeCodingImage(bytes: Uint8Array, mimeType: string) {
  return resizeImage(bytes, mimeType)
}
