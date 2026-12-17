// Run with ELECTRON_RUN_AS_NODE=1 and DSH_NODE_EXECUTABLE for ASAR integration.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as fs from 'node:fs/promises'
import { createDeskSessions } from '../lib/sessions.js'

function catalog() {
  const project = { id: 'one', title: '项目', path: process.cwd(), status: async () => 'ok', sessionIds: [],
    async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) } }
  const presets = [{ id: 'normal', isDefault: true }, { id: 'other', name: '另一个' }, { id: 'bad', broken: 'disabled' }]
  const mounted = []
  return { project, mounted, workspaceRegistry: { list: () => [project], get: id => id === project.id ? project : undefined },
    agentPresets: { remoteExportList: async () => ({ presets }), resolve: async id => presets.find(p => p.id === (id || 'normal')),
      async mount(ctx, id) { mounted.push(id) } } }
}

const input = { sessionId: 'desk', preset: 'other', workspace: 'one', route: { provider: 'offline', model: 'test' }, text: 'hello' }
test('catalog excludes broken presets and rejects stale selections before opening an agent', async () => {
  const desk = createDeskSessions(catalog())
  const result = await desk.options()
  assert.equal(result.workspace, 'one')
  assert.equal(result.preset, 'normal')
  assert.deepEqual(result.presets.map(p => p.title), ['normal', '另一个'])
  await assert.rejects(desk.run({ ...input, workspace: 'invalid' }), { code: 'WORKSPACE_INVALID' })
  await assert.rejects(desk.run({ ...input, preset: 'bad' }), { code: 'PRESET_INVALID' })
  await assert.rejects(desk.run({ ...input, persist: true, durableId: 'foreign' }), { code: 'SESSION_MISMATCH' })
  await desk.dispose()
})

test('timeout aborts the active driver, removes streaming listener and disposes once', async () => {
  const host = catalog()
  let cancelled = 0, detached = 0, disposed = 0
  const agent = { status: 'idle', session: { seq: 0 }, model: { select() {} }, followup() {},
    whenIdle: () => new Promise(() => {}), cancel() { cancelled++ }, ctx: { on: () => () => detached++ } }
  host.agents = { createFromData: async () => ({ agent, async dispose() { disposed++ } }) }
  const desk = createDeskSessions(host, { api: { memory() {}, createUserMessage: x => x }, timeoutMs: 20 })
  const hold = setTimeout(() => {}, 1000)
  try {
    const request = desk.run(input)
    await assert.rejects(desk.run(input), { code: 'SESSION_BUSY' })
    await assert.rejects(request, { code: 'AGENT_TIMEOUT' })
    await Promise.all([desk.discard('desk'), desk.dispose()])
    assert.deepEqual([cancelled, detached, disposed], [1, 1, 1])
  } finally { clearTimeout(hold) }
})

test('DSH Desktop AgentLoop with offline model, real ArraySessionData and replay', { skip: !process.versions.electron }, async t => {
  const load = createRequire(join(process.resourcesPath, 'app.asar', 'package.json'))
  const ctx = new (load('@deepseek-ai/cordis').Context)()
  const fibers = []
  const isolated = await fs.mkdtempDisposable(join(tmpdir(), 'desk-test-'))
  t.after(async () => {
    try { for (const f of fibers.reverse()) await f.dispose() }
    finally { await isolated.remove() }
  })
  const backend = ctx.plugin(load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(isolated.path, 'sessions'), compression: 'none' })
  fibers.push(backend)
  await backend
  assert.ok(ctx.get('sessionPersistence'))
  const requests = []
  ctx.provide('llm')
  ctx.set('llm', { async prepareCall(config) {
    return { config, async *stream(request) {
      requests.push(request)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'reply' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'reply' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }
  } })
  for (const pkg of ['session-data-persisted', 'session-store', 'session-projection', 'agent', 'system-prompt', 'tools', 'tool-registry-native', 'agent-loop']) {
    const mod = load('@deepseek-ai/dsh-' + pkg)
    const f = ctx.plugin(mod.default || mod)
    fibers.push(f)
    await f
    assert.equal(f.state, 2, pkg)
  }
  const host = catalog()
  for (const [pkg, config] of [['storage'], ['storage-json', { root: join(isolated.path, 'state') }], ['storage-domain', { backend: 'json' }], ['workspace']]) {
    const mod = load('@deepseek-ai/dsh-' + pkg)
    const f = ctx.plugin(mod.default || mod, config)
    fibers.push(f)
    await f
    assert.equal(f.state, 2, pkg)
  }
  host.workspaceRegistry = ctx.workspaceRegistry
  host.project = await ctx.workspaceRegistry.create(process.cwd(), 'test')
  const input = { sessionId: 'desk', preset: 'other', workspace: host.project.id, route: { provider: 'offline', model: 'test' }, text: 'hello' }
  ctx.provide('loader')
  ctx.set('loader', { async await() {} })
  const registry = ctx.plugin(load('@deepseek-ai/dsh-agent-preset-registry').default, { default: 'normal' })
  fibers.push(registry)
  await registry
  host.agentPresets = ctx.agentPresets
  for (const id of ['normal', 'other']) await host.agentPresets.register({ id, plugins: [] })
  const stored = []
  host.sessionData = ctx.sessionData
  host.agents = { get: id => ctx.agents.get(id), resume: input => ctx.agents.resume(input), createFromData: (...args) => ctx.agents.createFromData(...args), async create(config) {
    const handle = await ctx.agents.create(config)
    stored.push({ id: handle.agent.id, messages: handle.agent.session.deriveMessages(), header: handle.agent.session.header })
    return handle
  } }
  const neutral=join(isolated.path,'unassigned')
  const desk = createDeskSessions(host,{unassignedDir:neutral})
  t.after(() => desk.dispose())
  assert.equal((await desk.options()).workspace, host.project.id)
  let stream = ''
  const first = await desk.run({ ...input, onDelta: s => { stream += s } })
  assert.equal(stream, 'reply')
  assert.equal(first.text, 'reply')
  await desk.run({ ...input, text: 'next' })
  assert.equal(requests.length, 2)
  assert.equal(ctx.agentPresets.composedPreset(ctx.agents.list()[0].ctx), 'other')
  assert.equal(stored.length, 0)
  assert.equal((await ctx.sessionPersistence.list()).length, 0)
  assert.equal(host.project.sessionIds.length, 0)
  assert.equal(ctx.agents.list()[0].session.header.cwd, host.project.path)
  const saved = await desk.promote(input)
  assert.deepEqual(await desk.promote(input), saved)
  assert.deepEqual(host.project.sessionIds, [saved.sessionId])
  assert.equal((await ctx.sessionPersistence.list()).length, 1)
  assert.equal(stored[0].header.agentPreset, 'other')
  assert.deepEqual(stored[0].messages.filter(m => ['user', 'assistant'].includes(m.role)).map(m => m.content[0].text), ['hello', 'reply', 'next', 'reply'])
  const imported = await desk.importChat({ ...input, answer: 'quoted answer' })
  assert.equal(imported.sessionId, stored[1].id)
  assert.match(stored[1].messages[0].content[0].text, /quoted answer/)
  assert.equal(requests.length, 2)
  const cold = await ctx.sessionData.open(imported.sessionId, { mode: 'read' })
  const importedEvents = await cold.readEvents()
  assert.deepEqual(importedEvents.filter(e => e.type.endsWith('/message')).map(e => e.type), ['user/message'])
  assert.equal(importedEvents.find(e => e.type === 'user/message').data.content[0].text, stored[1].messages[0].content[0].text)
  assert.equal(importedEvents.some(e => e.type === 'turn/start'), false)
  await desk.discard('desk')
  const persistent = { ...input, persist: true }
  const result = await desk.run(persistent)
  assert.equal((await desk.run(persistent)).durableId, result.durableId)
  assert.equal((await desk.promote(persistent)).sessionId, result.durableId)
  assert.equal(stored.length, 3)
  await desk.discard('desk')
  const resumed = await desk.run({ ...persistent, durableId: saved.sessionId, text: 'continue' })
  assert.equal(resumed.durableId, saved.sessionId)
  assert.deepEqual(requests.at(-1).messages.filter(m => ['user','assistant'].includes(m.role)).map(m => m.content[0].text), ['hello','reply','next','reply','continue'])
  await desk.discard('desk')
  await desk.run({ ...persistent, durableId: imported.sessionId, text: 'follow up' })
  const afterImport = requests.at(-1).messages.filter(m => ['user','assistant'].includes(m.role))
  assert.equal(afterImport.length, 2)
  assert.match(afterImport[0].content[0].text, /助手：\nquoted answer/)
  assert.equal(afterImport[1].content[0].text, 'follow up')
  const before=[...host.project.sessionIds]
  const ungrouped={...input,sessionId:'no-project',workspace:'__none__'}
  const temp=await desk.run(ungrouped)
  assert.equal(temp.workspace,'__none__')
  const moved=await desk.promote(ungrouped)
  assert.equal(stored.at(-1).header.cwd,neutral)
  await desk.discard('no-project')
  const again=await desk.run({...ungrouped,persist:true,durableId:moved.sessionId})
  assert.equal(again.durableId,moved.sessionId)
  await desk.discard('no-project')
  await desk.run({...ungrouped,persist:true})
  await desk.importChat({...ungrouped,answer:'selection'})
  assert.equal(stored.at(-1).header.cwd,neutral)
  assert.deepEqual(host.project.sessionIds,before)
  assert.equal(host.workspaceRegistry.list().length,1)
  await desk.dispose()
  assert.equal(ctx.agents.list().length, 0)
})
