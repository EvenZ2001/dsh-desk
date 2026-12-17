'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function fail(message) {
  try {
    process.stderr.write(`[dsh-float-helper] ${message}\n`)
  } catch {
    /* nothing left to report to */
  }
  process.exit(1)
}

let electron
try {
  electron = require('electron')
} catch {
  electron = null
}
if (!electron || typeof electron !== 'object' || !electron.app) {
  fail('must run under the Electron runtime (not node)')
}

const { app, globalShortcut, ipcMain, shell } = electron
const cards=require('./cards.cjs')
let showCard

const { Bridge } = require('./bridge')
const { captureRegion, prepareOverlay, prewarmCapture, stopPrewarmSoon } = require('./capture')
const { startPetWatch } = require('./pet-watch')
const { createFloatWindow } = require('./window')

const MOCK = process.argv.includes('--mock')
const SELFTEST = process.argv.includes('--selftest')
const HOST_PID = Number(process.env.DSH_FLOAT_HOST_PID || 0)
const EPOCH = Number(process.env.DSH_FLOAT_EPOCH || 0)
const PLUGIN_ROOT = process.env.DSH_FLOAT_PLUGIN_ROOT || path.resolve(__dirname, '..', '..')
const PREFERRED_HOTKEY = process.env.DSH_FLOAT_HOTKEY || 'Alt+Space'
const { bind } = require('./shortcuts.cjs')
let prefs = JSON.parse(process.env.DSH_DESK_PREFS || '{}')
prefs.hotkey ||= PREFERRED_HOTKEY

const UI_DIR = path.join(PLUGIN_ROOT, 'runtime', 'ui')
const UI_HTML = path.join(UI_DIR, 'index.html')
const OVERLAY_HTML = path.join(UI_DIR, 'overlay.html')
const OVERLAY_PRELOAD = path.join(__dirname, 'overlay-preload.js')
const PRELOAD = path.join(__dirname, 'preload.js')

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error && error.code === 'EPIPE' && !quitting) app.quit()
  })
}

app.setName('DSH Desk')
const DATA_ROOT = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-desk')
fs.mkdirSync(DATA_ROOT,{recursive:true})
app.setPath('userData', path.join(DATA_ROOT, MOCK ? 'helper-mock' : 'helper'))

if (!app.requestSingleInstanceLock()) {
  fail('another helper instance is already running')
}

const bridge = new Bridge({ epoch: EPOCH, mock: MOCK })
let float = null
let petWatch = null
let hotkey = PREFERRED_HOTKEY
let capturing = false
let quitting = false

function toast(message) {
  if (float) float.updateHotkeyNotice(message)
  process.stderr.write(`[dsh-float-helper] ${message}\n`)
}

function toggleWindow() {
  if (!float) return
  float.toggle()
}

function configure(next, requestId) {
  prefs = next
  const status = bind(globalShortcut,prefs,toggleWindow,()=>void startCapture(),()=>bridge.write({type:'desk.trigger'}))
  hotkey = status.hotkey.actual
  float.setHotkey(hotkey)
  float.win.webContents.send('desk:appearance',{style:prefs.style,theme:prefs.theme})
  for (const item of Object.values(status)) if (item.error) toast(item.error)
  bridge.write({type:'desk.status',status,requestId})
}

let confirming = false
async function openEverything(binding) {
  if (confirming) return
  confirming = true
  const { everythingPath, everythingInstance } = prefs
  const matches = value => value?.everythingEnabled && value.everythingPath === everythingPath && value.everythingInstance === everythingInstance
  const failed = () => electron.dialog.showErrorBox('桌面助手', 'Everything 启动失败，请检查已保存的绑定后重试。')
  try {
    if (!matches(binding) || !matches(prefs) || !everythingPath) return failed()
    const { response } = await electron.dialog.showMessageBox({
      type: 'question', buttons: ['取消', '打开'], defaultId: 0, cancelId: 0,
      message: '打开已绑定的 Everything？', detail: [everythingPath, everythingInstance].filter(Boolean).join('\n'),
    })
    if (response !== 1 || quitting) return
    if (!matches(prefs)) return failed()
    const args = everythingInstance ? ['-instance', everythingInstance] : []
    const proc = require('node:child_process').spawn(everythingPath, args, { windowsHide: true, stdio: 'ignore', shell: false })
    proc.once('error', failed)
    proc.unref()
  } catch {
    failed()
  } finally {
    confirming = false
  }
}

async function startCapture() {
  if (capturing) return
  if (!float) return
  capturing = true
  try {
    const file = await captureRegion({
      floatWindow: float.win,
      overlayPreload: OVERLAY_PRELOAD,
      overlayHtml: OVERLAY_HTML,
    })
    if (!file) return
    const dataUrl = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
    float.show()
    if (!float.win.isDestroyed()) {
      float.win.webContents.send('float:event', { type: 'shot', path: file, dataUrl })
    }
  } catch (error) {
    toast(`截图失败：${error.message}`)
    float.show()
  } finally {
    capturing = false
  }
}

function wireIpc() {
  let results = new Set(), version = 0, request
  const valid = e => e.sender === float.win.webContents && e.senderFrame === e.sender.mainFrame
  ipcMain.handle('desk:appearance', () => ({style:prefs.style,theme:prefs.theme}))
  ipcMain.handle('desk:search', async (event, query) => {
    if (!valid(event)) throw Error('请求来源无效')
    if (prefs.everythingEnabled===false) throw Error('已停用本地搜索，请在 DSH 设置 → 桌面助手中启用。')
    const id = ++version
    request?.abort()
    request=new AbortController()
    const files = await require('./search.cjs').search(query,prefs.everythingInstance,request.signal)
    if (id === version) results = new Set(files)
    return files
  })
  ipcMain.handle('desk:file', async (event, action, file) => {
    if (!valid(event) || prefs.everythingEnabled===false || !results.has(file)) throw Error('结果已过期，请重新搜索')
    if (action === 'copy') electron.clipboard.writeText(file)
    else if (action === 'reveal') shell.showItemInFolder(file)
    else if (action === 'open') {
      if (/\.(exe|bat|cmd|ps1|msi|lnk|url|com|scr|js|vbs|reg|hta|wsf|pif|cpl|msp|jse|vbe|msc)$/i.test(file)) {
        const {response} = await electron.dialog.showMessageBox(float.win,{type:'warning',buttons:['取消','打开'],defaultId:0,cancelId:0,message:'此文件可能运行程序，确认打开？',detail:file})
        if (response !== 1) return true
      }
      const error = await shell.openPath(file)
      if (error) throw Error(error)
    } else throw Error('未知文件操作')
    return true
  })
  ipcMain.handle('float:request', async (_event, payload) => {
    const method = String(payload?.method || '')
    try {
      const data = await bridge.request(method, payload?.params || {})
      return { ok: true, data }
    } catch (error) {
      return { ok: false, error: { code: error?.code || 'REQUEST_FAILED', message: error?.message || String(error) } }
    }
  })

  ipcMain.handle('float:capture', async () => {
    await startCapture()
    return { ok: true }
  })

  ipcMain.on('float:capture-prewarm', () => prewarmCapture())
  ipcMain.on('float:capture-stop-prewarm', () => stopPrewarmSoon())

  ipcMain.handle('float:resize-by', (_event, payload) => {
    if (!float || float.win.isDestroyed()) return { ok: false }
    float.resizeBy(Number(payload?.dx) || 0, Number(payload?.dy) || 0)
    return { ok: true }
  })

  ipcMain.handle('float:hide', () => {
    if (float) float.hide()
    return { ok: true }
  })

  ipcMain.handle('float:quit', () => {
    app.quit()
    return { ok: true }
  })

  ipcMain.handle('float:open-external', async (_event, url) => {
    const value = String(url || '')
    if (!/^https?:\/\//i.test(value)) return { ok: false }
    await shell.openExternal(value)
    return { ok: true }
  })
}

/** Drives one chat through the bridge so tools/mock-host.mjs can check both directions. */
async function runSelfTest() {
  const log = (message) => process.stderr.write(`[selftest] ${message}\n`)

  const chatOnce = (abortAfterMs) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        bridge.off('event', onEvent)
        reject(new Error('chat timed out'))
      }, 15_000)
      let streamed = ''
      const onEvent = (frame) => {
        if (frame.type === 'chat.delta') streamed += frame.text || ''
        if (frame.type === 'chat.done') {
          clearTimeout(timer)
          bridge.off('event', onEvent)
          resolve({ text: frame.text || streamed, aborted: Boolean(frame.aborted) })
        }
      }
      bridge.on('event', onEvent)
      bridge
        .request('chat.send', { text: 'selftest' })
        .then((ack) => {
          if (abortAfterMs == null) return
          setTimeout(() => {
            void bridge.request('chat.abort', { chatId: ack.chatId }).catch(() => {})
          }, abortAfterMs)
        })
        .catch((error) => {
          clearTimeout(timer)
          bridge.off('event', onEvent)
          reject(error)
        })
    })

  try {
    const catalog = await bridge.request('models.list')
    log(`models: ${(catalog?.providers || []).length} provider(s)`)
    const first = await chatOnce(350)
    log(`abort test: aborted=${first.aborted} chars=${first.text.length}`)
    const second = await chatOnce(null)
    log(`stream test: aborted=${second.aborted} chars=${second.text.length}`)
    if (!first.aborted || first.text.length === 0) throw new Error('abort path did not stream then stop')
    if (second.aborted || second.text.length === 0) throw new Error('stream path did not finish')
    if (MOCK && process.argv.includes('--test-files')) {
      const web = float.win.webContents
      const read = code => web.executeJavaScript(code)
      for (const width of [320,590]) {
        float.win.setContentSize(width,420)
        await new Promise(resolve=>setTimeout(resolve,120))
        const geometry=await read(`(()=>{const el=id=>document.getElementById(id);el('workspace').click();const rect=el('picker').getBoundingClientRect();const count=el('choices').children.length;el('filter').value='不选项目';el('filter').dispatchEvent(new Event('input'));const match=el('choices').children.length;el('workspace').click();return [innerWidth,innerHeight,rect.left,rect.top,rect.right,rect.bottom,count,match,document.documentElement.scrollWidth]})()`)
        log('picker '+JSON.stringify(geometry))
        const [w,h,x,y,right,bottom,count,match,scroll]=geometry
        if(x<0||y<0||right>w||bottom>h||count!==14||match!==1||scroll>w) throw Error('picker overflow or wrong options')
      }
      await read(`document.querySelector('#filesButton').click();document.querySelector('#query').value='path:dsh-desk search.cjs';document.querySelector('#query').dispatchEvent(new Event('input'))`)
      for (let i=0;i<60;i++) {
        await new Promise(r=>setTimeout(r,100))
        if(await read(`document.querySelector('#results').children.length`)) break
      }
      const found=await read(`document.querySelector('#results').textContent.includes('search.cjs')`)
      if (!found) throw Error(await read(`document.querySelector('#searchStatus').textContent`))
      for (const style of ['claude','dsh','codex']) for(const theme of ['light','dark','system']) {
        web.send('desk:appearance',{style,theme})
        const applied=await read(`document.documentElement.dataset.style+'-'+document.documentElement.dataset.theme`)
        if (applied!==`${style}-${theme}`) throw Error(applied)
      }
      log('renderer: Everything + 9 themes ok')
    }
    if(MOCK && process.argv.includes('--test-cards')) {
      for(const action of ['ask','explain','translate','summarize','custom-0']) {
        const payload={action,customName:'提取要点',text:'划词示例',unit:action==='ask'?'physical':'dip',x:400,y:250,style:'claude',theme:'dark'}
        const card=await showCard({payload})
        const read=js=>card.win.webContents.executeJavaScript(js)
        const converted=payload.unit==='physical'?electron.screen.screenToDipPoint({x:payload.x,y:payload.y}):payload
        const actual=card.win.getBounds()
        if(actual.x!==Math.round(converted.x)||actual.y!==Math.round(converted.y)) {
          throw Error('卡片位置错误：期望 '+Math.round(converted.x)+','+Math.round(converted.y)+' 实际 '+actual.x+','+actual.y)
        }
        const state=await read(`(()=>{const box=document.querySelector('.dst-card').getBoundingClientRect();return [document.body.innerText,document.querySelector('textarea')?.value,box.width,box.height,innerWidth,innerHeight]})()`)
        if(Math.abs(state[2]-state[4])>2 || Math.abs(state[3]-state[5])>2) throw Error('尺寸不符 '+JSON.stringify(state))
        if(action==='ask') {
          if(card.calls.length || state[1]!=='' || !state[0].includes('划词示例')) throw Error('问一问初始化失败 '+JSON.stringify(state))
          await read(`(()=>{const t=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'测试问题'); t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
          await read(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`)
        }
        for(let n=0;n<40 && !await read(`document.body.innerText.includes('测试答复')`);n++) await new Promise(r=>setTimeout(r,50))
        if(!await read(`document.body.innerText.includes('测试答复')`))throw Error(action+' '+card.calls+' '+await read('document.body.innerText'))
        log('card '+action+': '+card.calls.join(',')+' ok');card.win.destroy()
      }
    }
    await bridge.request('helper.quit').catch(() => {})
    log('ok')
    setTimeout(() => app.exit(0), 250)
  } catch (error) {
    log(`failed: ${error.message}`)
    app.exit(1)
  }
}

function watchHost() {
  if (MOCK || !HOST_PID) return
  setInterval(() => {
    if (quitting) return
    try {
      process.kill(HOST_PID, 0)
    } catch (error) {
      if (error && error.code === 'ESRCH') app.quit()
    }
  }, 2000)
}

app.on('second-instance', () => {
  if (float) float.show()
})

app.on('before-quit', () => {
  quitting = true
  petWatch?.stop()
  if (float) float.persistNow()
  try {
    globalShortcut.unregisterAll()
  } catch {
    /* ignore */
  }
  bridge.close()
})

app.on('window-all-closed', () => {
  app.quit()
})

app.whenReady().then(async () => {
  try {
    await bridge.start()
  } catch (error) {
    fail(`bridge failed to start: ${error.message}`)
  }

  float = createFloatWindow({
    preloadPath: PRELOAD,
    uiPath: UI_HTML,
    initialHotkey: PREFERRED_HOTKEY,
  })
  float.win.setSkipTaskbar(true)
  float.win.on('hide',()=>{
    stopPrewarmSoon()
    if (!capturing && !quitting && prefs.keepPanelHistory===false) bridge.write({type:'desk.hidden'})
  })

  // Build the hidden selection overlay now so a screenshot click does not pay
  // for window creation and page load.
  prepareOverlay({ overlayPreload: OVERLAY_PRELOAD, overlayHtml: OVERLAY_HTML })

  showCard=cards.setup({offline:MOCK})
  bridge.on('event', (frame) => {
    if (frame.type==='desk.card') {
      const answer=error=>bridge.write({type:'desk.card.ready',id:frame.id,error})
      void showCard(frame).then(()=>answer(),()=>answer('无法加载划词卡片，请重试'))
      return
    }
    if (frame.type === 'desk.configure') return configure(frame.prefs,frame.requestId)
    if (frame.type === 'desk.show') return float.show()
    if (frame.type === 'desk.everything') return void openEverything(frame.binding)
    if (frame.type === 'pet.dblclick') {
      toggleWindow()
      return
    }
    if (float && !float.win.isDestroyed()) float.win.webContents.send('float:event', frame)
  })

  wireIpc()
  watchHost()

  if (!MOCK) petWatch = startPetWatch({
    port: bridge.port,
    token: bridge.token,
    epoch: EPOCH,
    helperPid: process.pid,
  })

  configure(prefs)
  float.win.webContents.once('did-finish-load',()=>float.setHotkey(hotkey))
  process.stderr.write(`[dsh-float-helper] ready (hotkey ${hotkey})\n`)
  if (SELFTEST) void runSelfTest()
}).catch((error) => {
  fail(`startup failed: ${error && error.stack ? error.stack : error}`)
})

process.on('uncaughtException', (error) => {
  process.stderr.write(`[dsh-float-helper] uncaught: ${error && error.stack ? error.stack : error}\n`)
})
