import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID,createHash } from 'node:crypto'
import { createDeskSessions } from './sessions.js'

import {
  discardScreenshot,
  listCatalog,
  readScreenshot,
  resolveRouteForRequest,
  sanitizePreview,
} from './chat.js'
import {
  DATA_DIR,
  loadConfig,
  previousPanel,storePanel,boundedHistory,
  saveConfig,
} from './config.js'
import { createLineBuffer, isFreshEpoch } from './protocol.js'

import { apply as installSelection } from '../selection/index.js'
import { routes, validate, Config, excludeApp } from './settings.js'
export { Config }
export const name = 'dsh-desk'
export const inject = ['llm', 'agentDefaultModel', 'attachments','agents','webServer','configEditor','workspaceRegistry','agentPresets','sessionData','sessionPersistence']

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HELPER_MAIN = join(PLUGIN_ROOT, 'runtime', 'electron-helper', 'main.js')
const ACTIVE = Symbol.for('dsh-desk.active')
const MAX_FAILURES = 12
const BASE_DELAY = 750
const MAX_DELAY = 30_000
const STABLE_MS = 3 * 60_000
const ELECTRON_VERSION = '43.3.0'
const ELECTRON_ARCH = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'ia32' : 'x64'
const ELECTRON_ROOT = join(DATA_DIR, 'electron')
const ELECTRON_DIR = join(ELECTRON_ROOT, `v${ELECTRON_VERSION}-win32-${ELECTRON_ARCH}`)
const ELECTRON_EXE = join(ELECTRON_DIR, 'electron.exe')

let epochCounter = 0
let electronDownload = null

function log(message) {
  console.error(`[dsh-desk] ${message}`)
}

function electronCandidates() {
  const candidates = []
  if (process.env.DSH_FLOAT_ELECTRON_PATH) candidates.push(process.env.DSH_FLOAT_ELECTRON_PATH)
  if (process.env.DSH_PET_ELECTRON_PATH) candidates.push(process.env.DSH_PET_ELECTRON_PATH)
  try {
    const require = createRequire(import.meta.url)
    const fromPackage = require('electron')
    if (typeof fromPackage === 'string' && fromPackage) candidates.push(fromPackage)
  } catch {
    /* electron is not a dependency of the plugin */
  }
  candidates.push(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'electron', 'electron.exe'))
  candidates.push(ELECTRON_EXE)
  return candidates.filter((value) => typeof value === 'string' && value)
}

function findElectron() {
  return electronCandidates().find((value) => existsSync(value)) ?? null
}

function runPowerShell(script, env, timeout) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        windowsHide: true,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, ...env },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message).trim().slice(-600)
          rejectPromise(new Error(detail || error.message))
          return
        }
        resolvePromise({ stdout, stderr })
      },
    )
  })
}

const ELECTRON_INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if (Test-Path -LiteralPath $env:DSH_FLOAT_ELECTRON_STAGING) {
  Remove-Item -LiteralPath $env:DSH_FLOAT_ELECTRON_STAGING -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $env:DSH_FLOAT_ELECTRON_STAGING | Out-Null
$ok = $false
foreach ($u in @($env:DSH_FLOAT_ELECTRON_URL, $env:DSH_FLOAT_ELECTRON_URL_FALLBACK)) {
  try {
    Invoke-WebRequest -Uri $u -OutFile $env:DSH_FLOAT_ELECTRON_ZIP -UseBasicParsing -TimeoutSec 900
    $ok = $true
    break
  } catch {
    Write-Output ('source failed: ' + $u + ' ' + $_.Exception.Message)
  }
}
if (-not $ok) { throw 'every Electron download source failed' }
if ((Get-FileHash -LiteralPath $env:DSH_FLOAT_ELECTRON_ZIP -Algorithm SHA256).Hash -ne '18528bedc6a9b04bdc5efb7b803cbc3cb0e5ea6415d54046e23d464d89a00da9') { throw 'Electron x64 SHA256 mismatch' }
$tar = Join-Path $env:WINDIR 'System32\tar.exe'
if (Test-Path -LiteralPath $tar) {
  & $tar -xf $env:DSH_FLOAT_ELECTRON_ZIP -C $env:DSH_FLOAT_ELECTRON_STAGING
  if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $env:DSH_FLOAT_ELECTRON_ZIP -DestinationPath $env:DSH_FLOAT_ELECTRON_STAGING -Force }
} else {
  Expand-Archive -LiteralPath $env:DSH_FLOAT_ELECTRON_ZIP -DestinationPath $env:DSH_FLOAT_ELECTRON_STAGING -Force
}
`.trim()

async function downloadElectron() {
  if (ELECTRON_ARCH !== 'x64') throw Error('Set DSH_FLOAT_ELECTRON_PATH for non-x64 Windows')
  const staging = `${ELECTRON_DIR}.download`
  const zip = join(ELECTRON_ROOT, `electron-v${ELECTRON_VERSION}-win32-${ELECTRON_ARCH}.zip`)
  const file = `electron-v${ELECTRON_VERSION}-win32-${ELECTRON_ARCH}.zip`
  const urls = [
    `https://npmmirror.com/mirrors/electron/${ELECTRON_VERSION}/${file}`,
    `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${file}`,
  ]
  mkdirSync(ELECTRON_ROOT, { recursive: true })
  log(`Electron not found; downloading ${ELECTRON_VERSION} win32-${ELECTRON_ARCH} (one time)`)
  const startedAt = Date.now()
  try {
    await runPowerShell(ELECTRON_INSTALL_SCRIPT, {
      DSH_FLOAT_ELECTRON_STAGING: staging,
      DSH_FLOAT_ELECTRON_ZIP: zip,
      DSH_FLOAT_ELECTRON_URL: urls[0],
      DSH_FLOAT_ELECTRON_URL_FALLBACK: urls[1],
    }, 15 * 60_000)
    if (!existsSync(join(staging, 'electron.exe')) || !existsSync(join(staging, 'ffmpeg.dll'))) {
      throw new Error('downloaded archive did not contain a usable Electron runtime')
    }
    rmSync(ELECTRON_DIR, { recursive: true, force: true })
    renameSync(staging, ELECTRON_DIR)
    rmSync(zip, { force: true })
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(zip, { force: true })
    throw error
  }
  log(`Electron ${ELECTRON_VERSION} installed in ${Math.round((Date.now() - startedAt) / 1000)}s`)
  return ELECTRON_EXE
}

async function resolveElectron() {
  const found = findElectron()
  if (found) return found
  if (process.platform !== 'win32') return null
  if (!electronDownload) {
    electronDownload = downloadElectron().finally(() => {
      electronDownload = null
    })
  }
  return electronDownload
}

export function apply(ctx, options) {
  const config = loadConfig()
  let prefs = validate(options.desk.get())
  const sessions=createDeskSessions(ctx)
  let pausedUntil=0, pauseTimer
  const recent=new Map()
  const defaults=()=>({workspace:prefs.defaultWorkspace,preset:prefs.defaultPreset})
  const catalog=()=>sessions.options()
  function pause(minutes) {
    if (![0,15].includes(minutes)) throw Error('暂停时间无效')
    clearTimeout(pauseTimer)
    pausedUntil=minutes?Date.now()+minutes*60000:0
    selection.update({...prefs,pausedUntil,helperPid:ready?.pid})
    if(minutes) pauseTimer=setTimeout(()=>pause(0),minutes*60000)
    return {ok:true,pausedUntil}
  }
  async function saveSelection(input,explicit) {
    if (!explicit && !prefs.keepSelectionHistory) return
    const text=String(input.text||'').trim().slice(0,12000)
    const answer=String(input.answer||'').trim().slice(0,100000)
    const rounds=Array.isArray(input.history)?input.history.slice(-10).map(r=>({question:String(r?.question||'').trim().slice(0,8000),answer:String(r?.answer||'').trim().slice(0,80000)})).filter(r=>r.question&&r.answer):[]
    if(!text || (!answer && !rounds.length)) throw Error('没有完整的问答可继续')
    const history=[{question:text,answer:rounds.length&&rounds.at(-1).answer===answer?'':answer},...rounds]
    const spec={...defaults(),history}
    const key=createHash('sha256').update(JSON.stringify(spec)).digest('hex')
    const cached=recent.get(key)
    if(cached && cached.until>Date.now()) return cached.promise
    const promise=sessions.importChat(spec)
    recent.set(key,{promise,until:Date.now()+1800000})
    if(recent.size>64) recent.delete(recent.keys().next().value)
    try {return await promise} catch(e) {recent.delete(key);throw e}
  }
  async function exclude(app) {
    await ctx.configEditor.edit(ctx.fiber.entry,current=>({...current,desk:excludeApp(validate(current.desk??options.desk.get()),app)}))
    const next=validate(options.desk.get())
    if(JSON.stringify(next.apps)!==JSON.stringify(excludeApp(next,app).apps)) throw Error('排除规则未生效，请检查设置')
    await selection.update({...next,pausedUntil,helperPid:ready?.pid})
    prefs=next
  }
  const cardKey=randomUUID(), waitingCards=new Map()
  async function showCard(payload) {
    if(!ready) throw Error('浮窗尚未就绪，请重试')
    const id=randomUUID()
    await new Promise((resolve,reject)=>{
      const done=error=>{clearTimeout(timer);waitingCards.delete(id);error?reject(Error(error)):resolve()}
      const timer=setTimeout(()=>done('浮窗启动超时'),8000)
      waitingCards.set(id,done)
      void post({type:'desk.card',id,payload,origin:ctx.webServer.getOrigin(),cardKey}).then(ok=>{if(!ok)done('无法连接浮窗')})
    })
  }
  const selection = installSelection(ctx,prefs,{pause,exclude,cardKey,showCard,save:saveSelection,keep:()=>prefs.keepSelectionHistory,
    async agent(input){try{return await sessions.run({...input,...defaults(),persist:false})}finally{await sessions.discard(input.sessionId)}}})
  const helperPrefs = () => {
    const {hotkey,captureHotkey,style,theme,triggers,selectionHotkey,selectionEnabled,everythingEnabled,everythingPath,everythingInstance,keepPanelHistory}=prefs
    return {hotkey,captureHotkey,style,theme,triggers,selectionHotkey,selectionEnabled,everythingEnabled,everythingPath,everythingInstance,keepPanelHistory}
  }
  const offline = {ok:false, actual:'',error:'快捷框尚未就绪，请稍后重试'}
  let keys = null, sequence = 0
  const pendingKeys = new Map()
  const snapshot = () => ({settings:prefs,status:{...(keys || {hotkey:offline,captureHotkey:offline,selectionHotkey:offline}),selection:selection.status(),pausedUntil}})
  async function sync() {
    const next=validate(options.desk.get())
    if (JSON.stringify(next)!==JSON.stringify(prefs)) {
      const reset=next.keepPanelHistory!==prefs.keepPanelHistory
      const changedTarget=next.defaultWorkspace!==prefs.defaultWorkspace || next.defaultPreset!==prefs.defaultPreset
      await selection.update({...next,pausedUntil,helperPid:ready?.pid})
      prefs=next
      if(reset) await resetPanel(true)
      else if(changedTarget) await post({type:'desk.defaults',defaultWorkspace:prefs.defaultWorkspace,defaultPreset:prefs.defaultPreset})
    }
    if (!ready) { if (!child && !restartTimer) void start(); return }
    const requestId=++sequence
    keys=null
    await new Promise(resolve=>{
      const done=()=>{clearTimeout(timer); pendingKeys.delete(requestId);resolve()}
      const timer=setTimeout(done,3000)
      pendingKeys.set(requestId,done)
      void post({type:'desk.configure',requestId,prefs:helperPrefs()}).then(ok=>{if(!ok) done()})
    })
  }
  let panel=prefs.keepPanelHistory ? previousPanel() : {history:[]}
  let panelId=randomUUID(),panelStarted=false
  async function resetPanel(notify=false) {
    const old=panelId
    panelId=randomUUID();panelStarted=false;panel={history:[]}
    if(prefs.keepPanelHistory) storePanel(panel)
    await sessions.discard(old)
    if(notify) await post({type:'desk.reset'})
  }
  const epoch = ++epochCounter

  let child = null
  let disposed = false
  let stopping = false
  let ready = null
  let failures = 0
  let restartTimer = null
  let stableTimer = null
  let pingTimer = null
  let activeChat = null
  let disposedOnce = false

  const abortControllers = new Map()

  function post(frame) {
    if (!ready) return Promise.resolve(false)
    const body = JSON.stringify({ ...frame, epoch })
    return fetch(`http://127.0.0.1:${ready.port}/bridge`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dsh-float-token': ready.token,
      },
      body,
      signal: AbortSignal.timeout(4000),
    })
      .then((res) => res.ok)
      .catch(() => false)
  }

  function onFrame(frame) {
    if (!isFreshEpoch(epoch, frame.epoch)) return
    if(frame.type==='desk.card.ready'){waitingCards.get(frame.id)?.(frame.error);return}
    if(frame.type==='desk.trigger') {if(prefs.selectionEnabled && pausedUntil<=Date.now() && prefs.triggers.includes('hotkey')) selection.trigger();return}
    if(frame.type==='desk.pause') {pause(frame.minutes);return}
    if(frame.type==='desk.hidden' && !prefs.keepPanelHistory) {void resetPanel(true).catch(e=>log(e.message));return}
    if (frame.type==='desk.status') {
      keys=frame.status
      pendingKeys.get(frame.requestId)?.()
      log(`registered: ${keys.hotkey.actual || 'off'}, capture: ${keys.captureHotkey.actual || 'off'}`)
      if (!frame.requestId && JSON.stringify(launched)!==JSON.stringify(helperPrefs())) void sync()
      return
    }
    if (frame.type === 'ready') {
      ready = {
        port: Number(frame.port) || 0,
        token: String(frame.token || ''),
        pid: Number(frame.pid) || 0,
      }
      // Failures only clear after a stable stretch; otherwise a helper that
      // becomes ready and dies immediately would restart forever.
      if (stableTimer) clearTimeout(stableTimer)
      stableTimer = setTimeout(() => {
        failures = 0
      }, STABLE_MS)
      log(`helper ready on 127.0.0.1:${ready.port} (pid ${ready.pid})`)
      selection.update({...prefs,pausedUntil,helperPid:ready.pid})
      if (pingTimer) clearInterval(pingTimer)
      pingTimer = setInterval(() => {
        void post({ type: 'ping' })
      }, 15_000)
      return
    }
    if (frame.type === 'log') {
      log(`${frame.level || 'info'}: ${frame.message || ''}`)
      return
    }
    if (frame.type === 'req') {
      void handleRequest(frame).catch((error) => {
        log(`request ${frame.id} failed: ${error?.message || error}`)
      })
    }
  }

  async function handleRequest(frame) {
    const id = frame.id
    const method = String(frame.method || '')
    const params = frame.params && typeof frame.params === 'object' ? frame.params : {}

    const respond = (ok, payload, error) =>
      post(ok ? { type: 'res', id, ok: true, data: payload } : { type: 'res', id, ok: false, error })

    try {
      if (method === 'models.list') {
        return await respond(true, await listCatalog(ctx, config))
      }

      if (method === 'config.get') {
        const {defaultWorkspace,defaultPreset,keepPanelHistory,everythingEnabled}=prefs
        return await respond(true, { config:{...config,hotkey:keys?.hotkey.actual ?? prefs.hotkey,defaultWorkspace,defaultPreset,keepPanelHistory,everythingEnabled}, history:panel.history,workspace:panel.workspace,preset:panel.preset,catalog:await catalog() })
      }

      if (method === 'config.set') {
        if (typeof params.systemPrompt === 'string' && params.systemPrompt.trim()) {
          config.systemPrompt = params.systemPrompt
        }
        if (params.model === null) config.model = null
        else if (params.model && typeof params.model.provider === 'string' && typeof params.model.model === 'string') {
          config.model = { provider: params.model.provider, model: params.model.model }
        }
        if (typeof params.autoVision === 'boolean') config.autoVision = params.autoVision
        saveConfig(config)
        return await respond(true, { config })
      }

      if (method === 'chat.abort') {
        const chat = abortControllers.get(String(params.chatId || ''))
        if (chat) chat.abort()
        return await respond(true, { aborted: Boolean(chat) })
      }

      if (method === 'history.clear') {
        await resetPanel()
        return await respond(true, { ok: true })
      }

      if(method==='chat.continue') {
        if(activeChat || !panel.history.length) throw Error('请等待对话完成')
        const result=panelStarted?await sessions.promote({sessionId:panelId}):panel.durableId?{sessionId:panel.durableId}:await sessions.importChat({workspace:panel.workspace??prefs.defaultWorkspace,preset:panel.preset??prefs.defaultPreset,history:panel.history})
        if(panelStarted) {await sessions.discard(panelId);panelStarted=false;panelId=randomUUID()}
        panel.durableId=result.sessionId
        selection.open(result.sessionId)
        return await respond(true,{ok:true,sessionId:result.sessionId})
      }

      if (method === 'chat.send') {
        if (activeChat) return await respond(false, undefined, { code: 'BUSY', message: '上一条回答还没结束。' })
        const text = typeof params.text === 'string' ? params.text : ''
        const imagePath = typeof params.imagePath === 'string' ? params.imagePath : null
        const imagePreview = sanitizePreview(params.imagePreview)
        if (!text.trim() && !imagePath) {
          return await respond(false, undefined, { code: 'EMPTY_INPUT', message: '请输入内容。' })
        }

        const workspace=params.workspace||panel.workspace||prefs.defaultWorkspace,preset=params.preset||panel.preset||prefs.defaultPreset
        if ((workspace && panel.workspace && panel.workspace!==workspace) || (preset && panel.preset && panel.preset!==preset)) throw Error('项目或预设已切换，请先新建对话')
        const currentId=panelId
        const routed = await resolveRouteForRequest(ctx, config, { needsImage: Boolean(imagePath) })
        const route = routed.vision || routed.route

        let imageRef = null
        if (imagePath) {
          if (!ctx.attachments || typeof ctx.attachments.saveImage !== 'function') {
            throw Object.assign(new Error('附件服务不可用，无法发送图片。'), { code: 'ATTACHMENT_UNAVAILABLE' })
          }
          const shot = readScreenshot(imagePath)
          imageRef = await ctx.attachments.saveImage({
            data: shot.bytes,
            mediaType: shot.mediaType,
            name: basename(shot.path),
          })
        }

        const controller = new AbortController()
        const chatId = String(id)
        abortControllers.set(chatId, controller)
        activeChat = chatId

        // Acknowledge before streaming so the helper can show the pending bubble.
        await respond(true, {
          chatId,
          route,
          switched: Boolean(routed.vision),
          image: Boolean(imageRef),
        })

        let seq = 0
        let pending = ''
        let flushTimer = null
        const flush = () => {
          if (!pending) return
          const textDelta = pending
          pending = ''
          void post({ type: 'chat.delta', id: chatId, seq: seq++, text: textDelta })
        }
        const scheduleFlush = () => {
          if (flushTimer) return
          flushTimer = setTimeout(() => {
            flushTimer = null
            flush()
          }, 50)
        }

        try {
          if(currentId!==panelId) throw Error('对话已关闭')
          const result = await sessions.run({
            sessionId:currentId,workspace:panel.workspace||workspace,preset:panel.preset||preset,persist:prefs.keepPanelHistory,durableId:panel.durableId,
            route,
            history:panel.history,
            text,
            imageRef,
            system: config.systemPrompt,
            signal: controller.signal,
            maxHistoryRounds: config.maxHistoryRounds,
            onDelta: (delta) => {
              pending += delta
              if (pending.length >= 512) {
                if (flushTimer) {
                  clearTimeout(flushTimer)
                  flushTimer = null
                }
                flush()
              } else {
                scheduleFlush()
              }
            },
          })
          if (flushTimer) {
            clearTimeout(flushTimer)
            flushTimer = null
          }
          flush()
          const userEntry = { role: 'user', text: text || '[截图]' }
          if (imagePreview) userEntry.image = imagePreview
          if(currentId!==panelId) return
          panelStarted=true
          panel={workspace:result.workspace,preset:result.preset,durableId:result.durableId,history:boundedHistory([...panel.history,userEntry,{role:'assistant',text:result.text}])}
          if(prefs.keepPanelHistory) storePanel(panel)
          await post({
            type: 'chat.done',
            id: chatId,
            text: result.text,
            route: result.route,
            workspace:result.workspace,preset:result.preset,
            aborted: false,
          })
        } catch (error) {
          if (flushTimer) {
            clearTimeout(flushTimer)
            flushTimer = null
          }
          const aborted = error?.name === 'AbortError' || controller.signal.aborted
          await post({
            type: 'chat.done',
            id: chatId,
            text: '',
            aborted,
            error: aborted
              ? { code: 'ABORTED', message: '已停止。' }
              : { code: error?.code || 'CHAT_FAILED', message: error?.message || String(error) },
          })
        } finally {
          abortControllers.delete(chatId)
          activeChat = null
          if (imagePath) discardScreenshot(imagePath)
        }
        return
      }

      if (method === 'helper.quit') {
        await respond(true, { ok: true })
        stop('helper requested quit')
        return
      }

      return await respond(false, undefined, { code: 'UNKNOWN_METHOD', message: `未知方法 ${method}` })
    } catch (error) {
      if (method === 'chat.send' && typeof params.imagePath === 'string') {
        discardScreenshot(params.imagePath)
      }
      return respond(false, undefined, { code: error?.code || 'REQUEST_FAILED', message: error?.message || String(error) })
    }
  }

  let launched
  async function start() {
    if (disposed) return
    let electron = null
    try {
      electron = await resolveElectron()
    } catch (error) {
      log(`Electron unavailable: ${error?.message || error}`)
      log('Set DSH_FLOAT_ELECTRON_PATH to an electron.exe to skip the download.')
      return
    }
    if (disposed) return
    if (!electron) {
      log('Electron not found; set DSH_FLOAT_ELECTRON_PATH or install the dsh desktop app.')
      return
    }
    if (!existsSync(HELPER_MAIN)) {
      log(`helper missing at ${HELPER_MAIN}`)
      return
    }

    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    env.DSH_FLOAT_HOST_PID = String(process.pid)
    env.DSH_FLOAT_EPOCH = String(epoch)
    env.DSH_FLOAT_PLUGIN_ROOT = PLUGIN_ROOT
    launched=helperPrefs()
    env.DSH_FLOAT_HOTKEY = prefs.hotkey
    env.DSH_DESK_PREFS = JSON.stringify(launched)

    const proc = spawn(electron, [HELPER_MAIN], {
      cwd: PLUGIN_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child = proc
    stopping = false
    ready = null

    const lines = createLineBuffer(onFrame)
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => lines.push(chunk))
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk).trim()
      if (text) log(`helper: ${text.split('\n').slice(-3).join(' | ')}`)
    })
    proc.once('error', (error) => {
      log(`helper failed to start: ${error.message}`)
    })
    proc.once('exit', (code, signal) => {
      if (child !== proc) return
      keys=null
      child = null
      ready = null
      if (pingTimer) clearInterval(pingTimer)
      pingTimer = null
      if (stopping || disposed) return
      log(`helper exited (code=${code}, signal=${signal}); restarting`)
      scheduleRestart()
    })
  }

  function scheduleRestart() {
    if (disposed || restartTimer) return
    failures += 1
    if (failures > MAX_FAILURES) {
      log(`helper crashed ${failures} times; giving up until dsh restarts`)
      return
    }
    const delay = Math.min(MAX_DELAY, BASE_DELAY * 2 ** (failures - 1))
    log(`restart in ${delay}ms (attempt ${failures}/${MAX_FAILURES})`)
    restartTimer = setTimeout(() => {
      restartTimer = null
      void start()
    }, delay)
  }

  function stop(reason) {
    if (disposedOnce) return
    disposedOnce = true
    disposed = true
    stopping = true
    if (restartTimer) clearTimeout(restartTimer)
    if (stableTimer) clearTimeout(stableTimer)
    if (pingTimer) clearInterval(pingTimer)
    restartTimer = stableTimer = pingTimer = null
    for (const controller of abortControllers.values()) {
      try {
        controller.abort()
      } catch {
        /* ignore */
      }
    }
    abortControllers.clear()
    activeChat = null
    if (child) {
      const proc = child
      child = null
      log(`stopping helper (${reason})`)
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 2000)
      killTimer.unref?.()
      proc.once('exit', () => clearTimeout(killTimer))
    }
    if (globalThis[ACTIVE] === controller) delete globalThis[ACTIVE]
  }

  const controller = { stop }
  const previous = globalThis[ACTIVE]
  if (previous && typeof previous.stop === 'function') {
    try {
      previous.stop('replaced by reload')
    } catch {
      /* ignore */
    }
  }
  globalThis[ACTIVE] = controller

  routes(ctx,snapshot,sync,{catalog,pause,showPanel:()=>post({type:'desk.show'}),openEverything:binding=>post({type:'desk.everything',binding})})
  ctx.effect(() => {
    void start()
    const check=setTimeout(async ()=>{
      const {state,nativeReady,hostReady}=selection.status()
      log(`selection ${state}, native=${nativeReady}, host=${hostReady}, hotkey=${keys?.hotkey.actual}, capture=${keys?.captureHotkey.actual}`)
      try {const c=await catalog();ctx.logger.info(`Desk catalog: ${c.workspaces.length} projects, ${c.presets.length} presets. Hotkeys ${keys?.hotkey.actual}, ${keys?.captureHotkey.actual}; selection ${nativeReady}/${hostReady}`)} catch(e) {log(`catalog failed: ${e.message}`)}
    },5000)
    return () => {clearTimeout(pauseTimer);clearTimeout(check);stop('plugin disposed');return sessions.dispose()}
  }, 'dsh-float desktop helper')

  log('loaded')
}

export function readPluginVersion() {
  try {
    return JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8')).version
  } catch {
    return '0.0.0'
  }
}
