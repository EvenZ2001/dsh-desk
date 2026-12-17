import z from '@deepseek-ai/schemastery'
import shortcuts from '../runtime/electron-helper/shortcuts.cjs'
import everything from '../runtime/electron-helper/search.cjs'
import { statSync } from 'node:fs'
import { processName } from '../companion/preferences.mjs'

export function excludeApp(settings,app) {
  if(typeof app!=='string'||!app.trim()||app.length>255||/[\\/:*?"<>|\x00-\x1f]/.test(app)) throw Error('无法识别来源应用，请在设置中填写进程名')
  const key=processName(app)
  if(!key||key==='.'||key==='..') throw Error('来源进程名无效')
  const apps=settings.apps.filter(value=>processName(value)!==key)
  if(settings.filter==='deny') apps.push(app.trim().replace(/\.exe$/i,'')+'.exe')
  return {...settings,apps}
}

const actions = ['explain','summarize','translate','ask']
export const Config = z.object({desk:z.object({
  hotkey:z.string().default('Alt+Space'), captureHotkey:z.string().default('Ctrl+Alt+Shift+S'),
  style:z.union(['claude','codex','dsh']).default('claude'), theme:z.union(['system','dark','light']).default('system'),
  selectionEnabled:z.boolean().default(true), filter:z.union(['deny','allow']).default('deny'),
  defaultWorkspace:z.string().default(''),defaultPreset:z.string().default(''),
  keepPanelHistory:z.boolean().default(true),keepSelectionHistory:z.boolean().default(true),
  everythingEnabled:z.boolean().default(true),everythingInstance:z.string().default(''),everythingPath:z.string().default(statSync('D:\\Everything\\Everything.exe',{throwIfNoEntry:false})?.isFile()?'D:\\Everything\\Everything.exe':''),
  triggers:z.array(z.union(['auto','hotkey','ctrl','right'])).default(['auto']),holdMs:z.number().default(550),selectionHotkey:z.string().default('Alt+Q'),
  apps:z.array(z.string()).default(['1Password.exe','KeePass.exe','KeePassXC.exe','Bitwarden.exe']),
  actions:z.array(z.union(actions)).default(actions), custom:z.array(z.object({name:z.string(),prompt:z.string()})).default([])
}).default({}).volatile()})

export function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('设置格式不正确')
  const s = Config({desk:input}).desk.get()
  const hotkey = shortcuts.normalize(s.hotkey)
  const captureHotkey = s.captureHotkey ? shortcuts.normalize(s.captureHotkey) : ''
  const selectionHotkey=shortcuts.normalize(s.selectionHotkey || 'Alt+Q')
  const triggers=[...new Set(s.triggers)]
  if (s.selectionEnabled && !triggers.length) throw Error('请至少选择一种触发方式')
  if (s.selectionEnabled && triggers.includes('hotkey') && [hotkey,captureHotkey].includes(selectionHotkey)) throw Error('划词快捷键与其他快捷键重复')
  if (!Number.isInteger(s.holdMs) || s.holdMs<350 || s.holdMs>1500) throw Error('长按时长应为 350–1500 毫秒')
  const {defaultWorkspace,defaultPreset,keepPanelHistory,keepSelectionHistory,holdMs}=s
  const binding=validateBinding(s)
  if (hotkey === captureHotkey) throw Error('唤起和截图不能使用相同的快捷键')
  if (s.selectionEnabled && !s.actions.length && !s.custom.length) throw Error('请至少保留一个动作，或关闭划词')
  if (s.custom.length>8 || s.custom.some(a=>!a.name?.trim() || !a.prompt?.trim() || a.name.length>8 || a.prompt.length>2000)) throw Error('最多 8 个动作，名称 1–8 字，指令 1–2000 字')
  const apps = [...new Set(s.apps.map(a=>a.trim()).filter(Boolean))]
  if (apps.some(a=>/[\\/\r\n\0]/.test(a))) throw Error('请输入应用进程名，例如 notepad.exe')
  return {...binding,defaultWorkspace,defaultPreset,keepPanelHistory,keepSelectionHistory,triggers,selectionHotkey,holdMs,hotkey,captureHotkey,style:s.style,theme:s.theme,selectionEnabled:s.selectionEnabled,filter:s.filter,apps,actions:[...new Set(s.actions)],custom:s.custom.map(({name,prompt})=>({name:name.trim(),prompt:prompt.trim()}))}
}

export function validateBinding(input,check=false) {
  const everythingPath=String(input.everythingPath??'').trim().replace(/^"(.*)"$/,'$1')
  const everythingInstance=String(input.everythingInstance??'').trim()
  everything.pipeName(everythingInstance)
  if (everythingPath && (!/^[a-z]:[\\/].*[\\/]Everything(?:64)?\.exe$/i.test(everythingPath) || /[\x00-\x1f]/.test(everythingPath))) throw Error('请选择本机 Everything.exe 的绝对路径')
  if (check && everythingPath && !statSync(everythingPath,{throwIfNoEntry:false})?.isFile()) throw Error('指定的 Everything 程序不存在')
  return {everythingEnabled:input.everythingEnabled!==false,everythingInstance,everythingPath}
}

export function routes(ctx, snapshot, update, extra={}) {
  let busy = false
  let connected = false
  for (const op of ['settings','retry','catalog','everything-test','pause','open-panel','open-everything']) ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:`/api/dsh-desk/${op}`,auth:'required',
    async handler(req,res,peer) {
      const send=(code,data)=>res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify(data))
      if (peer && peer.principal?.kind !== 'owner') return send(403,{error:'仅限所有者'})
      if (req.method==='GET' && op==='catalog') {
        try {return send(200,await extra.catalog())} catch(e) {return send(500,{error:e.message})}
      }
      if (req.method==='GET' && op==='settings') {
        if (!connected) ctx.logger?.info?.('Desktop settings client connected')
        connected=true
        return send(200,snapshot())
      }
      const origins = ['dsh-app://app',`http://${req.headers.host}`,`https://${req.headers.host}`]
      if (req.method!=='POST' || !/^application\/json\b/i.test(req.headers['content-type']||'') || (req.headers.origin && !origins.includes(req.headers.origin))) return send(403,{error:'请求来源或格式无效'})
      if (busy) return send(409,{error:'上次设置仍在保存，请稍后重试'})
      busy=true
      try {
        const chunks=[]
        let size=0
        for await(const part of req){ if ((size+=part.length)>131072) throw Error('设置内容过长'); chunks.push(part) }
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        if (op==='open-panel' || op==='open-everything') {
          if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).length) throw Error('此操作不接受参数')
          let sent
          if (op==='open-panel') sent=await extra.showPanel()
          else {
            const binding=validateBinding(snapshot().settings,true)
            if (!binding.everythingEnabled || !binding.everythingPath) throw Error('请先启用搜索并保存 Everything 程序路径')
            if (/^[-/]|["\\]/.test(binding.everythingInstance)) throw Error('Everything 实例名不适用于启动程序')
            sent=await extra.openEverything(binding)
          }
          if (!sent) return send(503,{error:'桌面助手尚未就绪，请稍后重试'})
          return send(200,{ok:true})
        }
        if (op==='pause') return send(200,extra.pause(body.minutes))
        if (op==='everything-test') {
          const binding=validateBinding(body,true)
          const results=await everything.search('exact:Everything.exe',binding.everythingInstance)
          return send(200,{ok:true,version:'1.5 · SDK3',count:results.length})
        }
        if (op==='settings') {
          const desk=validate(body)
          if (desk.everythingEnabled && desk.everythingPath!==snapshot().settings?.everythingPath) validateBinding(desk,true)
          if (desk.defaultWorkspace || desk.defaultPreset) {
            const c=await extra.catalog()
            if (desk.defaultWorkspace && desk.defaultWorkspace!=='__none__' && !c.workspaces.some(w=>w.id===desk.defaultWorkspace)) throw Error('所选项目已不存在')
            if (desk.defaultPreset && !c.presets.some(p=>p.id===desk.defaultPreset)) throw Error('所选预设已不存在')
          }
          await ctx.configEditor.edit(ctx.fiber.entry,current=>({...current,desk}))
        }
        await update()
        send(200,snapshot())
      } catch(e) {send(400,{error:e.message})} finally {busy=false}
    }
  }),`desktop assistant ${op}`)
}
