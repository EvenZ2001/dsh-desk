'use strict'

const net = require('node:net')
const { win32 } = require('node:path')
const { TextDecoder } = require('node:util')

// Everything 1.5 SDK3, src/Everything3.c (https://www.voidtools.com/Everything-SDK3.zip).
// Use the default instance's local pipe. No command line or shell sees the query.
const PIPE = '\\\\.\\pipe\\Everything IPC'
const LIMIT = 100
const FULL_PATH = 240
const MAX_BYTES = 4 * 1024 * 1024
const invalid = () => new Error('Everything 返回的数据格式异常，请检查版本。')

function packet(text) {
  // SDK3 lengths use a byte, then the excess above 255 as a WORD.
  const length = text.length < 255 ? Buffer.from([text.length]) : Buffer.alloc(3, 255)
  if (length.length === 3) length.writeUInt16LE(text.length - 255, 1)
  const header = Buffer.alloc(12) // command, payload size, flags (32-bit counts)
  const view = Buffer.alloc(18) // offset, limit, sort count, property count, ID, flags
  header.writeUInt32LE(7) // SEARCH
  header.writeUInt32LE(4 + length.length + text.length + view.length, 4)
  view.writeUInt32LE(LIMIT, 4)
  view[9] = 1
  view.writeUInt32LE(FULL_PATH, 10)
  return Buffer.concat([header, length, text, view])
}

function paths(data) {
  let pos = 0
  function uint(size) {
    const n = data.readUIntLE(pos, size)
    pos += size
    return n
  }
  function length() {
    const first = uint(1)
    if (first < 255) return first
    const extra = uint(2)
    return 255 + extra + (extra === 65535 ? uint(4) : 0)
  }

  if (uint(4) & 0x4800) throw invalid() // unexpected 64-bit counts or total size
  pos += 12 // folder count, file count, offset
  const count = uint(4)
  const sorts = length()
  pos += sorts * 8
  if (count > LIMIT || length() !== 1 || uint(4) !== FULL_PATH || uint(4) !== 0) throw invalid()
  pos++ // property type
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const results = []
  for (let i = 0; i < count; i++) {
    pos++ // item flags
    const size = length()
    if (pos + size > data.length) throw invalid()
    const path = decoder.decode(data.subarray(pos, pos + size))
    pos += size
    if (win32.isAbsolute(path) && !path.includes('\0')) results.push(path)
  }
  if (pos !== data.length) throw invalid()
  return results
}

function pipeName(instance='') {
  if (typeof instance!=='string' || instance.length>64 || /[\x00-\x1f/]/.test(instance)) throw Error('Everything 实例名无效')
  const escaped=instance.trim().replace(/[%:\\]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
  return escaped ? `${PIPE} (${escaped})` : PIPE
}

async function search(query, instance='', signal) {
  const pipe=pipeName(instance)
  signal?.throwIfAborted()
  if (typeof query !== 'string' || query.includes('\0')) throw new Error('搜索词必须是有效文本。')
  if (!query.trim()) return []
  if (query.length > 4096) throw new Error('搜索词过长，请缩短至 4096 个字符以内。')
  if (process.platform !== 'win32') throw new Error('Everything 本地搜索仅支持 Windows。')
  const request = packet(Buffer.from(query.trim()))
  return new Promise((resolve, reject) => {
    const socket = new net.Socket()
    const chunks = []
    let total = 0
    let size = null
    let code
    const timer = setTimeout(() => finish(new Error('Everything 搜索超时，请缩小搜索范围后重试。')), 4000)
    function finish(error, result) {
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      socket.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    const cancel=()=>finish(Error('搜索已取消'))
    signal?.addEventListener('abort',cancel,{once:true})
    socket.once('error', () => finish(new Error(`无法连接 Everything 1.5 ${instance || '默认实例'}，请确认程序正在运行且已启用 IPC。`)))
    socket.once('end', () => finish(new Error('Everything 连接提前关闭，请重试。')))
    socket.on('readable', () => {
      try {
        while (!socket.destroyed) {
          if (size === null) {
            const header = socket.read(8)
            if (!header) return
            code = header.readUInt32LE()
            size = header.readUInt32LE(4)
            if (code !== 100 && code !== 200) return finish(new Error(`Everything 搜索失败（状态码 ${code}）。`))
            total += size
            if (total > MAX_BYTES || chunks.length >= 1024) return finish(new Error('Everything 返回数据过大，请缩小搜索范围。'))
          }
          const chunk = size ? socket.read(size) : Buffer.alloc(0)
          if (!chunk) return
          chunks.push(chunk)
          if (code === 200) return finish(null, paths(Buffer.concat(chunks)))
          size = null // 100 means another frame follows
        }
      } catch {
        finish(invalid())
      }
    })
    socket.connect(pipe, () => socket.write(request))
  })
}

module.exports = { search, pipeName }
