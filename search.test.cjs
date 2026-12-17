'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const path = require('node:path')
const { search } = require('./runtime/electron-helper/search.cjs')

test('空查询和无效输入不会打开管道', async () => {
  assert.deepEqual(await search('  '), [])
  for (const q of [null, 'x\0y', 'x'.repeat(4097)]) await assert.rejects(search(q), /搜索词/)
})

const windows = { skip: process.platform !== 'win32' }
test('跨帧读取长中文路径和拆分的响应头', windows, async t => {
  const filename = 'D:\\' + '测试'.repeat(48) + '.txt'
  const text = Buffer.from(filename)
  const data = Buffer.alloc(35)
  data.writeUInt32LE(1, 8) // one file
  data.writeUInt32LE(1, 16) // one visible row
  data[21] = 1
  data[22] = 240
  data[30] = 15
  data[32] = 255
  data.writeUInt16LE(text.length - 255, 33)
  function frame(code, body) {
    const header = Buffer.alloc(8)
    header.writeUInt32LE(code)
    header.writeUInt32LE(body.length, 4)
    return Buffer.concat([header, body])
  }
  const first = frame(100, Buffer.concat([data, text.subarray(0, 5)]))
  t.mock.method(net.Socket.prototype, 'connect', function () {
    this.push(first.subarray(0, 4))
    setImmediate(() => this.push(first.subarray(4)))
    setImmediate(() => this.push(frame(200, text.subarray(5))))
  })
  assert.deepEqual(await search('测试'), [filename])
})

test('拒绝过大的响应和损坏的数据帧', windows, async t => {
  const mock = t.mock.method(net.Socket.prototype, 'connect', function () {
    this.push(Buffer.from('c8000000ffffffff', 'hex'))
  })
  await assert.rejects(search('abc'), /过大/)
  mock.mock.mockImplementation(function () { this.push(Buffer.from('c800000000000000', 'hex')) })
  await assert.rejects(search('abc'), /格式异常/)
})

test('管道未响应时在总时限后关闭', windows, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let socket
  t.mock.method(net.Socket.prototype, 'connect', function () { socket = this })
  const request = search('中文')
  t.mock.timers.tick(4000)
  await assert.rejects(request, /超时/)
  assert.equal(socket.destroyed, true)
})

// Run with DSH_TEST_EVERYTHING=1 on a Windows machine indexing this workspace.
test('Everything 1.5 默认实例真实并发搜索', { skip: windows.skip || process.env.DSH_TEST_EVERYTHING !== '1' }, async () => {
  const [self, chinese, empty, broad] = await Promise.all([
    search(`"${__filename}"`), search('中文'), search('-export-csv ' + '中'.repeat(100)), search('ext:js'),
  ])
  assert.ok(self.includes(__filename))
  assert.ok(chinese.some(p => p.includes('中文')))
  assert.deepEqual(empty, [])
  assert.equal(broad.length, 100)
  assert.ok([...self, ...chinese, ...broad].every(p => path.isAbsolute(p)))
})
