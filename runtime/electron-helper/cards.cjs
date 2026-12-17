'use strict'
const {BrowserWindow,ipcMain,screen,session,protocol}=require('electron')
const {join}=require('node:path')
const {readFile}=require('node:fs/promises')
const {randomUUID}=require('node:crypto')
protocol.registerSchemesAsPrivileged([{scheme:'deskcard',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}])
const prefix='/api/dsh-floating-assistant/'
const actions=new Set(['run','stop','ask/side','ask/side/followup','ask/side/close','continue'])
const cards=new Map()
const html='<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; connect-src \'self\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"><title>桌面助手</title><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font:14px/1.5 system-ui,\"Microsoft YaHei UI\",sans-serif}*{box-sizing:border-box}</style><body><div id="root"></div><script src="/card.js"></script></body></html>'
function bounds(data){
  const raw={x:Math.round(Number(data?.x)),y:Math.round(Number(data?.y))}
  let p=Number.isSafeInteger(raw.x)&&Number.isSafeInteger(raw.y)
    ? (data.unit==='physical'?screen.screenToDipPoint(raw):raw)
    : screen.getCursorScreenPoint()
  // BrowserWindow positions must be integer DIPs. screenToDipPoint returns
  // fractional values at common DPI scales (e.g. 125/150/175%); passing those
  // directly makes Chromium ignore the position and center on the primary display.
  p={x:Math.round(Number(p?.x)),y:Math.round(Number(p?.y))}
  if(!Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y))p=screen.getCursorScreenPoint()
  const w=screen.getDisplayNearestPoint(p).workArea
  const width=Math.min(380,w.width),height=Math.min(data.action==='ask'?342:440,w.height)
  const x=Math.max(w.x,Math.min(w.x+w.width-width,p.x))
  const y=Math.max(w.y,Math.min(w.y+w.height-height,p.y+height<=w.y+w.height?p.y:p.y>=w.y+height?p.y-height:p.y-80))
  return {x,y,width,height}
}
function owner(event){
  const entry=cards.get(event.sender.id)
  if(!entry || event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==entry.url) throw Error('不可用的浮窗')
  return entry
}
// Hidden frameless windows can lose their initial Windows topmost style.
// Raise on explicit actions only, so sibling cards can still stack normally.
function restoreTop(card,raise=false){
  const w=card.win
  if(w.isDestroyed()||!w.isVisible())return
  if(!raise&&w.isAlwaysOnTop())return
  w.setAlwaysOnTop(true,card.pinned?'screen-saver':'floating')
  if(raise)w.moveTop()
}
ipcMain.handle('deskcard:init',e=>owner(e).data)
ipcMain.handle('deskcard:copy',(e,text)=>{owner(e);if(typeof text==='string' && text.length<2000000)require('electron').clipboard.writeText(text)})
ipcMain.on('deskcard:control',(e,what,value)=>{
  if(!cards.has(e.sender.id)) return
  const card=owner(e),w=card.win
  if(what==='close') w.close()
  if(what==='pin'){
    card.pinned=value===true
    // Unpin only arms outside dismissal. Avoid a native Z-order change
    // during the click, which can itself dispatch blur on Windows.
    card.unpinUntil=card.pinned?0:performance.now()+200
    if(card.pinned)restoreTop(card,true)
  }
  if(what==='fold'||what==='minimize') {
    const collapse=what==='minimize'||value
    if(collapse && !card.height) card.height=w.getSize()[1]
    w.setMinimumSize(310,collapse?44:260)
    w.setSize(w.getSize()[0],collapse?44:card.height||342)
    if(!collapse)card.height=0
    if(card.pinned)restoreTop(card,true)
  }
})
function setup({offline=false}={}){
  const ses=session.fromPartition('desk-selection-cards')
  ses.setPermissionRequestHandler((_w,_perm,cb)=>cb(false))
  const hosts=new Map()
  ses.protocol.handle('deskcard',async req=>{
    const u=new URL(req.url),card=hosts.get(u.hostname)
    if(!card) return new Response(null,{status:404})
    if(req.method==='GET' && u.pathname==='/')return new Response(html,{headers:{'Content-Type':'text/html;charset=utf-8'}})
    if(req.method==='GET' && u.pathname==='/card.js')return new Response(await readFile(join(__dirname,'../ui/card.js')),{headers:{'Content-Type':'text/javascript;charset=utf-8'}})
    const route=u.pathname.slice(prefix.length)
    if(req.method!=='POST'|| !u.pathname.startsWith(prefix)||!actions.has(route))return new Response(null,{status:403})
    const body=await req.text()
    if(body.length>1048576)return new Response(null,{status:413})
    if(offline){
      card.calls.push(route)
      return new Response('data: {"type":"session","sessionId":"ask-offline"}\n\ndata: {"type":"delta","text":"测试答复"}\n\ndata: {"type":"done","text":"测试答复","sessionId":"ask-offline"}\n\n',{headers:{'content-type':'text/event-stream'}})
    }
    const res=await card.send(route,body,AbortSignal.any([card.abort.signal,req.signal]))
    if(route==='ask/side' && res.ok && res.body){
      let start='';const decoder=new TextDecoder()
      const stream=res.body.pipeThrough(new TransformStream({transform(chunk,controller){
        if(start.length<4096 && !card.askId){start+=decoder.decode(chunk,{stream:true});card.askId=start.match(/"sessionId"\s*:\s*"(ask-[\w-]+)"/)?.[1]}
        controller.enqueue(chunk)
      }}))
      return new Response(stream,{status:res.status,headers:{'content-type':'text/event-stream; charset=utf-8'}})
    }
    return new Response(res.body,{status:res.status,headers:{'content-type':res.headers.get('content-type')||'application/json'}})
  })
  return async function show({payload:data,origin,cardKey}){
    if(cards.size>=6)throw Error('请先关闭一张划词卡片')
    const host=randomUUID(),url=`deskcard://${host}/`
    const win=new BrowserWindow({...bounds(data),minWidth:310,minHeight:260,frame:false,transparent:true,alwaysOnTop:true,skipTaskbar:true,show:false,maximizable:false,fullscreenable:false,webPreferences:{session:ses,preload:join(__dirname,'card-preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:!offline}})
    const web=win.webContents,id=web.id
    if(offline) web.on('console-message',(_event,details)=>{if(details.level==='error')process.stderr.write('card: '+details.message+'\n')})
    const card={url,win,data,calls:[],abort:new AbortController(),send:(route,body,signal)=>fetch(origin+prefix+route,{method:'POST',body,signal,redirect:'error',headers:{'content-type':'application/json','x-desk-card':cardKey}})}
    hosts.set(host,card);cards.set(id,card)
    web.setWindowOpenHandler(()=>({action:'deny'}));web.on('will-navigate',e=>e.preventDefault())
    win.on('closed',()=>{
      cards.delete(id);hosts.delete(host);card.abort.abort()
      if(card.askId && !offline) void card.send('ask/side/close',JSON.stringify({sessionId:card.askId}),AbortSignal.timeout(3000)).catch(()=>{})
    })
    win.on('show',()=>restoreTop(card,true))
    win.on('always-on-top-changed',(_event,on)=>{
      if(!on&&card.pinned)setImmediate(()=>{if(card.pinned)restoreTop(card)})
    })
    win.on('blur',()=>{
      if(card.pinned)setImmediate(()=>{if(card.pinned)restoreTop(card)})
      else if(!card.height&&!win.isDestroyed()){
        if(performance.now()<card.unpinUntil)return
        setImmediate(()=>{
          if(!card.pinned&&!card.height&&!win.isDestroyed()&&!win.isFocused()&&!(performance.now()<card.unpinUntil))win.close()
        })
      }
    })
    web.on('render-process-gone',()=>{if(!win.isDestroyed())win.destroy()})
    try {
      await win.loadURL(url)
      for(let n=0;n<100;n++){
        if(await web.executeJavaScript(`!!document.querySelector('.dst-card')`)){
          if(!offline){win.show();win.focus()}
          return card
        }
        await new Promise(r=>setTimeout(r,25))
      }
      throw Error('划词卡片未完成渲染')
    }catch(error){if(!win.isDestroyed())win.destroy();throw error}
  }
}
module.exports={setup}
