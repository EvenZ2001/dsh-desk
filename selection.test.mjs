import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { apply } from './selection/index.js'
import { captureSelection } from './companion/selection.mjs'
import { permitsScreenRect } from './companion/win32.mjs'
import { createContextReader } from './companion/context.mjs'
import { menuItems, permits, preferences, publicPreferences } from './companion/preferences.mjs'
import { menuLayout, menuRowAt, paintMenu, palette } from './companion/native/ui.mjs'

test('process name filters are exact, case-insensitive, and fail closed with no identity', () => {
  for (const filter of ['deny', 'allow']) {
    const cfg = preferences({ filter, apps: ['CHROME.exe', 'DSH NEXT'] })
    assert.equal(permits(cfg, 'C:\\Program Files\\Chrome.exe'), filter === 'allow')
    assert.equal(permits(cfg, 'dsh'), filter === 'allow')
    assert.equal(permits(cfg, 'chrome-helper.exe'), filter === 'deny')
    assert.equal(permits(cfg, ''), false)
  }
  assert.equal(permits(preferences({ filter: 'allow' }), 'app.exe'), false)
  assert.equal(permits(preferences({ selectionEnabled: false }), 'app.exe'), false)
})

test('filtered selection never reaches worker, clipboard or key injection', async () => {
  const reader = createContextReader({ allowed: () => false, workerUrl: 'forbidden' })
  for (const fn of ['read','probe','diagnose','windowText']) assert.equal(await reader[fn]({x:1,y:2}), null)
  const api = { GetForegroundWindow: () => 1, GetWindowThreadProcessId: (_, pid) => { pid[0] = 5 } }
  let report
  assert.equal(await captureSelection(api, { allowed: () => false, onReport: r => { report = r } }), null)
  assert.equal(report.reason, 'filtered')
  assert.equal(report.injected, false)
})

test('OCR rejects overlapping filtered windows and cross-window rectangles before capture', () => {
  const api = { koffi: { register: fn=>fn, pointer:()=>null, unregister(){} }, IsWindowVisible:()=>true,
    GetWindowThreadProcessId: (id,pid)=>{ pid[0]=id }, EnumWindows: cb=>[1,2,3].every(cb),
    GetWindowRect: (id,out)=>Object.assign(out,{left:0,top:0,right:id===1?45:100,bottom:100}) }
  const rect = {x:25,y:25,width:50,height:50}
  assert.equal(permitsScreenRect(api,2,rect,pid=>pid!==1),false)
  assert.equal(permitsScreenRect(api,2,rect,pid=>pid!==3),true)
  assert.equal(permitsScreenRect(api,2,{...rect,width:200},()=>true),false)
})

test('menu paints the configured names and hit regions, including wrapped rows and six palettes', () => {
  assert.deepEqual(preferences().actions, ['explain','summarize','translate','ask'])
  assert.equal(menuItems(preferences({actions:[]})).length, 0)
  assert.equal(menuLayout().width, 328)
  const config = preferences({actions:['ask','translate','ask','bogus'],custom:Array.from({length:10}, (_, i) => ({name:`${i}自定义长名称测试多余`,prompt:'私有指令'}))})
  const visible = publicPreferences(config)
  assert.equal(JSON.stringify(visible).includes('私有指令'), false)
  const layout = menuLayout(menuItems(visible))
  assert.equal(layout.boxes.length, 10)
  assert.equal(layout.boxes[2].name, '0自定义长名称测试'.slice(0,8))
  for (const [i, box] of layout.boxes.entries()) assert.equal(menuRowAt(box.x + 5, box.y + 5, layout), i)
  assert.equal(menuRowAt(0,0,layout), -1)
  const accents = new Set()
  for (const style of ['claude','codex','dsh']) for (const dark of [true,false]) {
    const painted = []
    const painter = new Proxy({measure: text => ({width: text.length * 13}), text: name => painted.push(name)}, {get:(o,k) => o[k] ?? (()=>{})})
    paintMenu(painter,layout.width,layout.height,{layout,dark,style,hover:2},1)
    assert.deepEqual(painted,layout.boxes.map(item => item.name))
    accents.add(palette(dark,style).accent)
  }
  assert.equal(accents.size,6)
})

async function fixture(t, native = false, desk = {}) {
  const disposers = []
  const prompts = []
  let route
  const server = createServer((req,res) => {
    const url = new URL(req.url, 'http://localhost')
    const auth = route.auth({url,method:req.method,headers:req.headers})
    if (auth !== 'anonymous' && req.headers.cookie !== 'test=1') { res.writeHead(401); res.end(); return }
    route.handler(req,res)
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const old = { ...process.env }
  process.env.DSH_SELECTION_HOOK = '0'
  if (!native) process.env.DSH_SELECTION_DISABLE_SYSTEM = '1'
  else delete process.env.DSH_SELECTION_DISABLE_SYSTEM
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    server.close()
    for (const key of ['DSH_SELECTION_HOOK','DSH_SELECTION_DISABLE_SYSTEM']) {
      if (old[key] == null) delete process.env[key]
      else process.env[key] = old[key]
    }
  })
  const controller = apply({
    effect(fn) { disposers.push(fn()) },
    webServer: {getOrigin:()=>origin,register(r) {route=r;return ()=>{}}},
    get(key) { if (key === 'llm') return {async *stream(opts) { prompts.push(opts.messages[0].content[0].text);yield {type:'text-delta',text:'OK'} }} },
  }, { theme:'dark', filter:'allow', apps:[] },desk)
  const request = (path,body) => fetch(origin+route.path+path,{headers:{cookie:'test=1','content-type':'application/json'},method:body?'POST':'GET',body:body && JSON.stringify(body)})
  return {controller,request,prompts,origin,route}
}

test('exclusion notifies settings only after successful update',async t=>{
  let applied
  const {request}=await fixture(t,false,{async exclude(app){if(!app)throw Error('missing app');applied=app}})
  const cursor=(await (await request('/handoff')).json()).cursor
  assert.equal((await request('/exclude',{})).status,400)
  assert.equal((await request('/exclude',{app:'notepad.exe'})).status,200)
  const data=await (await request('/handoff?client=desktop&since='+cursor)).json()
  assert.equal(data.items.length,1)
  assert.equal(data.items[0].mode,'exclude')
  assert.equal(data.items[0].app,applied)
})

test('host preferences update, custom prompt substitution, SSE and disabled actions', async t => {
  const {controller,request,prompts,origin,route} = await fixture(t)
  assert.equal((await fetch(origin+route.path+'/system/status')).status,401)
  for (const prompt of ['改写 {{text}} 完成','提取关键词']) {
    controller.update({actions:['summarize'],custom:[{name:'动作',prompt}]})
    const prefs = await (await request('/preferences')).json()
    assert.deepEqual(prefs.custom,[{name:'动作',id:'custom-0'}])
    const body = {text:'$& 原始文字 ```',context:'背景文字',engine:'direct',provider:'test',model:'test'}
    for (const action of ['explain','custom-1']) assert.equal((await request('/run',{...body,action})).status,400)
    const stream = await (await request('/run',{...body,action:'custom-0',customPrompt:'不要用客户端传入指令'})).text()
    assert.match(stream,/"type":"done"/)
    assert.ok(prompts.at(-1).includes(prompt.split(' ')[0]))
    assert.ok(prompts.at(-1).includes(body.text) && prompts.at(-1).includes(body.context))
    assert.doesNotMatch(prompts.at(-1),/客户端传入指令|\{\{text\}\}/)
  }
})

test('Windows companion starts without hooks, authenticates over pipe and keeps PID across theme updates', {skip:process.platform !== 'win32' || process.env.DSH_DESK_NATIVE_TEST !== '1'}, async t => {
  const {controller} = await fixture(t,true)
  for (let i=0; i<100 && !controller.status().hostReady; i++) await wait(50)
  const s = controller.status()
  assert.equal(s.nativeReady,true,JSON.stringify(s))
  assert.equal(s.hostReady,true,JSON.stringify(s))
  assert.equal((await fetch(`http://127.0.0.1:${s.port}/status`)).status,403)
  controller.update({style:'claude',theme:'light',filter:'allow',apps:[]})
  await wait(100)
  assert.equal(controller.status().pid,s.pid)
  controller.update({selectionEnabled:false})
  assert.equal(controller.status().state,'stopped')
})
