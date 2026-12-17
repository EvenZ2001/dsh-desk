import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import { Config,validate,routes,excludeApp } from './lib/settings.js'
import { preferences,permits } from './companion/preferences.mjs'
test('exclude does not widen an allow list or duplicate an alias',()=>{
  for(const filter of ['deny','allow']) {
    const state=validate({filter,apps:['dsh','Chrome.exe','Notepad.exe']})
    const next=excludeApp(excludeApp(state,'DSH NEXT.exe'),'dsh.exe')
    assert.equal(next.filter,filter)
    assert.equal(permits(preferences(next),'DSH NEXT.exe'),false)
    assert.equal(next.apps.filter(n=>n.toLowerCase().startsWith('dsh')).length,filter==='deny'?1:0)
    assert.ok(next.apps.includes('Notepad.exe'))
    assert.throws(()=>excludeApp(next,'C:\\another.exe'))
  }
})
import { Readable } from 'node:stream'
import shortcuts from './runtime/electron-helper/shortcuts.cjs'
import {boundedHistory} from './lib/config.js'
import everything from './runtime/electron-helper/search.cjs'
test('named instances and bounded screenshot previews',()=>{
  assert.ok(everything.pipeName('1.5a').endsWith('Everything IPC (1.5a)'))
  assert.ok(everything.pipeName('x:y').endsWith('(x%3Ay)'))
  const rows=Array.from({length:40},()=>({role:'user',text:'示例',image:'x'.repeat(399999)}))
  const kept=boundedHistory(rows)
  assert.equal(kept.length,40)
  assert.ok(Buffer.byteLength(JSON.stringify(kept))<2_000_000)
})
test('manual trigger is opt-in and does not take another shortcut',()=>{
  const keys=[];const api={unregisterAll(){keys.length=0},register(key){keys.push(key);return true}}
  shortcuts.bind(api,validate({}));assert.equal(keys.includes('Alt+Q'),false)
  shortcuts.bind(api,validate({triggers:['hotkey','right']}));assert.ok(keys.includes('Alt+Q'))
  assert.throws(()=>validate({triggers:['hotkey'],selectionHotkey:'Alt+Space'}))
  assert.throws(()=>validate({holdMs:349}))
})
test('test binding uses live Everything without writing configuration',{skip:process.env.DSH_TEST_EVERYTHING!=='1'},async()=>{
  const handlers={}
  routes({effect:f=>f(),webServer:{register:r=>{handlers[r.path]=r.handler}}},()=>({}),()=>assert.fail())
  const req=Readable.from([Buffer.from(JSON.stringify(validate({})))])
  req.method='POST';req.headers={'content-type':'application/json',host:'localhost'}
  let reply
  await handlers['/api/dsh-desk/everything-test'](req,{writeHead(){return this},end(value){reply=JSON.parse(value)}},{principal:{kind:'owner'}})
  assert.equal(reply.ok,true);assert.ok(reply.count>0)
})
test('default and invalid preferences',()=>{
  const defaults=validate(Config({}).desk.get())
  assert.equal(defaults.style,'claude')
  assert.equal(defaults.hotkey,'Alt+Space')
  for(const patch of [{hotkey:'A'},{captureHotkey:'alt+space'},{theme:'pink'},{custom:[{}]},{apps:['x/y']}]) assert.throws(()=>validate(patch))
  assert.equal(validate({captureHotkey:''}).captureHotkey,'')
})
test('retain preference on conflict, reserve screenshot key, retry, settings fallback',()=>{
  const prefs=validate({captureHotkey:'Ctrl+Alt+Space'})
  const blocked=new Set(['Alt+Space'])
  const api={unregisterAll(){},register:key=>!blocked.has(key)}
  assert.equal(shortcuts.bind(api,prefs).hotkey.actual,'Alt+Shift+Space')
  blocked.clear()
  assert.equal(shortcuts.bind(api,prefs).hotkey.actual,'Alt+Space')
  const blockedKey=shortcuts.bind({...api,register(){throw Error()}},prefs).hotkey
  assert.equal(blockedKey.actual,'')
  assert.match(blockedKey.error,/DSH 设置/)
})
test('open actions reject parameters, invalid bindings and unavailable helpers without saving',async()=>{
  const handlers={}
  let settings=validate({everythingPath:''}), calls=0
  routes({effect:f=>f(),webServer:{register:r=>{handlers[r.path]=r.handler}}},()=>({settings}),()=>assert.fail(),{
    showPanel:()=>++calls===1, openEverything:()=>assert.fail(),
  })
  async function post(op,body={},kind='owner') {
    const req=Readable.from([Buffer.from(JSON.stringify(body))])
    req.method='POST';req.headers={'content-type':'application/json',host:'localhost',origin:'http://localhost'}
    let code
    await handlers['/api/dsh-desk/'+op](req,{writeHead(status){code=status;return this},end(){}},{principal:{kind}})
    return code
  }
  assert.equal(await post('open-panel',{},'guest'),403)
  assert.equal(await post('open-panel',{command:'other'}),400)
  assert.equal(await post('open-panel'),200)
  assert.equal(await post('open-panel'),503)
  assert.equal(await post('open-everything',{everythingPath:'C:\\app\\Everything.exe'}),400)
  assert.equal(await post('open-everything'),400)
  settings={...settings,everythingPath:'C:\\app\\other.exe'}
  assert.equal(await post('open-everything'),400)
})
test('helper confirms the saved executable, cancels when binding changes and launches without a shell',async()=>{
  const source=readFileSync(new URL('./runtime/electron-helper/main.js',import.meta.url),'utf8')
  assert.doesNotMatch(source,/\bTray\b/)
  const prefs={everythingEnabled:true,everythingPath:'C:\\app\\Everything.exe',everythingInstance:'1.5a'}
  const launches=[], prompts=[],errors=[]
  let confirm=()=>0
  const dialog={showMessageBox:async opts=>{prompts.push(opts);return {response:confirm()}},showErrorBox:()=>errors.push(true)}
  const open=runInNewContext(source.slice(source.indexOf('let confirming'),source.indexOf('async function startCapture'))+'\nopenEverything',{
    prefs,quitting:false,electron:{dialog},require:()=>({spawn(...args){launches.push(args);return {once(){},unref(){}}}}),
  })
  await open({...prefs,everythingPath:'other.exe'})
  assert.equal(prompts.length,0)
  await open({...prefs})
  assert.equal(prompts[0].defaultId,0)
  assert.equal(prompts[0].cancelId,0)
  confirm=()=>{prefs.everythingInstance='updated';return 1}
  await open({...prefs})
  assert.equal(launches.length,0)
  assert.equal(errors.length,2)
  confirm=()=>1
  await open({...prefs})
  assert.equal(launches.length,1)
  assert.equal(launches[0][0],prefs.everythingPath)
  assert.deepEqual([...launches[0][1]],['-instance','updated'])
  assert.equal(launches[0][2].shell,false)
})
test('owner-only configuration, origin checks, editor and retry',async()=>{
  const handlers={}; let state=validate({}),updates=0
  routes({fiber:{entry:{}},effect:f=>f(),webServer:{register:r=>{handlers[r.path]=r.handler}},configEditor:{edit:async(_,fn)=>{state=fn({}).desk}}},()=>state,()=>updates++)
  async function post(origin,kind='owner',op='settings'){
    const req=Readable.from([Buffer.from(JSON.stringify({...state,theme:'dark'}))]);req.method='POST';req.headers={'content-type':'application/json',host:'localhost',origin}
    let result
    await handlers['/api/dsh-desk/'+op](req,{writeHead(status){result=status;return this},end(){}},{principal:{kind}})
    return result
  }
  assert.equal(await post('https://evil.test'),403)
  assert.equal(await post('http://localhost','guest'),403)
  assert.equal(await post('http://localhost'),200)
  assert.equal(state.theme,'dark')
  assert.equal(await post('http://localhost','owner','retry'),200)
  assert.equal(updates,2)
})
