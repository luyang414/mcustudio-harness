/**
 * 工作区图片读取：格式识别、路径边界、尺寸/字节预算与 Pi 图片规范化。
 * 这里不依赖桌面协议，避免把桌面 DTO 反向带入 Coding 工具包。
 */
import { readFileSync, statSync } from 'node:fs'
import { extname, relative } from 'node:path'
import { imageDimensionsFromData } from 'image-dimensions'
import { neutralizeReservedMarkers, normalizeCodingImage } from '@agent-desktop/runtime-pi'
import { workspacePath } from '@agent-desktop/workspace-fs'

/** 与桌面附件单图上限保持一致；避免把超大图片写入 Pi 会话历史。 */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_IMAGE_DIMENSION = 4096
export const MAX_IMAGE_PIXELS = 12_000_000

export type WorkspaceImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const IMAGE_EXTENSIONS: Readonly<Record<string, WorkspaceImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function isWorkspaceImageMediaType(value: string): value is WorkspaceImageMediaType {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp' || value === 'image/gif'
}

export interface WorkspaceImageResult {
  /** 工作区相对路径，使用 `/` 分隔；用于模型可见 envelope。 */
  readonly path: string
  /** 绝对路径，用于 DSH 文件卡和打开文件。 */
  readonly absolutePath: string
  readonly mediaType: WorkspaceImageMediaType
  readonly data: string
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly originalDimensions?: { readonly width: number; readonly height: number }
}

function displayPath(root: string, absolute: string): string {
  return relative(root, absolute).replaceAll('\\', '/') || '.'
}

function matchesBytes(data: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, index) => data[offset + index] === byte)
}

function matchesAscii(data: Uint8Array, offset: number, value: string): boolean {
  if (data.byteLength < offset + value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (data[offset + index] !== value.charCodeAt(index)) return false
  }
  return true
}

/** Identify a supported image from its file signature, independent of the file name. */
export function sniffImageMediaType(data: Uint8Array): WorkspaceImageMediaType | undefined {
  if (matchesBytes(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (matchesBytes(data, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

/** Format the model-facing envelope understood by DSH's read_image card. */
export function formatImageReadOutput(path: string, image: Pick<WorkspaceImageResult, 'mediaType' | 'bytes' | 'width' | 'height' | 'originalDimensions'>): string {
  const envelopePath = neutralizeReservedMarkers(path).replace(/[<>\r\n]/gu, '?')
  let scaled = ''
  if (image.originalDimensions !== undefined) {
    const x = (image.originalDimensions.width / image.width).toFixed(2)
    const y = (image.originalDimensions.height / image.height).toFixed(2)
    const advice = x === y
      ? `multiply coordinates by ${x}`
      : `multiply x coordinates by ${x} and y coordinates by ${y}`
    scaled = ` (downscaled from ${image.originalDimensions.width}x${image.originalDimensions.height} px; ${advice} to locate features in the original file)`
  }
  return `<path>${envelopePath}</path>
<type>image</type>
<content>
${image.mediaType} image, ${image.width}x${image.height} px, ${image.bytes} bytes${scaled}
</content>`
}

/**
 * Read one image inside the workspace. The extension declares a preferred type;
 * bytes are still sniffed and normalized by Pi, so a renamed or extension-less
 * file cannot bypass image validation.
 */
export async function readWorkspaceImage(
  root: string,
  inputPath: string,
  options: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<WorkspaceImageResult> {
  if (inputPath.trim() === '') throw new Error('file_path must be a non-empty string')
  const absolute = workspacePath(root, inputPath)
  if (options.signal?.aborted) throw new Error('read aborted')
  const info = statSync(absolute)
  if (info.isDirectory()) throw new Error('path is a directory')
  if (!info.isFile()) throw new Error('path is not a regular file')
  const cap = options.maxBytes ?? MAX_IMAGE_BYTES
  if (!Number.isSafeInteger(cap) || cap < 1) throw new Error('maxBytes must be a positive integer')
  if (info.size > cap) throw new Error(`image is larger than ${cap} bytes`)

  const extension = extname(inputPath).toLowerCase()
  const declared = IMAGE_EXTENSIONS[extension]
  if (declared === undefined && extension !== '') {
    throw new Error(`unsupported image extension: ${extension}; read_image accepts PNG/JPEG/WebP/GIF`)
  }

  const raw = readFileSync(absolute)
  if (raw.byteLength > cap) throw new Error(`image is larger than ${cap} bytes`)
  if (options.signal?.aborted) throw new Error('read aborted')
  const sniffed = sniffImageMediaType(raw)
  if (sniffed === undefined) {
    throw new Error('file content is not a supported PNG/JPEG/WebP/GIF image')
  }
  if (declared !== undefined && declared !== sniffed) {
    throw new Error(`image extension declares ${declared}, but the file content is ${sniffed}`)
  }
  const mediaType = declared ?? sniffed
  let dimensions
  try { dimensions = imageDimensionsFromData(raw) } catch { throw new Error('image dimensions could not be decoded') }
  if (dimensions === undefined || `image/${dimensions.type}` !== mediaType) {
    throw new Error('image dimensions do not match the detected media type')
  }
  if (Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_DIMENSION) {
    throw new Error(`image dimension exceeds ${MAX_IMAGE_DIMENSION}px`)
  }
  if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) {
    throw new Error(`image exceeds ${MAX_IMAGE_PIXELS} pixels`)
  }

  const normalized = await normalizeCodingImage(raw, mediaType, { maxWidth: 2000, maxHeight: 2000, maxBytes: cap })
  if (normalized === null) throw new Error('image could not be decoded or resized within the image limits')
  const normalizedType = normalized.mimeType
  if (!isWorkspaceImageMediaType(normalizedType)) {
    throw new Error(`normalized image has unsupported media type: ${normalizedType}`)
  }
  if (normalized.width < 1 || normalized.height < 1
    || Math.max(normalized.width, normalized.height) > MAX_IMAGE_DIMENSION
    || normalized.width * normalized.height > MAX_IMAGE_PIXELS) {
    throw new Error('normalized image exceeds the image dimension limits')
  }
  const data = normalized.data
  const bytes = Buffer.from(data, 'base64')
  if (bytes.byteLength === 0 || bytes.toString('base64') !== data) throw new Error('normalized image is not valid base64')
  if (bytes.byteLength > cap) throw new Error(`normalized image is larger than ${cap} bytes`)
  return {
    path: displayPath(root, absolute),
    absolutePath: absolute,
    mediaType: normalizedType,
    data,
    bytes: bytes.byteLength,
    width: normalized.width,
    height: normalized.height,
    ...(normalized.wasResized
      ? { originalDimensions: { width: normalized.originalWidth, height: normalized.originalHeight } }
      : {}),
  }
}
