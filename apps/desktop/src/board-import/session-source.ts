import { BOARD_IMPORT_CHUNK_BYTES, type CodingBoardImportChunk } from '@agent-desktop/desktop-protocol'
import { boardDigest, parseAltiumProtel2, type BoardNetlistSource } from '@agent-desktop/desktop-host/knowledge'

export async function readSessionBoardSource(read: (index: number) => Promise<CodingBoardImportChunk>): Promise<BoardNetlistSource> {
  const first = await read(0)
  const bytes = Buffer.alloc(first.size)
  for (let offset = 0; offset < first.size; offset += BOARD_IMPORT_CHUNK_BYTES) {
    const chunk = offset === 0 ? first : await read(offset / BOARD_IMPORT_CHUNK_BYTES)
    const part = Buffer.from(chunk.base64, 'base64')
    if (chunk.sha256 !== first.sha256 || chunk.size !== first.size || chunk.fileName !== first.fileName
      || part.length !== Math.min(first.size - offset, BOARD_IMPORT_CHUNK_BYTES)) {
      throw new Error('网表预览已变更，请重新打开。')
    }
    part.copy(bytes, offset)
  }
  if (boardDigest(bytes) !== first.sha256) throw new Error('网表预览摘要不一致，请重新打开。')
  return { bytes, fileName: first.fileName, sha256: first.sha256, netlist: parseAltiumProtel2(bytes) }
}
