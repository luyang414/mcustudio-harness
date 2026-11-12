import { MAX_PROMPT_CHARS } from './constants.js'
import { arrayAt, child, enumAt, fail, idAt, intAt, optionalAt, recordAt, stringAt } from './validation.js'

export const ATTACHMENT_LIMITS = {
  textBytes: 32 * 1024,
  textTotalBytes: 64 * 1024,
  maxImageBytes: 2 * 1024 * 1024,
  maxMessageImageBytes: 4 * 1024 * 1024,
  maxImageDimension: 4096,
  maxImagePixels: 12_000_000,
  maxImagesPerMessage: 4,
  maxFiles: 4,
  mediaTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
} as const
export type CodingImageMediaType = typeof ATTACHMENT_LIMITS.mediaTypes[number]

const reasons = [
  'FILE_NOT_STAGED', 'MODEL_DOES_NOT_SUPPORT_IMAGES', 'INVALID_IMAGE', 'IMAGE_TYPE_MISMATCH',
  'IMAGE_DIMENSION_TOO_LARGE', 'IMAGE_TOO_MANY_PIXELS', 'IMAGE_TOO_LARGE', 'IMAGES_TOO_LARGE',
  'TOO_MANY_IMAGES', 'TEXT_ATTACHMENT_INVALID', 'TEXT_ATTACHMENT_TOO_LARGE', 'TOO_MANY_ATTACHMENTS',
] as const
export type CodingAttachmentError = typeof reasons[number]
export const codingAttachmentErrorAt = (value: unknown, path: string) => enumAt(value, path, reasons)

export interface CodingAttachmentUpload {
  readonly data: string
  readonly name?: string
  readonly mediaType?: CodingImageMediaType
}

export interface CodingFileAttachment {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: number
}

export interface CodingImageAttachment {
  readonly attachmentId: string
  readonly name?: string
  readonly bytes: number
  readonly mediaType: CodingImageMediaType
  readonly width: number
  readonly height: number
}

export type CodingAttachmentRef =
  | { readonly kind: 'file'; readonly attachment: CodingFileAttachment }
  | { readonly kind: 'image'; readonly attachment: CodingImageAttachment }
export type CodingAttachmentStage = (CodingAttachmentRef & { readonly receiptId: string })
  | { readonly kind: 'error'; readonly reason: CodingAttachmentError }
export type CodingImageBytes = { readonly kind: 'imageBytes'; readonly attachment: CodingImageAttachment; readonly data: string }
export type CodingAttachmentResult = CodingAttachmentStage | CodingImageBytes
export type CodingPromptAttachments = { readonly text: string; readonly attachments: readonly CodingAttachmentRef[] }

function base64At(value: unknown, path: string) {
  const data = stringAt(value, path, { max: Math.ceil(ATTACHMENT_LIMITS.maxImageBytes / 3) * 4 })
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data)) fail(path, 'expected base64')
  return data
}

const nameAt = (value: unknown, path: string) => stringAt(value, path, { max: 200 })
const mediaTypeAt = (value: unknown, path: string) => enumAt(value, path, ATTACHMENT_LIMITS.mediaTypes)

export function codingAttachmentUploadAt(value: unknown, path: string): CodingAttachmentUpload {
  const input = recordAt(value, path)
  const name = optionalAt(input['name'], child(path, 'name'), nameAt)
  const mediaType = optionalAt(input['mediaType'], child(path, 'mediaType'), mediaTypeAt)
  return { data: base64At(input['data'], child(path, 'data')),
    ...(name === undefined ? {} : { name }), ...(mediaType === undefined ? {} : { mediaType }) }
}

export function codingFileAttachmentAt(value: unknown, path: string): CodingFileAttachment {
  const input = recordAt(value, path)
  return { attachmentId: idAt(input['attachmentId'], child(path, 'attachmentId')),
    name: nameAt(input['name'], child(path, 'name')), bytes: intAt(input['bytes'], child(path, 'bytes'), { min: 1, max: ATTACHMENT_LIMITS.textBytes }) }
}

export function codingImageAttachmentAt(value: unknown, path: string): CodingImageAttachment {
  const input = recordAt(value, path)
  const name = optionalAt(input['name'], child(path, 'name'), nameAt)
  return { attachmentId: idAt(input['attachmentId'], child(path, 'attachmentId')), ...(name === undefined ? {} : { name }),
    bytes: intAt(input['bytes'], child(path, 'bytes'), { min: 1, max: ATTACHMENT_LIMITS.maxImageBytes }),
    mediaType: mediaTypeAt(input['mediaType'], child(path, 'mediaType')),
    width: intAt(input['width'], child(path, 'width'), { min: 1, max: ATTACHMENT_LIMITS.maxImageDimension }),
    height: intAt(input['height'], child(path, 'height'), { min: 1, max: ATTACHMENT_LIMITS.maxImageDimension }) }
}

export function codingAttachmentResultAt(value: unknown): CodingAttachmentResult {
  const input = recordAt(value, 'result')
  const kind = enumAt(input['kind'], 'result.kind', ['file', 'image', 'imageBytes', 'error'])
  if (kind === 'error') return { kind, reason: codingAttachmentErrorAt(input['reason'], 'result.reason') }
  if (kind === 'imageBytes') return { kind, attachment: codingImageAttachmentAt(input['attachment'], 'result.attachment'), data: base64At(input['data'], 'result.data') }
  const receiptId = idAt(input['receiptId'], 'result.receiptId')
  return kind === 'image' ? { kind, receiptId, attachment: codingImageAttachmentAt(input['attachment'], 'result.attachment') }
    : { kind, receiptId, attachment: codingFileAttachmentAt(input['attachment'], 'result.attachment') }
}

export function codingPromptAttachmentsAt(value: unknown, path: string): CodingPromptAttachments {
  const input = recordAt(value, path)
  const raw = input['attachments']
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ATTACHMENT_LIMITS.maxFiles) fail(child(path, 'attachments'), 'invalid attachment count')
  const attachments = arrayAt(raw, child(path, 'attachments'), (value, field): CodingAttachmentRef => {
    const item = recordAt(value, field)
    return enumAt(item['kind'], child(field, 'kind'), ['file', 'image']) === 'file'
      ? { kind: 'file', attachment: codingFileAttachmentAt(item['attachment'], child(field, 'attachment')) }
      : { kind: 'image', attachment: codingImageAttachmentAt(item['attachment'], child(field, 'attachment')) }
  })
  return { text: stringAt(input['text'], child(path, 'text'), { min: 0, max: MAX_PROMPT_CHARS }), attachments }
}
