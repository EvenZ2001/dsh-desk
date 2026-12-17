import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Exercise only the data layer of the embedded client, without a DOM or React renderer.
const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
function helpers(fetch) {
  const code = source.slice(source.indexOf('function processes('), source.indexOf('function Defaults('))
  return runInNewContext(code + '\n;({preferences, binding, catalogOptions, deskRequest, shortcutProblem, changedPages, excludeApp})', { fetch, setTimeout, clearTimeout })
}

test('no project is distinct from automatic and appears only in the project picker', () => {
  const { catalogOptions, preferences } = helpers()
  const saved = preferences({ apps: [], defaultWorkspace: '__none__' })
  const projects = catalogOptions([], saved.defaultWorkspace, key => key, 'defaultWorkspace')
  assert.deepEqual(Array.from(projects, o => [o.id, o.label]), [['', 'automatic'], ['__none__', 'noProject']])
  assert.deepEqual(Array.from(catalogOptions([], '', key => key, 'defaultPreset'), o => o.id), [''])
})

test('dirty tabs track independent edits and clear when reverted', () => {
  const { changedPages, preferences } = helpers()
  const saved = preferences({ apps: [], custom: [] })
  const draft = { ...saved, defaultWorkspace: '__none__', hotkey: 'Ctrl+J', custom: [{ name: '改写', prompt: '精简' }], everythingPath: 'test' }
  assert.deepEqual([...changedPages(saved, draft)], ['general', 'panel', 'selectText', 'search'])
  assert.deepEqual([...changedPages(saved, { ...draft, custom: [] })], ['general', 'panel', 'search'])
  assert.deepEqual([...changedPages(saved, { ...saved })], [])
})

test('exclusion sync is idempotent, preserves draft edits and respects an unsaved filter change', () => {
  const { excludeApp, preferences, changedPages } = helpers()
  const saved = preferences({ apps: ['existing'], filter: 'deny' })
  const baseline = excludeApp(saved, 'Chrome.exe')
  assert.equal(baseline.apps, 'existing\nchrome')
  assert.equal(excludeApp(baseline, 'CHROME'), baseline)
  assert.deepEqual([...changedPages(baseline, excludeApp(saved, 'chrome'))], [])
  const draft = { ...saved, apps: 'Unsaved.EXE', defaultWorkspace: '__none__' }
  const next = excludeApp(draft, 'Chrome.exe')
  assert.equal(next.apps, 'Unsaved.EXE\nchrome')
  assert.equal(next.defaultWorkspace, '__none__')
  assert.deepEqual([...changedPages(baseline, next)], ['general', 'selectText'])
  const allow = excludeApp({ ...draft, filter: 'allow', apps: 'chrome.exe，Unsaved.EXE;CHROME' }, 'Chrome.exe')
  assert.equal(allow.apps, 'Unsaved.EXE')
  assert.equal(allow.filter, 'allow')
  assert.equal(excludeApp(null, 'Chrome.exe'), null)
  assert.equal(excludeApp(saved, ''), saved)
})

test('selection triggers default to automatic and guard shortcut conflicts when enabled', () => {
  const { preferences, shortcutProblem } = helpers()
  const draft = preferences({ apps: [], selectionEnabled: true, captureHotkey: 'Alt+S' })
  assert.deepEqual([...draft.triggers], ['auto'])
  assert.equal(draft.holdMs, 550)
  assert.equal(draft.selectionHotkey, 'Alt+Q')
  const check = (triggers, key = 'Alt+Q') => shortcutProblem({ ...draft, triggers }, 'Alt+Space', draft.captureHotkey, key)
  assert.equal(check([]), 'noTriggers')
  assert.equal(check(['ctrl', 'right', 'hotkey', 'auto']), '')
  assert.equal(check(['hotkey'], 'Alt+Space'), 'duplicate')
  assert.equal(check(['hotkey'], 'Alt+S'), 'duplicate')
  assert.equal(check(['hotkey'], ''), 'invalid')
  draft.selectionEnabled = false
  assert.equal(check([]), '')
})

test('resume resets minutes on the desktop assistant endpoint', async () => {
  const { deskRequest } = helpers(async (url, options) => {
    assert.equal(url, '/api/dsh-desk/pause')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), { minutes: 0 })
    return Response.json({ ok: true, pausedUntil: 0 })
  })
  const response = await deskRequest('pause', new AbortController(), 'failed', { minutes: 0 })
  assert.equal(response.pausedUntil, 0)
})

test('old settings keep both histories by default and respect explicit opt-outs', () => {
  const { preferences, binding } = helpers()
  const old = preferences({ apps: ['one', 'two'] })
  assert.equal(old.apps, 'one\ntwo')
  assert.equal(old.defaultWorkspace, '')
  assert.equal(old.defaultPreset, '')
  assert.equal(old.keepPanelHistory, true)
  assert.equal(old.keepSelectionHistory, true)
  assert.deepEqual({ ...binding(old) }, { everythingEnabled: true, everythingInstance: '', everythingPath: '' })
  const off = preferences({ apps: [], keepPanelHistory: false, keepSelectionHistory: false, everythingEnabled: false })
  assert.equal(off.keepPanelHistory, false)
  assert.equal(off.keepSelectionHistory, false)
  assert.equal(binding(off).everythingEnabled, false)
})

test('catalog preserves missing selections and distinguishes duplicate project names', () => {
  const { catalogOptions } = helpers()
  const list = [{ id: 'a', title: 'Project', path: 'D:\\a' }, { id: 'b', title: 'Project', path: 'D:\\b' }]
  const options = catalogOptions(list, 'unlisted', key => key)
  assert.deepEqual(Array.from(options, o => o.id), ['', 'unlisted', 'a', 'b'])
  assert.notEqual(options[2].label, options[3].label)
  assert.equal(catalogOptions(list, 'b', key => key).length, 3)
})

test('connection test sends only the unsaved binding, never the full settings', async () => {
  const calls = []
  const { deskRequest, binding } = helpers(async (url, options) => {
    calls.push({ url, options })
    return Response.json({ ok: true, count: 0 })
  })
  const controller = new AbortController()
  await deskRequest('catalog', controller, 'failed')
  const data = binding({ everythingEnabled: true, everythingInstance: ' 1.5a ', everythingPath: ' C:\\Everything.exe ', custom: ['private'] })
  const response = await deskRequest('everything-test', controller, 'failed', data)
  assert.equal(response.count, 0)
  assert.equal(calls[0].url, '/api/dsh-desk/catalog')
  assert.equal(calls[0].options.body, undefined)
  assert.equal(calls[1].url, '/api/dsh-desk/everything-test')
  assert.equal(calls[1].options.method, 'POST')
  assert.equal(calls[1].options.mode, 'same-origin')
  assert.deepEqual(JSON.parse(calls[1].options.body), { everythingEnabled: true, everythingInstance: '1.5a', everythingPath: 'C:\\Everything.exe' })
})

test('connection and HTTP failures are not reported as success', async () => {
  for (const status of [200, 400]) {
    const { deskRequest } = helpers(async () => Response.json({ ok: false, error: 'not running' }, { status }))
    await assert.rejects(deskRequest('everything-test', new AbortController(), 'failed', {}), /not running/)
  }
})
