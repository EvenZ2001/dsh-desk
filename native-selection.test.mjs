import test from 'node:test'
import assert from 'node:assert/strict'
import { createWin32, monitorScaleForPoint, workAreaForPoint } from './companion/win32.mjs'
import { createGdi } from './companion/native/gdi.mjs'
import { createNativeWindow } from './companion/native/window.mjs'
import { menuGeometry, menuLayout, menuPixelHit, menuRowAt, paintMenu } from './companion/native/ui.mjs'
import { pointerGate } from './companion/native/interaction.mjs'
import { createGestureDetector, createHoldDetector, createLatestQueue } from './companion/gesture.mjs'
import { menuDecision, unknownFallback } from './companion/policy.mjs'
import { pointNearRects } from './companion/native/uia.mjs'
import { preferences, publicPreferences, permits } from './companion/preferences.mjs'
import { showSelectionCard } from './companion/card.mjs'

test('Electron helper is excluded by PID, even with no app rules or an explicit allow', () => {
  for (const rules of [{}, {filter:'allow', apps:['electron.exe']}]) {
    const settings = publicPreferences(preferences({ ...rules, helperPid: 2468 }))
    assert.equal(settings.helperPid, 2468)
    assert.equal(permits(settings,'electron.exe',2468),false)
    assert.equal(permits(settings,'electron.exe',2469),true)
  }
  for (const helperPid of [undefined, null, '2', -1, 2.5]) assert.equal(preferences({helperPid}).helperPid,0)
})

function cardJob(overrides = {}) {
  return {
    action: 'ask', settings: preferences({ custom: [{name:'润色', prompt:'私密指令'}] }),
    selection: { kind:'drag', text:'半截', context:'语境', sourceApp:'word.exe', x:5, y:10 },
    anchor: {x:-1890,y:-260}, origin:'http://localhost', current:()=>true,
    resolve: async selection => ({text:selection.text}), verify: async () => ({text:'完整\n  原文'}),
    ocr:assert.fail, hostFetch:assert.fail, resolved:()=>{}, ...overrides,
  }
}

test('every action opens just the shared card with verified text, context and physical toolbar coordinates', async () => {
  for (const action of ['explain','summarize','translate','ask','custom-0']) {
    const requests = []
    const outcome = await showSelectionCard(cardJob({ action, hostFetch: async (url, init) => {
      requests.push({url, method:init.method, body:JSON.parse(init.body)})
      return Response.json({ok:true})
    }}))
    assert.deepEqual(outcome, {ok:true})
    assert.deepEqual(requests, [{url:'http://localhost/api/dsh-floating-assistant/show-card',method:'POST',body:{
      action, text:'完整\n  原文', context:'语境', sourceApp:'word.exe', x:-1890, y:-260, unit:'physical',
      ...(action==='custom-0' ? {customName:'润色'} : {}),
    }}])
  }
})

test('stale, empty and disabled actions never open a card; OCR is a last resort for drags only', async () => {
  let active = true
  await showSelectionCard(cardJob({current:()=>active, verify:async()=>{active=false;return {text:'旧选区'}}}))
  await showSelectionCard(cardJob({action:'custom-1',resolve:assert.fail}))
  for (const kind of ['hotkey','right','ctrl']) {
    const result = await showSelectionCard(cardJob({selection:{kind,ocrRect:{}},resolve:()=>null,verify:assert.fail}))
    assert.equal(result.ok,false)
  }
  let sent
  await showSelectionCard(cardJob({selection:{kind:'drag',ocrRect:{}},resolve:()=>null,ocr:()=>({text:'识别文字'}),
    hostFetch:async (_, init)=>{sent=JSON.parse(init.body);return Response.json({ok:true})}}))
  assert.equal(sent.text,'识别文字')
})

test('only an explicit host acknowledgement succeeds; no alternate route or auto-submit', async () => {
  for (const response of [Response.json({ok:true},{status:503}),Response.json({ok:false}),Response.json({}),new Response('')]) {
    let calls = 0
    await assert.rejects(showSelectionCard(cardJob({hostFetch:async()=>{calls++;return response}})))
    assert.equal(calls,1)
  }
})

test('external clicks dismiss once, internal drags and modal dialogs never start a probe', () => {
  const gate = pointerGate()
  const press = data => gate({ left:false, right:false, middle:false, inside:false, enabled:true, ...data })
  assert.deepEqual(press({left:true, inside:true}), {probe:false,dismiss:false})
  assert.deepEqual(press({left:true}), {probe:false,dismiss:false})
  assert.deepEqual(press({}), {probe:false,dismiss:false})
  for (const key of ['left','middle','right']) {
    assert.equal(press({[key]:true}).dismiss, true)
    assert.equal(press({[key]:true}).dismiss, false)
    press({})
    assert.deepEqual(press({[key]:true, modal:true}), {probe:false,dismiss:false})
    press({})
  }
  assert.equal(press({left:true,enabled:false}).probe, false)
})

test('explicit holds use one trigger per press and cancel on motion, modifiers or app change', () => {
  assert.deepEqual(preferences().triggers, ['auto'])
  assert.equal(preferences({ holdMs: 1 }).holdMs,350)
  assert.equal(preferences({ holdMs: 5500 }).holdMs,1500)
  assert.equal(preferences({ pausedUntil: 42 }).pausedUntil,42)
  assert.deepEqual(preferences({triggers:['right','auto','ctrl','ctrl','hotkey','x']}).triggers, ['right','auto','ctrl','hotkey'])
  for (const kind of ['right','ctrl']) {
    const hold = createHoldDetector()
    const push = (time, extra) => hold({ [kind]:true, x:100, y:50, owner:1, enabled:true, time, holdMs:550, ...extra })
    assert.equal(push(1), null)
    assert.equal(push(550), null)
    assert.equal(push(551), kind)
    assert.equal(push(1100), null)
    for (const cancel of [{x:106},{chord:true},{owner:2},{enabled:false},{ctrl:true,right:true}]) {
      hold({})
      push(0); push(40, cancel)
      assert.equal(push(800), null)
    }
  }
})

const scales = [1,1.2,1.25,1.5,1.75,2]
test('toolbar labels and hit targets align from 100% to 200%', () => {
  const layout = menuLayout(undefined,true)
  assert.deepEqual(layout.boxes.slice(-2).map(b=>b.id), ['grip','more'])
  for (const scale of scales) {
    const labels = []
    const painter = new Proxy({measure:(str,{size})=>({width:str.length*size}), text:(...args)=>labels.push(args)}, {get:(o,k)=>o[k]??(()=>{})})
    paintMenu(painter,layout.width*scale,layout.height*scale,{layout},scale)
    for (const [i, [label,x,y,w,h,opts]] of labels.entries()) {
      assert.equal(opts.middle,true)
      assert.ok(Math.abs((y+h/2)/scale-18)<1e-6)
      assert.equal(menuRowAt((x+w/2)/scale,18,layout),i)
      assert.equal(layout.boxes[i].name,label)
    }
  }
})

test('toolbar uses physical pixels for painting and hits, flips above the pointer and clamps drag on negative desktops', () => {
  const work = {left:-1280,right:0,top:-900,bottom:-100}
  for (const expanded of [false,true]) {
    const layout = menuLayout(undefined,true,expanded)
    if (expanded) assert.deepEqual(layout.boxes.map(b=>b.id), ['pause','dismiss','exclude','grip','back'])
    for (const scale of scales) {
      const r = menuGeometry(layout,work,scale,{x:-2,y:-106})
      assert.equal(r.x+r.width,work.right)
      assert.ok(r.y+r.height < -106)
      assert.equal(menuGeometry(layout,work,scale,{x:-1800,y:-999},0).x,work.left)
      for (const size of [r,{width:734,height:65}]) {
        const dots = [], labels = []
        const painter = new Proxy({measure:s=>({width:s.length*13}),fillCircle:(x,y)=>dots.push([x,y]),text:(...args)=>labels.push(args)}, {get:(o,k)=>o[k]??(()=>{})})
        paintMenu(painter,size.width,size.height,{layout},1.5)
        const hit = (x,y) => layout.boxes[menuPixelHit(x,y,layout,size)]?.id
        for (const [name,x,y,w,h] of labels) assert.equal(hit(x+w/2,y+h/2),layout.boxes.find(b=>b.name===name).id)
        assert.equal(dots.filter(([x,y])=>hit(x,y)==='grip').length,6)
        if (!expanded) assert.equal(dots.filter(([x,y])=>hit(x,y)==='more').length,3)
      }
    }
  }
  assert.equal(menuLayout([],true).boxes.length,0)
})

test('single clicks, release-only movement, stale ranges, unverified drags and superseded reads stay closed', () => {
  const seen = []
  const detector = createGestureDetector({onGesture:g=>seen.push(g.kind)})
  const push = (down,x,time) => detector.push({down,x,y:0,time})
  push(true,0,0);push(false,3,50);push(true,20,100);push(false,35,130)
  push(true,40,200);push(true,80,300);push(false,42,400)
  assert.deepEqual(seen,[])
  push(true,40,500);push(true,65,560);push(false,80,600)
  push(true,80,700);push(false,80,720);push(true,80,850);push(false,80,880)
  assert.deepEqual(seen,['drag','double'])
  const rects = [{left:0,right:200,top:5,bottom:45}]
  assert.equal(pointNearRects({x:50,y:68},rects),false)
  const range = {selection:'文字',rects,atGesture:true}
  for (const kind of ['drag','double']) {
    assert.equal(unknownFallback(kind).open,false)
    assert.equal(menuDecision({...range,atGesture:false},'别的文字',{kind,lastShownAt:1}).open,false)
    assert.equal(menuDecision(range,'',{kind,pressProbe:{...range,driftPx:0}}).open,false)
    assert.equal(menuDecision(range,'',{kind,pressProbe:{...range,driftPx:60}}).open,true)
  }
  const queue = createLatestQueue()
  const seq = queue.submit({})
  queue.cancel()
  assert.equal(queue.isLatest(seq),false)
})

test('Win32 tool window has no taskbar style and paints using real GDI offscreen', {skip:process.platform !== 'win32'}, t => {
  const api = createWin32([process.env.DSH_SELECTION_KOFFI_HINT])
  if (!api) return t.skip('Koffi unavailable')
  const gdi = createGdi(api.koffi)
  assert.ok(gdi.startup())
  const errors = []
  const layout = menuLayout(undefined,true)
  const win = createNativeWindow({api,gdi,managedDpi:true,initialState:{layout},className:'DshSelTest'+process.pid,onError:e=>errors.push(e),onPaint:paintMenu})
  const hwnd = win.create()
  try {
    const style = Number(api.GetWindowLongPtrW(hwnd,-20))
    assert.ok(style & 0x80)
    assert.ok(style & 0x08000000)
    assert.equal(style & 0x40000,0)
    // Exercise real WM_DPICHANGED without displaying a window or changing the desktop.
    for (const [x,y] of [[100,100],[-32000,-32000],[100,-800],[3000,200],[100,100]]) {
      const work = workAreaForPoint(api,x,y)
      const scale = monitorScaleForPoint(api,x,y)
      const rect = menuGeometry(layout,work,scale,{x:work.left+20,y:work.top+20})
      assert.ok(api.SetWindowPos(hwnd,0,rect.x,rect.y,rect.width,rect.height,0x14))
      assert.deepEqual(win.bounds(),rect)
      assert.equal(win.scale(),scale)
      const {ok,width,height,moved} = win.debug().blit
      assert.deepEqual({ok,width,height,moved},{ok:true,width:rect.width,height:rect.height,moved:false})
    }
    let count = 0
    gdi.withDoubleBuffer(hwnd,painter=>{
      for (const scale of scales) {
        const layout = menuLayout(undefined,true)
        paintMenu(painter,layout.width*scale,layout.height*scale,{layout},scale)
        count++
      }
    })
    assert.equal(count,scales.length)
    assert.deepEqual(errors,[])
  } finally { win.destroy(); gdi.shutdown() }
})
