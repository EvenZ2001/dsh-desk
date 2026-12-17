import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Run client code in isolation, without installing the plugin or opening a desktop window.
const source = readFileSync(new URL('./selection/client.js', import.meta.url), 'utf8')
function helpers(fetch, events = new EventTarget()) {
  const section = (begin, end) => source.slice(source.indexOf(begin), source.indexOf(end, source.indexOf(begin)))
  return runInNewContext([
    section('function pageActions(', 'async function openHandoffSession('),
    section('const API_PREFIX =', 'const MAX_SELECTION_LENGTH'),
    section('function pickString(', 'function startRun('),
    section('async function showDeskCard(', 'function Overlay('),
    section('const FLOAT_DEBOUNCE_MS', 'function isEditableTarget('),
    section('function placeFloat(', 'function extractCodeBlocks('),
    '({pageActions, notifyExcluded, excludePageApp, placeFloat, showDeskCard, visibleLines, hitsSelection, selectionGesture, isNewGesture, waitForSelection})'
  ].join('\n'), {fetch, window: events, CustomEvent})
}

const view = {w: 480, h: 360}
const lines = [
  {left: 50, right: 400, width: 350, top: 80, bottom: 98, height: 18},
  {left: 50, right: 128, width: 78, top: 102, bottom: 120, height: 18}
]

test('hit testing excludes empty areas of multi-line selections and non-visible fragments', () => {
  const {visibleLines, hitsSelection} = helpers()
  const rects = visibleLines([...lines, {...lines[0], width: 0}, {...lines[1], top: 500, bottom: 518}], view)
  assert.equal(rects.length, 2)
  assert.equal(hitsSelection(rects, 250, 110), false)
  assert.equal(hitsSelection(rects, 100, 100), false)
  assert.equal(hitsSelection(rects, 100, 115), true)
})

test('automatic activation rejects single clicks, stale ranges and unrelated drags; preserves drag, double-click and touch', () => {
  const {selectionGesture, isNewGesture: accepts} = helpers()
  const isNewGesture = (start, end, info) => accepts(selectionGesture(start, end), info)
  const info = {signature: 'word', lines}
  const start = {x: 75, y: 90}
  const end = {clientX: 76, clientY: 90, pointerType: 'mouse'}
  assert.equal(isNewGesture(start, end, info), false)
  assert.equal(isNewGesture(start, {...end, clientX: 77}, info), true)
  assert.equal(isNewGesture({x: 44, y: 76}, {...end, clientX: 405, clientY: 78}, info), true)
  assert.equal(isNewGesture(start, {...end, pointerType: 'pen'}, info), false)
  assert.equal(isNewGesture({...start, multi: true}, end, info), true)
  assert.equal(isNewGesture({...start, shift: true}, end, info), true)
  assert.equal(isNewGesture(start, {...end, pointerType: 'touch'}, info), true)
  assert.equal(isNewGesture({...start, before: 'word'}, {...end, clientX: 125}, info), false)
  assert.equal(isNewGesture(start, {...end, clientX: 405}, info), true)
  assert.equal(isNewGesture({x: 420, y: 35}, {...end, clientX: 460}, info), false)
})

test('selection can settle late, with bounded retries and cancellation on the next interaction', () => {
  const {selectionGesture, waitForSelection} = helpers()
  const gesture = selectionGesture({x: 75, y: 90, before: 'old'}, {clientX: 77, clientY: 90, pointerType: 'mouse'})
  let pending
  const clock = {
    setTimeout(fn, ms) { assert.equal(ms, 200); return pending = fn },
    clearTimeout(fn) { if (pending === fn) pending = null }
  }
  const tick = () => { const fn = pending; pending = null; fn() }
  const shown = []
  const values = [null, {signature: 'old', lines}, {signature: '字', lines}]
  const start = () => waitForSelection(gesture, () => values.shift(), info => shown.push(info?.signature), clock)
  start()
  tick(); tick()
  assert.deepEqual(shown, [])
  tick()
  assert.deepEqual(shown, ['字'])
  const cancel = start()
  tick(); cancel()
  assert.equal(pending, null)
  start()
  tick(); tick(); tick()
  assert.equal(pending, null)
  assert.deepEqual(shown, ['字', undefined])
})

test('measured toolbar starts below the right edge and only flips or clamps when necessary', () => {
  const {placeFloat} = helpers()
  assert.deepEqual({...placeFloat(lines[1], 320, 40, view)}, {x: 128, y: 128})
  assert.deepEqual({...placeFloat(lines[0], 320, 40, view)}, {x: 152, y: 106})
  assert.deepEqual({...placeFloat({left: 440, width: 30, top: 260, bottom: 280}, 360, 104, view)}, {x: 112, y: 148})
  assert.equal(placeFloat({left: 20, width: 10, top: 10, bottom: 30}, 360, 104, view).y, 38)
})

test('all page actions hand off only selection, model and moved toolbar origin in screen DIP', async () => {
  const toolbar = {info: {text: 'word', context: 'a word', node: {}}, x: 567, y: 280, moved: true}
  const event = {detail: 1, screenX: -600, clientX: 680, screenY: 400, clientY: 300}
  const ctx = {get: key => key === 'sessions' ? {list: {getSnapshot: () => ({current: 'private'})}}
    : {directoryFor: () => ({store: {getSnapshot: () => ({current: {provider: 'p', model: 'm'}})}})}}
  const calls = []
  const {showDeskCard} = helpers(async (path, options) => {
    assert.equal(path, '/api/dsh-floating-assistant/show-card')
    assert.equal(options.method, 'POST')
    calls.push(JSON.parse(options.body))
    return Response.json({ok: true})
  }, {devicePixelRatio: 2})
  for (const action of ['ask', 'explain', 'summarize', 'translate', 'custom-0']) {
    const custom = action === 'custom-0' ? {customName: 'Fix'} : {}
    await showDeskCard(toolbar, action, custom.customName, ctx, event, 'failed')
    assert.deepEqual(calls.pop(), {action, ...custom, text: 'word', context: 'a word', provider: 'p', model: 'm', x: -713, y: 380, unit: 'dip'})
  }
})

test('card handoff reports application and HTTP failures', async () => {
  for (const status of [200, 503]) {
    const {showDeskCard} = helpers(async () => Response.json({ok: false, error: 'unavailable'}, {status}))
    await assert.rejects(showDeskCard({info: {text: 'word'}, x: 0, y: 0}, 'ask', undefined, {}, {}, 'failed'), /unavailable/)
  }
})

// Exercise the actual Overlay callbacks with mount effects and explicit rerenders.
async function mountCard(action) {
  const values = [], effects = [], requests = [], commands = []
  let cursor = 0, mounted = false
  const react = {
    useState(initial) {
      const i = cursor++
      if (!mounted) values[i] = initial
      return [values[i], next => { values[i] = typeof next === 'function' ? next(values[i]) : next }]
    },
    useRef: initial => react.useState({current: initial})[0],
    useMemo: make => make(),
    useEffect: effect => { if (!mounted) effects.push(effect) },
    useLayoutEffect: effect => { if (!mounted) effects.push(effect) },
    createElement: (type, props, ...children) => ({type, ...props, children: children.flat()})
  }
  const deskCard = {init: async () => ({action, customName: 'Fix', text: 'selected', context: 'context',
    model: 'm', provider: 'p', style: 'claude', theme: 'dark'})}
  for (const name of ['pin', 'fold', 'minimize', 'close']) deskCard[name] = (...args) => commands.push([name, ...args])
  const window = Object.assign(new EventTarget(), {deskCard, setTimeout() {}})
  const fetch = async (path, options) => {
    requests.push([path, JSON.parse(options.body)])
    return new Response('data: {"type":"session","sessionId":"s"}\n\ndata: {"type":"done","text":"answer"}\n\n')
  }
  const Overlay = runInNewContext(source + '\nOverlay', {require: () => react, window, fetch, TextDecoder, AbortController})
  const render = () => { cursor = 0; return Overlay({ctx: {get() {}}}) }
  render(); mounted = true
  for (const effect of effects) effect()
  await new Promise(resolve => setImmediate(resolve))
  const walk = node => node?.children ? [node, ...node.children.flatMap(walk)] : []
  return {nodes: () => walk(render()), requests, commands}
}

test('native ask window skips polling and uses system controls without page-only operations', async () => {
  const {nodes, requests, commands} = await mountCard('ask')
  assert.deepEqual(requests, [])
  assert.equal(nodes()[0]['data-style'], 'claude')
  assert.equal(nodes()[0]['data-theme'], 'dark')
  assert.equal(nodes().filter(n => n.role === 'dialog').length, 1)
  assert.ok(!nodes().some(n => n.role === 'toolbar' || n['data-dst-resize']))
  assert.deepEqual(nodes().map(n => n['data-dst-result']).filter(Boolean), ['copy', 'copy-source'])
  const controls = () => nodes().filter(n => n.className === 'dst-icon-btn')
  controls()[0].onClick(); controls()[1].onClick()
  assert.ok(!nodes().some(n => n.type === 'textarea'))
  controls()[1].onClick(); controls()[2].onClick()
  assert.ok(!nodes().some(n => n.type === 'textarea'))
  controls()[1].onClick() // Restore the folded card before typing.
  nodes().find(n => n.type === 'textarea').onChange({target: {value: 'why?'}})
  nodes().find(n => n.className === 'dst-card-send').onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests[0][0], '/api/dsh-floating-assistant/ask/side')
  assert.equal(requests[0][1].question, 'why?')
  assert.ok(nodes().some(n => n['data-dst-result'] === 'continue'))
  controls()[3].onClick()
  assert.deepEqual(commands, [['pin', true], ['fold', true], ['fold', false], ['minimize'], ['fold', false], ['close']])
  assert.equal(requests[1][0], '/api/dsh-floating-assistant/ask/side/close')
})

test('native custom action starts one stream and keeps its answer for follow-up', async () => {
  const {nodes, requests} = await mountCard('custom-0')
  assert.deepEqual(requests, [['/api/dsh-floating-assistant/run', {action: 'custom-0', text: 'selected', context: 'context', locale: 'zh', provider: 'p', model: 'm'}]])
  assert.equal(nodes().find(n => n.role === 'dialog')['aria-label'], 'Fix')
  nodes().find(n => n.className === 'dst-result dst-card-followup' && !n['data-dst-result']).onClick()
  assert.ok(nodes().some(n => n.type === 'textarea'))
  assert.ok(nodes().some(n => n.children.includes('answer')))
})

test('confirmed exclusion sends only DSH NEXT.exe and notifies settings listeners; native handoff shares that event', async () => {
  const events = new EventTarget()
  const apps = []
  events.addEventListener('dsh-desk:settings', e => apps.push(e.detail.excludedApp))
  const {excludePageApp, notifyExcluded, pageActions} = helpers(async (path, options) => {
    assert.equal(path, '/api/dsh-floating-assistant/exclude')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), {app: 'DSH NEXT.exe'})
    return Response.json({ok: true})
  }, events)
  await excludePageApp(new AbortController().signal, 'failed')
  notifyExcluded('other.exe')
  assert.deepEqual(apps, ['DSH NEXT.exe', 'other.exe'])
  const settings = {selectionEnabled: true, actions: ['ask', 'summarize'], custom: [{name: 'Fix', prompt: 'repair'}], apps}
  assert.equal(pageActions(settings).length, 0)
  assert.equal(pageActions({...settings, filter: 'allow', apps: ['other.exe']}).length, 0)
  assert.deepEqual(Array.from(pageActions({...settings, apps: []}), i => i.id), ['ask', 'summarize', 'custom-0'])
})

test('failed or aborted exclusion never announces success', async () => {
  const events = new EventTarget()
  let changes = 0
  events.addEventListener('dsh-desk:settings', () => changes++)
  for (const status of [200, 400]) {
    const {excludePageApp} = helpers(async () => Response.json({ok: false, error: 'rejected'}, {status}), events)
    await assert.rejects(excludePageApp(new AbortController().signal, 'failed'), /failed|rejected/)
  }
  const {excludePageApp} = helpers(async () => Response.json({ok: true}), events)
  await excludePageApp(AbortSignal.abort(), 'failed')
  assert.equal(changes, 0)
})
