import { resizeImage } from '@earendil-works/pi-coding-agent'

/** Optional resize bounds; mirrors Pi's ImageResizeOptions without importing an unexported type. */
export interface NormalizeCodingImageOptions {
  readonly maxWidth?: number
  readonly maxHeight?: number
  readonly maxBytes?: number
  readonly jpegQuality?: number
}

/** Use Pi's decoder and resize behavior before accepting a desktop upload or read_image result. */
export function normalizeCodingImage(bytes: Uint8Array, mimeType: string, options?: NormalizeCodingImageOptions) {
  return resizeImage(bytes, mimeType, options)
}
