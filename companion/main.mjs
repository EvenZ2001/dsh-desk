// Native selection capture and toolbar only. All cards belong to the Electron helper.
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { menuItems, permits, preferences } from './preferences.mjs'
import { selectionAnchor } from './placement.mjs'
import { showSelectionCard } from './card.mjs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { createContextReader } from './context.mjs'
import { createGestureDetector, createHoldDetector, createLatestQueue } from './gesture.mjs'
import { pointerGate } from './native/interaction.mjs'
import { findWindowByPid } from './win32.mjs'
import { menuDecision, ocrRectForGesture, pickSelection, unknownFallback } from './policy.mjs'
import { captureSelection, clampSelection } from './selection.mjs'
import { createGdi } from './native/gdi.mjs'
import { captureScreenRect } from './native/capture.mjs'
import { createNativeWindow, hitTestCode } from './native/window.mjs'
import { menuGeometry, menuLayout, menuPixelHit, menuRowAt, paintMenu } from './native/ui.mjs'
import { ocrLast, ocrScreenRect } from './native/ocr.mjs'
import { createWin32, monitorScaleForPoint, permitsScreenRect, primaryWorkArea, processImage, windowPid, windowTitle, workAreaForPoint } from './win32.mjs'

const DSH_ORIGIN = process.env.DSH_SELECTION_DSH_ORIGIN ?? 'http://127.0.0.1:3080'
const managed = process.env.DSH_SELECTION_MANAGED === '1'
let config = preferences({ selectionEnabled: !managed })
let layout = menuLayout(menuItems(config), true)
let token = ''
function hostFetch(url, init = {}) {
  return fetch(url, { ...init, redirect: 'error', headers: { origin: DSH_ORIGIN, ...init.headers, ...(token ? { 'x-dsh-companion': token } : {}) } })
}
let dshDesktopPid = 0
/** 取桌面壳 pid（只问一次；失败不重试，避免划词路径上多等）。 */
async function resolveDshDesktopPid() {
  if (dshDesktopPid !== 0) return dshDesktopPid
  try {
    const response = await hostFetch(DSH_ORIGIN + '/api/dsh-floating-assistant/system/status')
    const payload = await response.json()
    dshDesktopPid = Number(payload?.desktopPid) || 0
  } catch {
    dshDesktopPid = 0
  }
  return dshDesktopPid
}
const KOFFI_HINT = process.env.DSH_SELECTION_KOFFI_HINT ?? ''
const POLL_MS = Number(process.env.DSH_SELECTION_POLL_MS ?? 16)
const HOOK_ENABLED = process.env.DSH_SELECTION_HOOK !== '0'
const MAX_TEXT = Number(process.env.DSH_SELECTION_MAX_TEXT ?? 12000)
/** 划词菜单的显示时限（毫秒）。 */
const MENU_TIMEOUT_MS = Number(process.env.DSH_SELECTION_MENU_TIMEOUT_MS ?? 3600)
/** 单次上下文读取的时间预算（毫秒）：超时就丢掉 worker，按"没有上下文"处理。 */
const CONTEXT_TIMEOUT_MS = Number(process.env.DSH_SELECTION_CONTEXT_TIMEOUT_MS ?? 1800)
/**
 * UI Automation 开关（`DSH_SELECTION_CONTEXT=0` 可关掉）。
 *
 * 注意它现在管两件事：读"选区所在的段落"与**读选区本身**。关掉之后菜单不再过滤手势
 * （一律弹），选区文字只能走剪贴板兜底——等于退回老行为，只在 UIA 明显捣乱时才用。
 */
const CONTEXT_ENABLED = process.env.DSH_SELECTION_CONTEXT !== '0'
/**
 * 取词时是否校验"这次剪贴板写入来自前台窗口"（`DSH_SELECTION_CLIPBOARD_OWNER=0` 可关掉）。
 * 关掉就退回老行为：只要剪贴板序号变了就当作取词成功——遇到取不到词的个别应用才需要关。
 */
const OWNER_CHECK = process.env.DSH_SELECTION_CLIPBOARD_OWNER !== '0'

/** 环境变量读成非负数（读不出/非法就用默认值）。 */
function envNumber(raw, fallback) {
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * 手势落下后给 UIA 的决策窗口（毫秒）。
 *
 * 菜单不再等取词：老实现要先注入 Ctrl+C 读剪贴板，读到了才弹菜单——读不到就等于
 * **菜单呼不出来**（DSH 桌面端的 WebView2 窗口里注入的 Ctrl+C 拿不到剪贴板，个别
 * 外部应用也偶发同样的问题）。现在手势一落地就开始 UIA 预读，最多等这么久拿一个
 * "这一点上有没有选中文字"的结论。没有证据时不自动弹出。
 */
const MENU_DECIDE_MS = envNumber(process.env.DSH_SELECTION_MENU_DECIDE_MS, 280)
/**
 * DSH 桌面窗口里的划词要不要弹**原生菜单**（默认不弹）。
 *
 * 页内客户端已经接管 DSH 的选区：选中文字浮出工具条 + 右侧侧卡流式作答。原生菜单
 * 同时弹出来会变成两套 UI；所以默认在前台进程属于 DSH 时跳过原生菜单。页内客户端
 * 万一没加载，设 `DSH_SELECTION_MENU_IN_DSH=1` 可回到旧行为。
 */
const MENU_IN_DSH = process.env.DSH_SELECTION_MENU_IN_DSH === '1'
/**
 * 菜单弹出时 UIA 预读的重试次数。
 *
 * Chromium（含 DSH 桌面端自己的 WebView2 窗口）是**被 UIA 问到才打开无障碍树**的：冷
 * 启动那一下连 TextPattern 都没有（实测：本轮第一次划词 3 次尝试全空，之后再问就正常）。
 * 预读在决策窗口超时之后仍会继续跑，所以这些重试主要是在替**点菜单项时**把树焐热。
 */
const MENU_PROBE_RETRIES = envNumber(process.env.DSH_SELECTION_MENU_PROBE_RETRIES, 3)
/**
 * 鼠标**按下**时要不要拍一张"手势之前的选区"快照（`0` 关掉）。
 *
 * 它是"这次手势到底有没有选出新东西"的唯一判据：办公套件里拖动一个**已经选中**的元素
 * （WPS/Office 的 PPT 形状、Excel 单元格）时，UIA 从头到尾都报着"这个对象被选中"——
 * 只有比较"按下时"和"松开时"读到的选区，才能把"移动元素"和"选文字"分开（见
 * policy.mjs 的 menuDecision）。代价是每次按下多一次 UIA 读取（在 worker 线程里，不挡
 * 主进程）；真遇到某个应用在按下时被 UIA 问得很贵，可以把它关掉。
 */
const PRESS_PROBE = process.env.DSH_SELECTION_PRESS_PROBE !== '0'
/**
 * 等"按下快照"的上限（毫秒）。
 *
 * 快照在按下那一刻就发出去了，正常早就回来了（这一步不花时间）；只有"按下到松开特别快"
 * 的拖拽才会真等——给它一小段时间，免得这种手势直接掉进"没拍到"那一档。再久就不值了：
 * 划词菜单是手感的一部分，不能为了一条兜底判据把它拖慢。
 */
const PRESS_WAIT_MS = envNumber(process.env.DSH_SELECTION_PRESS_WAIT_MS, 120)
/**
 * UIA 说不出话时，要不要用**剪贴板**核实一次"这次手势到底选没选中文字"（`0` 关掉）。
 *
 * 办公套件（WPS 的 Qt 版最典型）整个窗口树里都没有文档的 TextPattern——UIA 对"有没有选中
 * 文字"完全无话可说。核实办法是注入一次 Ctrl+C：真选中文字就会复制出文字；拖动一个形状/
 * 窗口则什么文字都复制不出来。代价是会短暂接管剪贴板（selection.mjs 那几条安全规则照旧：
 * 终端跳过、用户正在 Ctrl+C 就不注入、只认前台窗口自己写的那次、用完把原内容放回去）。
 *
 * 关掉之后只看 UIA 的证据。
 */
const CONFIRM_BY_CLIPBOARD = process.env.DSH_SELECTION_CONFIRM !== '0'
/**
 * 剪贴板核实的单次超时（毫秒）。
 *
 * 原来固定 900ms：Chrome/PDF/Office 里 Ctrl+C 注入之后剪贴板序号常常一次都没动
 * （`writes=0`），于是"还没写"被当成"没选中文字"，菜单干脆不弹——线上样本里
 * 一半的不弹都是这一条。放宽到 1400ms，失败后还有一次重试（见 confirmByClipboard）。
 */
const CONFIRM_TIMEOUT_MS = envNumber(process.env.DSH_SELECTION_CONFIRM_TIMEOUT_MS, 1400)
/** 注入 Ctrl+C 之前的静置时间：双击第二下松手时，词选区可能还没真正生效。 */
const CONFIRM_SETTLE_MS = envNumber(process.env.DSH_SELECTION_CONFIRM_SETTLE_MS, 120)
/** 首轮核实超时（而且剪贴板完全没被写过）后的重试间隔。 */
const CONFIRM_RETRY_MS = envNumber(process.env.DSH_SELECTION_CONFIRM_RETRY_MS, 500)
/** 双击探针"快速给空"（ready 但 selectionLength=0）之后再读一次的等待时间。 */
const DOUBLE_RECHECK_MS = envNumber(process.env.DSH_SELECTION_DOUBLE_RECHECK_MS, 90)
/**
 * 点菜单项之后，用剪贴板复核选区的预算（毫秒）。
 *
 * UIA 的 TextPattern 在 Chrome/PDF 这类应用里经常只交出一部分选区（实测：拖选一整段
 * 公式文字，UIA 只给 39 个字），回答窗的「原文」于是比用户选中的短一截。Ctrl+C 拿到的
 * 是应用自己定义的完整选区，所以拖选手势上再核一次：不同就换掉，超时就保留 UIA 结果。
 */
const VERIFY_SELECTION_MS = envNumber(process.env.DSH_SELECTION_VERIFY_TIMEOUT_MS, 700)
/**
 * 点菜单项时补读 UIA 的重试次数。
 * 那时无障碍树通常已经热了，给 1 次机会挡的是"刚巧还在冷启动"；再多就只是拖延
 * 剪贴板兜底（那才是真的读不到时的出路）。
 */
const CLICK_PROBE_RETRIES = envNumber(process.env.DSH_SELECTION_CLICK_PROBE_RETRIES, 1)
/**
 * 选区文字从哪来：
 * - `auto`（默认）：UIA 优先，读不到才注入一次 Ctrl+C 读剪贴板；
 * - `uia`：只用 UIA，读不到就报错（绝不碰剪贴板）；
 * - `clipboard`：直接用剪贴板（老行为；某个应用 UIA 读得不准时的逃生舱）。
 */
const TEXT_SOURCE = ['auto', 'uia', 'clipboard'].includes(process.env.DSH_SELECTION_TEXT_SOURCE)
  ? process.env.DSH_SELECTION_TEXT_SOURCE
  : 'auto'
const GAP = 8
const VK_LBUTTON = 0x01
const VK_RBUTTON = 0x02
const VK_MBUTTON = 0x04
const VK_ESCAPE = 0x1b

const api = createWin32([KOFFI_HINT])
const gdi = api === null ? null : createGdi(api.koffi)

/**
 * 划词菜单状态。
 *
 * `selection` 是**这个菜单是为哪次选区弹的**：点菜单项时一律用它，不用当时的
 * `state.selection`——用户点下去的那一刻可能刚好又有一次划词完成了，用后者会让
 * "回答窗口里的输入内容"跟"用户看着菜单点的那段文字"对不上。
 */
const menu = { visible: false, rect: null, scale: 1, anchor: null, hover: -1, timer: null, dark: true, selection: null }

const gdiReady = gdi !== null && gdi.startup() === true

const state = {
  selection: null,
  lastGesture: null,
  lastCapture: null,
  lastMenuDismiss: null,
  /** 最近一次菜单收起时，菜单绑的是哪段文字（用来识别"手势没碰到、文字也没变"的旧选区）。 */
  lastMenuSelection: '',
  /** 最近几次"弹不弹"的结论（偶发"划不出来"时看这个：/status 的 recentDecisions）。 */
  recentDecisions: [],
  /** 最近一次 UIA 探针（读到了什么）。 */
  lastProbe: null,
  /** 最近一次"按下那一刻"的选区快照摘要（判断"这次手势有没有选出新东西"要用它）。 */
  lastPressProbe: null,
  /** 最近一次"用剪贴板核实有没有选中文字"的报告（UIA 判不了时才走这一步）。 */
  lastConfirm: null,
  /** 最近一次"用剪贴板复核选区原文"的结果（UIA 只给半截时用，排障用）。 */
  lastVerify: null,
  /** 最近一次"弹不弹菜单"的结论与理由（呼不出来时看这里）。 */
  lastMenuDecision: null,
  /** 最近一次"点菜单项之后用了哪个来源的文字"。 */
  lastResolve: null,
  lastCard: null,
  /** 上一次菜单**弹出**的时刻（"同一段文字过一会儿再划要能再弹"要用它）。 */
  lastMenuShownAt: 0,
  /** 每个 reason 各出现过几次（偶发不弹时一眼看出是哪条判据在拦）。 */
  reasonCounts: {},
  startedAt: Date.now(),
  errors: [],
}

/** 手势串行队列（startHook 里建；/status 汇报它的状态）。 */
let gestureQueue = null

/**
 * **按下那一刻**读到的选区（"这次手势之前，按住的地方本来就选着什么"）。
 *
 * 为什么必须在这一刻拍：拖完再读到的已经是被这次手势改过的选区了，两者一比才知道这次
 * 手势到底有没有选出新东西——办公套件里拖动一个已选中的元素（PPT 形状、Excel 单元格）时，
 * 松开那一刻探针照样读到"这个对象被选中"，跟真的拖选文字一模一样（见 policy.mjs 的
 * menuDecision 第一条判据）。双击第二下不重拍：双击要的是**这一串点击开始之前**的选区。
 *
 * `{ at, x, y, pending, result }`；`result` 是探针结果（`undefined` = 还没回来，
 * `null` = 读不到），/status 的 `pressProbe` 会把它摘出来给人看。
 */
let pressSnapshot = null

/**
 * 有没有一次手势正在等探针结论（`handleGesture` 的决策窗口）。
 *
 * 读取器同一时刻只保留最新的一次请求：决策在途时再拍按下快照，会把**这次决策的探针**
 * 顶掉（结果变成"读不到"→ 拖选照弹），菜单就可能在"随手一拖"时冒出来。所以决策期间不
 * 拍快照——那一档本来就按"没拍到"处理（少一条判据，回到改动前的行为），代价可忽略。
 */
let deciding = false

/**
 * 拍一张"按下那一刻"的选区快照（`DSH_SELECTION_PRESS_PROBE=0` 可关掉）。
 *
 * 一次读取，不重试：它只是给决策多一条判据，拍晚了/读不到都不影响原来的判定（那时按
 * null 传下去，等于回到改动前的行为）。
 *
 * @param press - 手势按下事件（`{ x, y, time, second }`，见 gesture.mjs）。
 */
function startPressProbe(press) {
  if (contextReader === null || !PRESS_PROBE || !canRead(press)) {
    pressSnapshot = null
    return
  }
  // 双击的第二下**永远不重拍**：要的是"这一串点击开始之前"的选区——第二下按下时选中的
  // 词已经出来了，拿它当"拖之前"会把双击选词整个判成"没改动选区"（于是双击再也弹不出来）。
  if (press.second === true) return
  // 决策在途时不拍：这一拍会把这次决策的探针顶掉（见 deciding 的说明）。这一下也就没有
  // 快照了——顺手清掉旧的，免得拿上一次的形状/文字去判这一次手势。
  if (deciding) {
    pressSnapshot = null
    return
  }
  const snapshot = {
    at: Date.now(),
    x: press.x,
    y: press.y,
    /** 探针结果：`undefined` = 还没回来。 */
    result: undefined,
    pending: null,
    /**
     * 读数**到手那一刻**指针离按下点有多远（像素；`null` = 量不到）。
     *
     * 为什么要在这一刻量：按下快照是异步读的，探针发出去不等于读到的是那一刻的状态。
     * 浏览器里 UIA 首查常要 100ms 以上，一次 80px 的拖选只要 150ms——读数回来时用户早拖完
     * 了，于是"按下那一刻"读到的是**这次手势自己选出来的文字**，跟松开时一模一样，被判成
     * unchanged-selection，菜单再也不出来（见 policy.mjs 的 PRESS_SETTLE_SLOP）。
     * 指针还没动 → 读数再慢也代表按下时的状态；指针已经跑出去 → 这张快照作废。
     */
    driftPx: null,
  }
  snapshot.pending = contextReader.probe({ x: press.x, y: press.y }, { retries: 0 })
  pressSnapshot = snapshot
  void snapshot.pending
    .then((result) => {
      snapshot.driftPx = driftFrom(snapshot)
      snapshot.result = result ?? null
      state.lastPressProbe = summarizePress(snapshot)
    })
    .catch((error) => {
      snapshot.driftPx = driftFrom(snapshot)
      snapshot.result = null
      state.lastPressProbe = summarizePress(snapshot)
      reportError('press-probe', error)
    })
}

/** 指针现在离按下点有多远（像素）；量不到返回 null（当作"没量到"，仍按可信处理）。 */
function driftFrom(snapshot) {
  if (api === null || typeof api.GetCursorPos !== 'function') return null
  const point = {}
  try {
    if (!api.GetCursorPos(point)) return null
  } catch {
    return null
  }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  return Math.round(Math.hypot(point.x - snapshot.x, point.y - snapshot.y))
}

/** 按下快照的摘要（/status 与 recentDecisions 用；只截一小段选区文字）。 */
function summarizePress(snapshot) {
  if (snapshot === null || snapshot === undefined) return null
  const result = snapshot.result
  const selection = typeof result?.selection === 'string' ? result.selection : ''
  return {
    at: snapshot.at,
    state: result === undefined ? 'reading' : result === null ? 'none' : 'ready',
    source: typeof result?.source === 'string' ? result.source : '',
    selectionLength: selection.length,
    /** 读数到手那一刻指针离按下点多远（像素）：太远说明这张快照拍晚了（见 driftFrom）。 */
    driftPx: Number.isFinite(snapshot.driftPx) ? snapshot.driftPx : null,
    /** 选区矩形数组（只传前 6 个，够判断"动没动"就行；null = 没读到）。 */
    rects: Array.isArray(result?.rects) ? result.rects.slice(0, 6) : null,
    /** 缩略（跟 lastMenuSelection 一样只留一小段，够看出"拖的是什么"就行）。 */
    selection: selection.slice(0, 120),
  }
}

function enabled() {
  return config.selectionEnabled && layout.boxes.length > 0 && !(config.pausedUntil > Date.now())
}

function allowsPid(pid) {
  if (!enabled()) return false
  try { return permits(config, config.apps.length ? processImage(api, pid) : '', pid) } catch { return false }
}

function canRead(point, hwnd) {
  if (!enabled()) return false
  if (!config.apps.length && !config.helperPid) return config.filter === 'deny'
  try {
    if (hwnd != null) return allowsPid(windowPid(api, hwnd))
    return allowsPid(foregroundPid()) && allowsPid(windowPid(api, api.WindowFromPoint({ x: point.x, y: point.y })))
  } catch { return false }
}

/** 上下文读取器（worker 线程；钩子关掉或显式禁用时不建）。 */
const contextReader = api !== null && gdi !== null && CONTEXT_ENABLED
  ? createContextReader({ koffiHint: KOFFI_HINT, timeoutMs: CONTEXT_TIMEOUT_MS, allowed: canRead,
      policy: () => ({ filter: config.filter, apps: config.apps, helperPid: config.helperPid, selectionEnabled: enabled() }) })
  : null

function reportError(scope, error) {
  const message = error instanceof Error ? error.message : String(error)
  state.errors.push({ scope, message, time: Date.now() })
  if (state.errors.length > 20) state.errors.shift()
}

let themeCache = { value: true, at: 0 }
function systemDark() {
  if (config.theme !== 'system') return config.theme === 'dark'
  if (Date.now() - themeCache.at < 60_000) return themeCache.value
  let dark = true
  try {
    const result = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
    const match = /AppsUseLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(result.stdout ?? '')
    if (match !== null) dark = Number.parseInt(match[1], 16) === 0
  } catch {
    /* 读不到就按深色 */
  }
  themeCache = { value: dark, at: Date.now() }
  return dark
}

async function focusDesktop() {
  const pid = await resolveDshDesktopPid()
  if (!api || !Number.isSafeInteger(pid) || pid <= 0) return false
  const target = findWindowByPid(api, [pid], { mainOnly: true })
  if (!target || windowPid(api, target.hwnd) !== pid) return false
  if (api.IsIconic(target.hwnd)) api.ShowWindow(target.hwnd, 9)
  return Boolean(api.SetForegroundWindow(target.hwnd)) || foregroundPid() === pid
}

const menuUi = { dark: true, hover: -1 }

function menuIndex(x, y) {
  return menuPixelHit(x, y, layout, menuWindow.size())
}

function syncMenuRect() {
  if (!menu.visible) return
  menu.rect = menuWindow.bounds()
  menu.scale = menuWindow.scale()
}

const menuWindow = gdiReady
  ? createNativeWindow({
      api,
      gdi,
      className: 'DshSelMenuWnd',
      title: '悬浮助手菜单',
      initialState: menuUi,
      managedDpi: true,
      onPaint: paintMenu,
      onMoved: syncMenuRect,
      onResized: syncMenuRect,
      onDpiChanged() {
        // Wait until the outer SetWindowPos completes. A live display setting
        // change (unlike a programmatic move) still needs a new pixel size.
        queueMicrotask(() => {
          if (!menu.visible) return
          syncMenuRect()
          const r = menu.rect
          if (r) positionMenu(r, 0, menu.scale)
        })
      },
      cursorAt(x, y) { return menuActionOf(menuIndex(x, y)) === 'grip' ? 'sizeAll' : 'hand' },
      onMouseDown(x, y, data) {
        data.pressed = menuActionOf(menuIndex(x, y))
        return data.pressed === 'grip' ? 'drag' : 'click'
      },
      onDragMove(cursor, drag) {
        const work = workAreaForPoint(api, cursor.x, cursor.y)
        const scale = monitorScaleForPoint(api, cursor.x, cursor.y)
        return menuGeometry(layout, work, scale, {
          x: cursor.x - (drag.screenX - drag.winX) * scale / drag.scale,
          y: cursor.y - (drag.screenY - drag.winY) * scale / drag.scale,
        }, 0)
      },
      onDragEnd() { syncMenuRect(); armMenuTimer() },
      onHover(x, y, data) {
        const row = menuIndex(x, y)
        if (row !== data.hover) {
          menu.hover = data.hover = row
          if (menu.selection) armMenuTimer()
          return true
        }
        return false
      },
      onClick(x, y, data) {
        const action = menuActionOf(menuIndex(x, y))
        if (action && data.pressed === action) runMenuAction(action)
        data.pressed = null
        return false
      },
      onError(error) {
        reportError('menu-window', error)
      },
    })
  : null

if (menuWindow !== null) {
  menuWindow.create()
  menuWindow.hide()
}

function menuReady() {
  return menuWindow !== null && menuWindow.isAlive()
}

/**
 * 把一次 UIA 探针结果写进这次选区：**选区文字**写 `selection.text`，
 * **选区所在的段落**写 `selection.context`。空结果保持原样（安静降级）。
 *
 * @param source - 这一步叫什么（uia-prefetch / uia-fresh）：只用于诊断——回答是不是
 *   "UIA 读到的"、还是退到了剪贴板，看 `lastResolve.source` 就知道。
 */
function applyProbe(selection, result, source) {
  if (result === null || result === undefined) return
  if (typeof result.selection === 'string' && result.selection.trim() !== '') {
    if (typeof selection.text !== 'string' || selection.text.trim() === '') selection.textSource = source
    if (selection.textSource !== 'clipboard-confirm') selection.text = result.selection
    selection.rects = result.rects
  }
  if (typeof result.text === 'string' && result.text !== '') {
    selection.context = result.text
    selection.contextUnit = result.unit
    selection.contextState = 'ready'
  } else if (selection.contextState === 'reading') {
    selection.contextState = 'none'
  }
}

/**
 * 手势落下时的 UIA 预读：**不注入按键、不碰剪贴板**。
 *
 * 一次调用同时拿到"选中的是哪段文字"与"它所在的段落"——后者是给 agent 的上下文，
 * 前者是菜单项点下去之后真正要处理的东西。读不到就保持空串（安静降级）。
 *
 * @param selection - 这次划词的锚点对象。
 * @returns 在途的 promise（点菜单项时还要等它）。
 */
/**
 * 前台是不是 Windows 桌面/任务栏（explorer.exe）。
 *
 * UIA 只给类名（#32769 等），而 WPS PDF、部分 Office 窗口也用同样的类名——只看类名会把
 * 它们误判成桌面，导致在这些应用里划词永远不弹菜单。这里再核一次进程：只有前台真是
 * explorer.exe 才敢把"空选区"当成"没在选文字"。
 */
function foregroundIsExplorer() {
  if (api === null) return true
  try {
    const hwnd = api.GetForegroundWindow()
    if (!hwnd || hwnd === 0) return true
    const pid = Number(windowPid(api, hwnd))
    if (!Number.isFinite(pid) || pid <= 0) return true
    const image = String(processImage(api, pid) ?? '').toLowerCase()
    return image.endsWith('\\explorer.exe')
  } catch {
    return true
  }
}

// Only document editors without reliable TextPattern support need a copy
// probe. Code editors and file managers can copy whole lines/paths on a miss.
const COPY_PROBE_APPS = new Set(['wps.exe','wpspdf.exe','winword.exe','acrobat.exe','acrord32.exe'])

/**
 * 用 Windows OCR 读回选区里的文字（截图/图片/扫描件专用）。
 *
 * @returns {{text: string, source: 'ocr'}|null}
 */
async function resolveOcrSelection(selection) {
  if (!canRead(selection) || !canRead(selection.press ?? selection) || !allowsPid(selection.sourcePid)) return null
  const rect = selection?.ocrRect
  if (rect === undefined || rect === null) return null
  if (config.apps.length && !permitsScreenRect(api, selection.hwnd, rect, allowsPid)) return null
  const result = await ocrScreenRect(api, gdi, rect, { timeoutMs: 9000 })
  if (!result.ok || result.text.trim() === '') return null
  return { text: clampSelection(result.text, MAX_TEXT).trim(), source: 'ocr' }
}

function startProbe(selection) {
  selection.contextState = 'reading'
  if (contextReader === null) {
    selection.contextState = 'disabled'
    state.lastProbe = { state: 'disabled', at: Date.now() }
    return Promise.resolve(null)
  }
  const pending = contextReader.probe(
    { x: selection.x, y: selection.y },
    { retries: MENU_PROBE_RETRIES, press: selection.press, shell: foregroundIsExplorer() },
  )
  selection.pending = pending
  void pending
    .then((result) => {
      applyProbe(selection, result, 'uia-prefetch')
      if (result === null) {
        state.lastProbe = { state: 'none', at: Date.now(), stats: contextReader.stats() }
        return
      }
      state.lastProbe = {
        state: 'ready',
        selectionLength: typeof result.selection === 'string' ? result.selection.length : 0,
        contextLength: typeof result.text === 'string' ? result.text.length : 0,
        unit: result.unit,
        className: result.className,
        /** 这条 TextPattern 是从"点上的元素"还是"焦点元素"读到的。 */
        source: result.source,
        /** 这次手势（按下点/松开点）碰到这段选区了吗（false = 落在别处，多半是上次留下的）。 */
        atGesture: result.atGesture ?? null,
        candidates: result.candidates,
        at: Date.now(),
        stats: contextReader.stats(),
      }
    })
    .catch((error) => {
      selection.contextState = 'error'
      reportError('probe', error)
    })
  return pending
}

/** 等一个 promise 最多 ms 毫秒；超时返回字符串 'timeout'（定时器不留痕）。 */
async function waitFor(promise, ms) {
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** 等一小会儿（定时器 unref：不拖住进程退出）。 */
function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 手势落下后等一个"弹不弹"的结论。
 *
 * **两级预算**：先在 budgetMs 内等探针（正常的探针 10–30ms 就回来了，这一级几乎用不满）；
 * 超时说明它只是**慢**（跨进程 provider、无障碍树刚被焐热、系统一时繁忙），不是没有答案
 * ——探针本身还在跑，所以再宽限一段（budgetMs 的三倍，上限 1s）等它的结论。只有宽限期
 * 也用完才按"未知"处理：拖选保留剪贴板兜底；双击没有选区证据就不弹。
 *
 * 为什么要有宽限期：跳过去直接照弹的话，用户"在别处随便一拖"刚好撞上一次慢探针，
 * 菜单又会冒出来——那正是"选中一次之后菜单甩不掉"的另一条来路。宽限期的代价只是
 * 结论晚几十毫秒（探针一回来就出菜单），而不是"菜单变慢"。
 *
 * @param previous - 上一次菜单收起时绑的那段文字（见 policy.mjs 的 menuDecision）。
 * @param pressSnapshot - "按下那一刻"那张快照（`{ at, x, y, pending, result, driftPx }`，见
 *   startPressProbe）；没拍/关掉了传 null。它只用来回答"这次手势有没有选出新东西"，
 *   其中的 `driftPx`（读数到手时指针离按下点多远）用来剔掉"拍晚了"的快照——浏览器里
 *   UIA 首查慢，拖完才回来的读数会把这次手势自己选出来的文字当成"按下就已经选着"。
 * @returns `{ open, reason }`（见 policy.mjs 的 menuDecision）。
 */
async function decideMenu(pending, budgetMs, previous, kind, pressSnapshot = null, point = null, current=()=>true) {
  // No evidence budget: suppress automatic popups, not explicit triggers.
  if (budgetMs <= 0) return unknownFallback(kind)
  if (contextReader === null) return menuDecision(null, previous, { kind })
  // 按下快照通常早就回来了（它在按下那一刻就发出去了），这一步几乎不花时间；只给
  // PRESS_WAIT_MS 这么多宽限——超时就当没拍到（少一条判据，不拦这次划词）。
  const pressPending = pressSnapshot?.pending ?? null
  const pressResult = pressPending === null || pressPending === undefined
    ? null
    : await waitFor(pressPending, Math.min(budgetMs, PRESS_WAIT_MS))
  const pressProbe = pressResult === 'timeout' || pressResult === null || pressResult === undefined
    ? null
    : { ...pressResult, driftPx: snapshotDrift(pressSnapshot) }
  const first = await waitFor(pending, budgetMs)
  if (first !== 'timeout') {
    // 双击最常见的失败形态不是"探针慢"，而是它**很快给了一个空答复**（ready 但
    // selectionLength=0）：第二下松手时词选区还没生效。加大预算没用——探针早就回来了，
    // 得等选区落定再读一次（同一坐标，只重试一次）。
    let result = first
    if ((kind==='double'||kind==='drag') && !result?.selection?.trim() && result?.source!=='shell' && point) {
      await delay(kind==='double'?DOUBLE_RECHECK_MS:55)
      if (!current() || !canRead(point)) return {open:false,reason:'superseded'}
      const rechecked = await waitFor(contextReader.probe({ x: point.x, y: point.y }, { retries: 1, press:point.press,shell: foregroundIsExplorer() }), 200)
      if (rechecked !== 'timeout' && rechecked !== null) {
        result = rechecked
        applyProbe(point, result, 'uia-recheck')
      }
    }
    return menuDecision(result, previous, { kind, pressProbe })
  }
  const grace = Math.min(1000, budgetMs * 3)
  const second = await waitFor(pending, grace)
  // 宽限期也用完：还是读不到 → open 为 null（交给剪贴板核实，见 confirmByClipboard）。
  if (second === 'timeout') return menuDecision(null, previous, { kind, reason: 'timeout' })
  return menuDecision(second, previous, { kind, pressProbe })
}

/** 快照上量到的"读数到手时指针离按下点多远"（没量到给 null，policy 那边按可信处理）。 */
function snapshotDrift(pressSnapshot) {
  const drift = pressSnapshot?.driftPx
  return Number.isFinite(drift) ? drift : null
}

/**
 * UIA 判不了（`open: null`）时，用**剪贴板**核实一次"这次手势到底有没有选中文字"。
 *
 * 为什么只能靠剪贴板：办公套件（WPS 的 Qt 版最典型）整个窗口树里都没有文档的 TextPattern
 * ——实测 WPS PPT 的 UIA 树 376 个节点里只有两个功能区长条是文本控件，UIA 对"选没选中
 * 文字"无话可说。而 Ctrl+C 是**真的会说话**的：真选中文字就会复制出文字；拖动一个形状/
 * 窗口则什么都复制不出来（这正是"选中元素并拖动也弹菜单"的判别点）。
 *
 * 代价与边界都交给 selection.mjs 那几条规则（终端跳过、用户正在按 Ctrl+C 就不注入、只认
 * 前台窗口自己写的那次、用完把用户原来的文字放回去）；拿不准就**不表态**，由调用方退回
 * 老行为（见 policy.mjs 的 unknownFallback）。
 *
 * 核实成功时顺手把文字记进这次选区：点菜单项时就不用再复制一遍了。
 *
 * @param selection - 这次划词的锚点对象（核实成功会写入 `text` / `textSource`）。
 * @returns `{ state, reason, length, ...诊断 }`；state 是 `text`（复制出文字了）/
 *   `none`（复制出来的是别的格式、确认没在选文字）/ `unknown`（两轮核实仍超时：拿不准，
 *   调用方应退回 unknownFallback）/ `skipped`（跑不起来：终端、用户正在 Ctrl+C、或关掉了核实）。
 */
async function confirmByClipboard(selection, current) {
  if (!CONFIRM_BY_CLIPBOARD || TEXT_SOURCE === 'uia' || selection.kind !== 'drag' || !COPY_PROBE_APPS.has(selection.sourceApp.toLowerCase())) {
    return { state: 'skipped', reason: 'disabled', length: 0 }
  }
  const attempt = () =>
    captureSelection(api, {
      allowed: pid => current() && allowsPid(pid) && allowsPid(selection.sourcePid),
      checkOwner: OWNER_CHECK,
      // 这次注入是我们自己发的：没复制出文字（典型：把形状/窗口复制走了）时把用户原来的
      // 文字放回去，免得他们的剪贴板被我们弄丢（见 selection.mjs 的 restoreWhenEmpty）。
      restoreWhenEmpty: true,
      textOnly: true,
      timeoutMs: CONFIRM_TIMEOUT_MS,
      onReport: (report) => {
        state.lastConfirm = report
      },
    })
  // 双击的第二下松手时词选区未必已经生效：先静置一会儿再注入 Ctrl+C。
  if (CONFIRM_SETTLE_MS > 0) await delay(CONFIRM_SETTLE_MS)
  let captured = await attempt()
  let report = state.lastConfirm
  let reason = typeof report?.reason === 'string' ? report.reason : 'timeout'
  // 首轮"超时且剪贴板一次都没被写过"再给一次机会：浏览器/PDF 里无障碍树慢一拍时，
  // Ctrl+C 可能刚好赶在选区生效之前。首轮写过内容却没文字（复制了图片/形状）就不重试了
  // ——再按一次 Ctrl+C 结局一样。
  const wroteNothing = !(Number(report?.writes) > 0)
  if (captured === null && reason === 'timeout' && wroteNothing && CONFIRM_RETRY_MS >= 0) {
    if (CONFIRM_RETRY_MS > 0) await delay(CONFIRM_RETRY_MS)
    captured = await attempt()
    report = state.lastConfirm
    reason = typeof report?.reason === 'string' ? report.reason : 'timeout'
  }
  const detail = {
    writes: Number.isFinite(Number(report?.writes)) ? Number(report.writes) : null,
    owner: typeof report?.owner === 'string' ? report.owner : null,
    elapsedMs: Number.isFinite(Number(report?.elapsedMs)) ? Number(report.elapsedMs) : null,
    injected: report?.injected === true,
    userCopyObserved: report?.userCopyObserved === true,
    foregroundClass: typeof report?.foregroundClass === 'string' ? report.foregroundClass : '',
  }
  if (captured !== null && captured.trim() !== '') {
    const text = clampSelection(captured, MAX_TEXT)
    selection.text = text
    selection.textSource = 'clipboard-confirm'
    return { state: 'text', reason: 'ok', length: text.length, formats: report?.formats ?? [], ...detail }
  }
  if (reason === 'terminal' || reason === 'user-copy') return { state: 'skipped', reason, length: 0, ...detail }
  // 重试后仍然超时：**不知道**有没有选中文字（不是"确认没有"）。以前把它折成 none，
  // 于是拖选连 unknownFallback 的兜底都被吞掉——现在单独一档，交给调用方按 kind 兜底。
  if (reason === 'timeout') return { state: 'unknown', reason, length: 0, formats: [], ...detail }
  return { state: 'none', reason, length: 0, formats: report?.formats ?? [], editor: report?.editor ?? null, ...detail }
}

/**
 * 剪贴板核实失败后再用 UIA 补读一次。
 *
 * Ctrl+C 注入经常会把无障碍树"焐热"：第一次探针读不到，按过一次 Ctrl+C 之后反而能读了。
 * 读到非空就当作"迟到的证据"（reason = selection-late）；读不到返回 null，由调用方退回
 * unknownFallback。
 *
 * @param selection - 这次划词的锚点对象（补读成功会写入 `text` / `textSource`）。
 * @returns 读到的文字（非空）或 null。
 */
async function reprobeSelection(selection, press) {
  if (contextReader === null) return null
  try {
    const result = await waitFor(
      contextReader.probe({ x: selection.x, y: selection.y }, { retries: 1, press: selection.press, shell: foregroundIsExplorer() }),
      220,
    )
    if (result === 'timeout' || result === null || result === undefined) return null
    const pressProbe = press?.result ? { ...press.result, driftPx: snapshotDrift(press) } : null
    if (!menuDecision(result, state.lastMenuSelection, { kind: selection.kind, pressProbe }).open) return null
    applyProbe(selection, result, 'uia-late')
    const text = typeof selection.text === 'string' ? selection.text.trim() : ''
    return text === '' ? null : text
  } catch (error) {
    reportError('probe-late', error)
    return null
  }
}

/**
 * 用剪贴板复核选中的文字（只在"拖选"手势上做）。
 *
 * UIA 的 TextPattern 在 Chrome/PDF 这类应用里经常只交出选区的一部分（实测：拖选一整段
 * 公式文字，UIA 只给 39 个字），菜单和回答窗的「原文」就跟着短了。Ctrl+C 拿到的是应用
 * 自己定义的完整选区，所以以它为准：复核成功且内容不同就换掉；超时/没选区就保留 UIA
 * 结果（不阻塞、不丢词）。
 *
 * @param selection - 这次划词的锚点对象（`kind` 区分拖选/双击）。
 * @param resolved - `resolveSelection` 的结果 `{ text, source }`（可为 null）。
 * @returns `{ text, source }`；复核失败时原样返回 resolved。
 */
async function verifySelectionByClipboard(selection, resolved) {
  if (resolved === null || resolved === undefined) return resolved
  if (selection === null || selection === undefined) return resolved
  // 双击选词走 UIA 就够准（词边界由应用自己给）；只对拖选做复核，避免每次双击都注入按键。
  if (selection.kind !== 'drag') return resolved
  // 用户显式要求"只用 UIA、绝不碰剪贴板"时不做复核。
  if (TEXT_SOURCE === 'uia') return resolved
  const text = typeof resolved.text === 'string' ? resolved.text : ''
  if (text.trim() === '') return resolved
  try {
    const captured = await captureSelection(api, {
      allowed: pid => sourceIsCurrent(selection) && allowsPid(pid) && allowsPid(selection.sourcePid),
      checkOwner: OWNER_CHECK,
      restoreWhenEmpty: true,
      textOnly: true,
      timeoutMs: VERIFY_SELECTION_MS,
      onReport: (report) => {
        state.lastVerify = report
      },
    })
    const copied = typeof captured === 'string' ? captured : ''
    if (!copied.trim() || normalizeSelectionText(copied) === normalizeSelectionText(text)) return resolved
    state.lastVerify = {
      source: 'clipboard-verify',
      uiaLength: text.length,
      clipboardLength: copied.length,
      at: Date.now(),
    }
    return { text: clampSelection(copied, MAX_TEXT), source: 'clipboard-verify' }
  } catch (error) {
    reportError('verify-selection', error)
    return resolved
  }
}

/** 比较两段选区文字时忽略空白差异（换行/空格由应用自己决定）。 */
function normalizeSelectionText(text) {
  return String(text).replace(/\s+/g, ' ').trim()
}

function showMenu(selection) {
  if (!menuReady() || !allowsPid(selection.sourcePid)) return null
  selection.sourceApp ??= basename(processImage(api, selection.sourcePid) || '')
  const {x,y,top} = selectionAnchor(selection)
  state.selection = selection
  menu.selection = selection
  menu.dark = systemDark()
  layout = menuLayout(menuItems(config), true)
  menu.visible = true
  menu.anchor = { x, y, top }
  menu.hover = -1
  state.lastMenuShownAt = Date.now()
  Object.assign(menuUi, { dark: menu.dark, hover: -1, pressed: null, layout, style: config.style })
  positionMenu(menu.anchor, GAP)
  armMenuTimer()
  return menu.rect
}

function positionMenu(point, gap, scale = monitorScaleForPoint(api, point.x, point.y)) {
  const work = workAreaForPoint(api, point.x, point.y)
  const { x, y, width, height } = menuGeometry(layout, work, scale, point, gap)
  menuWindow.show(x, y, width, height)
  syncMenuRect()
}

function armMenuTimer() {
  if (menu.timer !== null) clearTimeout(menu.timer)
  menu.timer = setTimeout(() => {
    if (menuWindow.state.drag || menu.hover >= 0) return armMenuTimer()
    hideMenu('timeout')
  }, MENU_TIMEOUT_MS)
  menu.timer.unref?.()
}

/** 收起划词菜单（不影响回答窗口）。 */
function hideMenu(reason) {
  if (menu.timer !== null) {
    clearTimeout(menu.timer)
    menu.timer = null
  }
  if (menu.visible) {
    state.lastMenuDismiss = { reason, at: Date.now() }
    // 这个菜单绑的是哪段文字：菜单收起后，"手势没碰到 + 文字没变"的那次探针就是它。
    if (menu.selection) state.lastMenuSelection = menu.selection.text ?? ''
    // 仅用于诊断，不凭超时时间重新显示旧选区。
    state.lastMenuShownAt = Date.now()
    menu.visible = false
    if (menuReady()) menuWindow.hide()
  }
  menu.rect = null
  menu.hover = -1
  menu.selection = null
}

function sourceIsCurrent(selection) {
  return !selection.hwnd || (selection.hwnd === api.GetForegroundWindow() && selection.sourcePid === foregroundPid())
}

async function resolveSelection(selection) {
  if (typeof selection.text === 'string' && selection.text.trim() !== '') {
    // 已经有了（/simulate 预置，或预读早于点击完成并写好了）：直接用。
    return { text: selection.text, source: selection.textSource === '' ? 'preset' : selection.textSource }
  }
  const attempts = []
  if (TEXT_SOURCE !== 'clipboard') {
    const prefetched = selection.pending === null || selection.pending === undefined ? null : await selection.pending
    applyProbe(selection, prefetched, 'uia-prefetch')
    attempts.push({ source: 'uia-prefetch', text: prefetched === null ? '' : prefetched.selection })
    if (prefetched === null && contextReader !== null) {
      const fresh = await contextReader.probe({ x: selection.x, y: selection.y }, { retries: CLICK_PROBE_RETRIES, shell: foregroundIsExplorer() })
      applyProbe(selection, fresh, 'uia-fresh')
      attempts.push({ source: 'uia-fresh', text: fresh === null ? '' : fresh.selection })
    }
  }
  const picked = pickSelection(attempts)
  if (picked !== null) return picked
  if (TEXT_SOURCE === 'uia') return null
  // 兜底：注入一次 Ctrl+C 读剪贴板（只在点了菜单按钮之后走这里）。
  const captured = await captureSelection(api, {
    allowed: pid => sourceIsCurrent(selection) && allowsPid(pid) && allowsPid(selection.sourcePid),
    checkOwner: OWNER_CHECK,
    onReport: (report) => {
      state.lastCapture = report
    },
  })
  const fallback = pickSelection([{ source: 'clipboard', text: captured === null ? '' : clampSelection(captured, MAX_TEXT) }])
  return fallback
}

// Reuse the no-activate toolbar for a short, non-interactive error notice.
// Never reopen an old selection or replace a newer toolbar with a late failure.
function notifyFailure(selection, anchor, message) {
  if (!menuReady() || menu.visible || state.selection !== selection || !allowsPid(selection.sourcePid)) return
  layout = menuLayout([{ id: 'notice', name: message }])
  Object.assign(menuUi, { layout, hover: -1, pressed: null })
  menu.visible = true
  positionMenu(anchor, 0)
  menu.timer = setTimeout(() => hideMenu('notice'), 2400)
}

const menuRunQueue = createLatestQueue({
  async run({ action, selection, anchor, settings }, seq) {
    const current = () => menuRunQueue.isLatest(seq) && settings === config && allowsPid(selection.sourcePid)
      && state.selection === selection && sourceIsCurrent(selection)
    let outcome
    try {
      outcome = await showSelectionCard({ action, selection, anchor, settings, current,
        resolve: resolveSelection, verify: verifySelectionByClipboard, ocr: resolveOcrSelection,
        hostFetch, origin: DSH_ORIGIN,
        resolved(result) {
          state.lastResolve = { ok: !!result?.text, source: result?.source ?? '', length: result?.text?.length ?? 0, at: Date.now() }
          if (result) selection.text = result.text
        },
      })
    } catch (error) {
      reportError('show-card', error)
      outcome = { ok: false, message: '卡片未打开，请重试' }
    }
    if (!outcome || !menuRunQueue.isLatest(seq)) return
    if (!outcome.ok) notifyFailure(selection, anchor, outcome.message)
    state.lastCard = { action, ok: outcome.ok, at: Date.now() }
  },
  onError: error => reportError('menu-run', error),
})

/**
 * 点菜单项（原生窗口的点击与 `/click` 验收端点共用）。
 *
 * 必须先取出"这个菜单绑的那次选区"再收菜单——`hideMenu` 会把 `menu.selection` 清掉。
 */
function runMenuAction(action) {
  const selection = menu.selection
  if (!selection || action === 'grip') return
  if (action === 'more' || action === 'back') {
    layout = menuLayout(menuItems(config), true, action === 'more')
    menuUi.layout = layout
    menu.hover = menuUi.hover = -1
    positionMenu(menu.rect, 0)
    armMenuTimer()
    return
  }
  if (action === 'exclude') {
    const box = layout.boxes.find(item => item.id === 'exclude')
    if (!box || box.pending) return
    box.pending = true
    box.name = '正在排除…'
    menuWindow.invalidate()
    void excludeSource(selection).then(() => {
      if (selection === menu.selection) hideMenu('excluded')
    }).catch(error => {
      reportError('exclude', error)
      if (selection !== menu.selection || !layout.boxes.includes(box)) return
      box.pending = false
      box.name = '排除失败'
      menuWindow.invalidate()
    })
    return
  }
  const { x, y } = menu.rect ?? selection
  hideMenu('item-click')
  if (action === 'dismiss') return
  if (action === 'pause') {
    config = { ...config, pausedUntil: Date.now() + 15 * 60000 }
    contextReader?.dispose()
    pressSnapshot = null
    void hostFetch(DSH_ORIGIN + '/api/dsh-floating-assistant/pause', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes: 15 }),
    }).then(response => { if (!response.ok) throw new Error('pause failed ' + response.status) }).catch(error => reportError('pause', error))
    return
  }
  if (selection === null || !action || !allowsPid(selection.sourcePid)) return
  menuRunQueue.submit({ action, selection, anchor: { x, y }, settings: config })
}

function foregroundPid() {
  try {
    const hwnd = api.GetForegroundWindow()
    if (hwnd === null || hwnd === undefined) return 0
    return Number(windowPid(api, hwnd)) || 0
  } catch {
    return 0
  }
}

/** 当前前台窗口的摘要（pid/标题），只给 `/status` 与分流判定留证据。 */
function probeForeground() {
  try {
    const hwnd = api.GetForegroundWindow()
    const hwndType = typeof hwnd
    if (hwnd === null || hwnd === undefined) return { pid: 0, title: '', ptr: String(hwnd), hwndType }
    const pid = Number(windowPid(api, hwnd)) || 0
    return {
      pid,
      title: pid > 0 && allowsPid(pid) ? windowTitle(api, hwnd) || '' : '',
      ptr: String(hwnd),
      hwndType,
    }
  } catch (error) {
    return { pid: 0, title: '', error: String(error?.message ?? error) }
  }
}

function menuActionOf(row) {
  return layout.boxes[row]?.id
}

async function excludeSource(selection) {
  const app = selection.sourceApp
  if (!app || !/^[^\\/:]+\.exe$/i.test(app)) throw new Error('无法识别选区来源应用')
  const response = await hostFetch(DSH_ORIGIN + '/api/dsh-floating-assistant/exclude', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app }),
  })
  if (!response.ok || (await response.json()).ok !== true) throw new Error('排除应用失败')
}

function inRect(point, rect) {
  if (rect === null || rect === undefined) return false
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height
}

/**
 * 手势落地时优先用 UIA 核实选区；仅允许特定应用的拖选通过剪贴板补充验证。
 *
 * @param gesture - 手势（含落点）。
 * @param isCurrent - 这次手势是不是最新的（等待期间用户有没有又划一次）。
 */
async function handleGesture(gesture, isCurrent) {
  if (gesture.hwnd && gesture.hwnd !== api.GetForegroundWindow()) return
  if (!canRead(gesture) || !canRead({ x: gesture.downX ?? gesture.x, y: gesture.downY ?? gesture.y })) return
  state.lastGesture = { ...gesture, hwnd: String(gesture.hwnd ?? ''), at: Date.now() }
  const pressPoint = { x: Number(gesture.downX ?? gesture.x), y: Number(gesture.downY ?? gesture.y) }
  if (insideAssistant(gesture) || insideAssistant(pressPoint)) return
  const selection = {
    text: '',
    /** 这段文字是从哪一步读到的（uia-prefetch / uia-fresh / clipboard / preset）。 */
    textSource: '',
    x: gesture.x,
    y: gesture.y,
    /**
     * 手势**按下**的地方。判断"读到的选区是不是这次手势选出来的"要用它：
     * 菜单收起之后旧选区还留在应用里，光凭落点分不出"这次真选了"和"上次留下的"。
     */
    press: {
      x: Number.isFinite(gesture.downX) ? gesture.downX : gesture.x,
      y: Number.isFinite(gesture.downY) ? gesture.downY : gesture.y,
    },
    at: Date.now(),
    kind: gesture.kind,
    /** 记录来源进程，避免点菜单后误读另一个应用。 */
    sourcePid: foregroundPid(),
    /** 手势那一刻的前台窗口句柄：深度读窗口文本时按句柄找，避免卡片挡住落点后读错窗口。 */
    hwnd: api === null ? null : api.GetForegroundWindow(),
    /** 手势那一刻的前台窗口摘要（排障：确认 sourcePid 是谁）。 */
    fg: probeForeground(),
    context: '',
    contextUnit: '',
    contextState: 'idle',
    /** 在途的 UIA 预读（点菜单项时还要等它）。 */
    pending: null,
  }
  if (!selection.hwnd || !selection.sourcePid) return
  selection.sourceApp = basename(processImage(api, selection.sourcePid) || '')
  const current = () => isCurrent() && selection.hwnd === api.GetForegroundWindow() && selection.sourcePid === foregroundPid()
  if (gesture.kind === 'drag') selection.ocrRect = ocrRectForGesture(gesture, selection) ?? undefined
  const pending = startProbe(selection)
  if (['hotkey', 'ctrl', 'right'].includes(gesture.kind)) {
    // Explicit invocations must never synthesize Ctrl+C, capture a screen, or
    // reuse a previous selection when accessibility reports an empty range.
    const result = await pending
    if (!result?.selection?.trim() || !current() || !canRead(selection)) return
    showMenu(selection)
    return
  }
  deciding = true
  let decision
  let confirm = null
  try {
    decision = await decideMenu(
      pending,
      MENU_DECIDE_MS,
      state.lastMenuSelection,
      gesture.kind,
      gesture.press ?? null,
      selection,
      current,
    )
    if (!current()) return
    if (decision.open === null) {
      // UIA 说不出话（WPS/Office 的 Qt 版这类不暴露文档文本的应用）：用剪贴板核实一次
      // "到底有没有选中文字"——真选中了会复制出文字，拖动形状/窗口则什么都复制不出来。
      confirm = await confirmByClipboard(selection, current)
      if (!current()) return
      if (confirm.state === 'text') {
        const text = normalizeSelectionText(selection.text)
        const stale = text === normalizeSelectionText(state.lastMenuSelection) || text === normalizeSelectionText(gesture.press?.result?.selection ?? '')
        decision = !stale && !confirm.userCopyObserved && ['ours','same-window-tree','wps-document-process'].includes(confirm.owner)
          ? { open: true, reason: 'clipboard' } : { open: false, reason: 'unverified-copy' }
      }
      else if (confirm.state === 'none') decision = { open: false, reason: 'unconfirmed' }
      else {
        // `unknown`（重试后仍超时）/`skipped`：拿不准有没有选中文字。补一次 UIA 读
        // （Ctrl+C 往往把无障碍树焐热了），读到就弹；读不到才按 kind 退回老行为。
        const late = await reprobeSelection(selection, gesture.press)
        decision = late !== null ? { open: true, reason: 'selection-late' } : unknownFallback(gesture.kind)
      }
    }
    // A rectangle alone is not text. Keep OCR for explicit actions only.
  } finally {
    deciding = false
  }
  state.lastMenuDecision = { open: decision.open, reason: decision.reason, kind: gesture.kind, at: Date.now() }
  // 累计计数（/status 的 `reasonCounts`）：键是 `结论:手势:reason`，例如
  // `closed:double:double-unverified`、`open:drag:selection`、`deferred:drag:unknown`。
  // 为什么要累计而不只留最近 20 条：偶发漏弹（一晚上两三次）很快会被后来的成功划词顶出
  // `recentDecisions`，事后没人能看出"到底是哪一档在吞划词"；双击与拖选分开看，因为两者
  // 不弹的根因不一样。剪贴板核实的失败原因另外记成 `confirm:<reason>`。
  const bucket = `${decision.open === true ? 'open' : decision.open === false ? 'closed' : 'deferred'}:${gesture.kind}:${decision.reason}`
  state.reasonCounts[bucket] = (state.reasonCounts[bucket] ?? 0) + 1
  // 剪贴板核实的失败原因单独计数（timeout = 根本没写进剪贴板，not-text-editing = 复制的是别的格式）。
  const confirmReason = typeof confirm?.reason === 'string' ? confirm.reason : ''
  if (confirmReason !== '') {
    const key = `confirm:${confirmReason}`
    state.reasonCounts[key] = (state.reasonCounts[key] ?? 0) + 1
  }
  state.recentDecisions.push({
    at: state.lastMenuDecision.at,
    kind: gesture.kind,
    distance: Math.round(gesture.distance ?? 0),
    open: decision.open,
    reason: decision.reason,
    /** 探针当时读到了什么（null = 这次是"宽限期也用完"的兜底）。 */
    probe: state.lastProbe === null
      ? null
      : { at: state.lastProbe.at, state: state.lastProbe.state, source: state.lastProbe.source, atGesture: state.lastProbe.atGesture ?? null, selectionLength: state.lastProbe.selectionLength ?? 0, className: state.lastProbe.className ?? '' },
    /** 按下那一刻读到的是什么（判"这次手势有没有选出新东西"的对照面）。 */
    pressProbe: summarizePress(gesture.press ?? null),
    /** UIA 判不了时的剪贴板核实结果（null = 这次 UIA 直接给出了结论，没走核实）。 */
    confirm,
    point: { x: gesture.x, y: gesture.y },
    press: { x: gesture.downX, y: gesture.downY },
  })
  if (state.recentDecisions.length > 20) state.recentDecisions.shift()
  if (!isCurrent()) {
    // 等待期间用户又划了一次：这次的结果过期了，绝不能拿它弹菜单。
    state.lastMenuDecision.superseded = true
    return
  }
  if (!decision.open) return
  // DSH 桌面窗口里的划词交给页内客户端（浮出条 + 侧卡作答），不再弹原生菜单，
  // 否则同一个选区会同时出现两套 UI。需要回退旧行为时设 DSH_SELECTION_MENU_IN_DSH=1。
  if (!MENU_IN_DSH) {
    const owner = await resolveDshDesktopPid().catch(() => 0)
    const dshPids = [owner, process.ppid, process.pid].filter((pid) => pid > 0)
    if (dshPids.includes(Number(selection.sourcePid))) {
      state.lastMenuDecision.suppressed = 'dsh-page'
      return
    }
  }
  if (current() && canRead(selection) && selection.text.trim()) showMenu(selection)
}

function insideAssistant(point) {
  return inRect(point, menu.rect)
}

function triggerSelection(kind, point = {}) {
  if (!gestureQueue || !enabled() || !config.triggers.includes(kind)) return
  if (point.x == null && !api.GetCursorPos(point)) return
  if (insideAssistant(point) || !canRead(point)) return
  const pid = foregroundPid()
  if (!pid || pid === process.pid || (!MENU_IN_DSH && pid === dshDesktopPid)) return
  gestureQueue.submit({ gesture: { kind, x: point.x, y: point.y, sourcePid: pid }, settings: config })
}

/** 鼠标轮询：手势检测 + 任意键点到别处收起菜单 + Esc 收起菜单。 */
function startHook() {
  // 手势要串行、且只有最新那次作数：一次手势要等 UIA 的"有没有选中文字"结论（最多
  // MENU_DECIDE_MS），这期间用户完全可能又划一次——拿过期的那次去弹菜单，菜单绑的就不是
  // 用户看着选的那段文字。见 gesture.mjs 的 createLatestQueue。
  gestureQueue = createLatestQueue({
    run: ({ gesture, settings }, seq) => settings === config && (!gesture.sourcePid || foregroundPid() === gesture.sourcePid)
      && handleGesture(gesture, () => settings === config && gestureQueue.isLatest(seq)),
    onError: (error) => reportError('gesture', error),
  })
  let pressWindow = null
  const detector = createGestureDetector({
    // 按下的那一刻拍一张"手势之前的选区"：只有它能把"拖动一个已选中的元素"和"拖选文字"
    // 分开（见 startPressProbe 与 policy.mjs 的 menuDecision）。
    onPress(press) {
      if (!press.second) pressWindow = api.GetForegroundWindow()
      startPressProbe(press)
    },
    onGesture: (gesture) => {
      // 快照跟着手势一起进队列：等待期间用户又按了一下的话，这次手势要用的仍是**它自己
      // 按下时**拍的那张，而不是更新鲜的那张。
      if (!pressWindow || pressWindow !== api.GetForegroundWindow()) return
      gestureQueue.submit({ gesture: { ...gesture, hwnd: pressWindow, press: pressSnapshot }, settings: config })
    },
  })
  const gate = pointerGate()
  const hold = createHoldDetector()
  const down = vk => (Number(api.GetAsyncKeyState(vk)) & 0x8000) !== 0
  const chordKeys = [0x10, 0x12, 0x5b, 0x5c, ...Array.from({ length: 36 }, (_, i) => i < 10 ? 48 + i : 55 + i)]
  let escapePressed = false
  const point = {}
  setInterval(() => {
    try {
      const active = enabled()
      if ((!active && !menu.visible) || !api.GetCursorPos(point)) { detector.reset(); hold({}); return }
      const left = down(VK_LBUTTON), right = down(VK_RBUTTON), middle = down(VK_MBUTTON)
      const inside = insideAssistant(point)
      const { probe, dismiss } = gate({ left, right, middle, inside, enabled: active })
      if (dismiss) {
        gestureQueue.cancel()
        if (menu.visible) hideMenu('outside-click')
      }
      if (probe && !right && !middle && config.triggers.includes('auto')) detector.push({ down: left, x: point.x, y: point.y, time: Date.now() })
      else detector.reset()
      if (config.triggers.includes('ctrl') || config.triggers.includes('right')) {
        const ctrl = down(0x11)
        const kind = hold({ ctrl, right, ...point, time: Date.now(), holdMs: config.holdMs,
          owner: ctrl || right ? foregroundPid() : null, enabled: active && !inside,
          chord: left || middle || ((ctrl || right) && chordKeys.some(down)) })
        if (kind) triggerSelection(kind, point)
      }

      const escapeDown = (Number(api.GetAsyncKeyState(VK_ESCAPE)) & 0x8000) !== 0
      if (escapeDown && !escapePressed) {
        gestureQueue.cancel()
        detector.reset()
        if (menu.visible) hideMenu('escape')
      }
      escapePressed = escapeDown
    } catch (error) {
      reportError('poll', error)
    }
  }, POLL_MS).unref?.()
}

// ---------------------------------------------------------------- HTTP（状态 / 验收）

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw.trim() === '' ? {} : JSON.parse(raw)
}

function respondJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

const server = createServer((req, res) => {
  // The diagnostic API exposes selected text and can trigger input. Never expose it to other local apps.
  if (managed && (!token || req.headers['x-dsh-companion'] !== token)) return respondJson(res, 403, { ok: false })
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/status') {
    respondJson(res, 200, {
      ok: true,
      hookEnabled: HOOK_ENABLED,
      pausedUntil: config.pausedUntil,
      triggers: config.triggers,
      menuTimeoutMs: MENU_TIMEOUT_MS,
      /** 手势落下后给 UIA 的决策窗口（毫秒）。 */
      menuDecideMs: MENU_DECIDE_MS,
      /** 选区文字的来源策略：auto / uia / clipboard。 */
      textSource: TEXT_SOURCE,
      menu: { visible: menu.visible, ready: menuWindow !== null, rect: menu.rect, scale: menu.scale, hover: menu.hover },
      lastCard: state.lastCard,
      // 最近一次截图取词（OCR）：识别慢/失败时看这里，不用再靠猜。
      ocr: ocrLast(),
      /**
       * 每个"弹/不弹"结论累计出现几次（偶发不弹时看这个）。键是 `结论:手势:reason`，
       * 例如 `closed:double:double-unverified`、`open:drag:selection`、`deferred:drag:unknown`；
       * 剪贴板核实的失败原因单独记成 `confirm:<reason>`。
       */
      reasonCounts: state.reasonCounts,
      /** 上一次菜单弹出的时刻（同一段文字过一会儿再划要能再弹）。 */
      lastMenuShownAt: state.lastMenuShownAt,
      lastGesture: state.lastGesture,
      /** 最近一次 UIA 探针读到了什么（菜单呼不出来时先看这里）。 */
      lastProbe: state.lastProbe,
      /** 最近一次"按下那一刻"的选区快照（"这次手势有没有选出新东西"的对照面）。 */
      pressProbe: state.lastPressProbe,
      /** 最近一次"用剪贴板核实有没有选中文字"的报告（UIA 判不了时才走这一步）。 */
      lastConfirm: state.lastConfirm,
      /** 最近一次"用剪贴板复核选区原文"的结果（UIA 只给半截时会换掉它）。 */
      lastVerify: state.lastVerify,
      /** 最近一次"弹不弹菜单"的结论与理由。 */
      lastMenuDecision: state.lastMenuDecision,
      /** 最近一次点菜单项之后，用的是哪个来源的文字。 */
      lastResolve: state.lastResolve,
      /** 此刻的前台窗口（排障：确认 GetForegroundWindow 在这台机器上读得到）。 */
      foreground: probeForeground(),
      /** 最近 20 次"弹不弹"的结论（偶发"划不出来"时按时间顺查看每次的理由）。 */
      recentDecisions: state.recentDecisions,
      /** 上一次菜单收起时绑的那段文字（判断"旧选区"要用它比对）。 */
      lastMenuSelection: { length: state.lastMenuSelection.length, text: state.lastMenuSelection.slice(0, 120) },
      /** 当前菜单绑的那次选区来源（排障「问一问」误判用）。 */
      menuSelection: menu.selection === null
        ? null
        : { sourcePid: menu.selection.sourcePid ?? null, fg: menu.selection.fg ?? null, at: menu.selection.at ?? null },
      /** 最近一次剪贴板兜底取词（只在点菜单项后 UIA 读不到时才有）。 */
      lastCapture: state.lastCapture,
      gestures: gestureQueue === null ? null : gestureQueue.stats(),
      lastMenuDismiss: state.lastMenuDismiss ?? null,
      context: {
        enabled: contextReader !== null,
        /** 这次划词的选区/段落是怎么读到的：reading / ready / none / disabled / error。 */
        state: state.selection === null ? 'idle' : (state.selection.contextState ?? 'idle'),
        unit: state.selection === null ? '' : (state.selection.contextUnit ?? ''),
        /** 这次划词的选中文案长度（UIA 读到、或点菜单项后解析出来的）。 */
        selectionLength: state.selection === null ? 0 : String(state.selection.text ?? '').length,
        length: state.selection?.context?.length ?? 0,
        stats: contextReader === null ? null : contextReader.stats(),
      },
      errors: state.errors.slice(-5),
      dshOrigin: DSH_ORIGIN,
      dshDesktopPid,
    })
    return
  }
  if (req.method === 'POST' && url.pathname === '/simulate') {
    void (async () => {
      try {
        const body = await readJson(req)
        const text = clampSelection(String(body.text ?? '选中文本'), MAX_TEXT)
        const work = primaryWorkArea(api)
        const x = typeof body.x === 'number' ? body.x : work.right - 400
        const y = typeof body.y === 'number' ? body.y : 300
        // 造一个"已经读到选区"的划词锚点（跳过手势与 UIA 探针），供验收脚本走完整链路：
        // 弹菜单 → /click 点菜单项 → 直接拿这里的 text 跑一轮。
        const selection = {
          text,
          textSource: 'preset',
          x,
          y,
          at: Date.now(),
          kind: 'simulate',
          // 允许验收脚本指定来源进程，走与实际菜单相同的应用过滤逻辑。
          sourcePid: body.sourcePid === 'dsh' ? process.ppid : Number(body.sourcePid) || 0,
          context: typeof body.context === 'string' ? body.context : '',
          contextUnit: '',
          contextState: typeof body.context === 'string' && body.context !== '' ? 'ready' : 'idle',
          pending: null,
        }
        const rect = showMenu(selection)
        respondJson(res, 200, { ok: true, menu: rect })
      } catch (error) {
        reportError('simulate', error)
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  // 验收/排障：在某个屏幕坐标上直接跑一次 UIA 探针，看看"菜单为什么不弹"。
  if (req.method === 'POST' && url.pathname === '/probe') {
    void (async () => {
      try {
        const body = await readJson(req)
        if (contextReader === null) {
          respondJson(res, 200, { ok: false, message: 'context reader disabled' })
          return
        }
        const point = { x: Number(body.x ?? 0), y: Number(body.y ?? 0) }
        const retries = Number.isFinite(body.retries) ? Number(body.retries) : undefined
        // press 可以显式给：验收时用"元素看点 A、手势按在 B"复现"旧选区"那一路
        // （不给就按 point 算，跟真实手势里探针点即落点的老行为一致）。
        const press = typeof body.press === 'object' && body.press !== null
          ? { x: Number(body.press.x ?? point.x), y: Number(body.press.y ?? point.y) }
          : point
        // body.shell === false：验收"非 explorer 前台"那一路（WPS PDF 的 #32769 不能被当成桌面）。
        const result = await contextReader.probe(point, { retries, press, shell: body.shell === false ? false : undefined })
        // 按下那一刻读到的是什么：`pressSelection` 显式给（不带就是"没拍到"那一档），
        // 用来复现"拖动一个已选中的元素"（unchanged-selection）与"真的拖选了文字"这两路。
        // `pressDriftPx` 对应真实时序里"读数到手那一刻指针离按下点多远"，用来复现"拍晚了"
        // 那条（浏览器里 UIA 首查慢，读数回来时已经拖完）。
        const drift = Number(body.pressDriftPx)
        const pressProbe = typeof body.pressSelection === 'string'
          ? { selection: body.pressSelection, ...(Number.isFinite(drift) ? { driftPx: drift } : {}) }
          : null
        const provisional = menuDecision(result, '', { kind: typeof body.kind === 'string' ? body.kind : '', pressProbe })
        // `confirm: true` → UIA 判不了时**真的**跑一次剪贴板核实（会注入 Ctrl+C，仅排障用）；
        // 不传的话 open 为 null 只是"待核实"，不会碰剪贴板。
        const owner = api.GetForegroundWindow()
        const sourcePid = foregroundPid()
        const confirm = body.confirm === true && provisional.open === null && canRead(point)
          ? await confirmByClipboard({ kind: body.kind, sourcePid, sourceApp: basename(processImage(api, sourcePid) || '') },
            () => owner === api.GetForegroundWindow() && sourcePid === foregroundPid()) : null
        const decision = confirm === null
          ? provisional
          : confirm.state === 'text'
            ? { open: true, reason: 'clipboard' }
            : confirm.state === 'none'
              ? { open: false, reason: 'unconfirmed' }
              : unknownFallback(typeof body.kind === 'string' ? body.kind : '')
        respondJson(res, 200, {
          ok: true,
          decision,
          selection: result === null ? '' : result.selection,
          context: result === null ? '' : result.text,
          source: result === null ? '' : result.source,
          atGesture: result === null ? null : (result.atGesture ?? null),
          /** 选区矩形（诊断用：看"为什么没弹"时对照着手势落点）。 */
          rects: result === null ? null : (result.rects ?? null),
          className: result === null ? '' : result.className,
          pressProbe,
          confirm,
          stats: contextReader.stats(),
        })
      } catch (error) {
        reportError('probe', error)
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/window') {
    void (async () => {
      try {
        const body = await readJson(req)
        const op = String(body.op ?? '')
        if (op === 'hide-menu') {
          hideMenu('api')
          respondJson(res, 200, { ok: true, menu: menu.visible })
          return
        }
        respondJson(res, 400, { ok: false, message: 'unknown op "' + op + '"' })
      } catch (error) {
        reportError('window', error)
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/click') {
    void (async () => {
      try {
        const body = await readJson(req)
        const target = String(body.target ?? 'menu')
        const cssX = Number(body.x ?? 0)
        const cssY = Number(body.y ?? 0)
        if (target === 'menu') {
          const row = menuRowAt(cssX, cssY, layout)
          // 菜单根本没弹（`menu.selection === null`）时不能回 ok：`runMenuAction` 会在
          // 那里静默 return，一张卡都不开，而脚本收到 ok:true 就当成"点中了"——
          // 验收里"菜单没弹"因此会被判成通过（实测踩过）。
          if (menu.visible !== true || menu.selection === null) {
            respondJson(res, 200, {
              ok: false,
              target,
              row,
              message: 'menu is not open; call /simulate first (or trigger a real selection)',
            })
            return
          }
          if (row >= 0) {
            runMenuAction(menuActionOf(row))
            respondJson(res, 200, { ok: true, target, row })
            return
          }
          // 没点中任何一段就如实说没点中：以前回 ok:true+row:-1，脚本拿它当成功。
          respondJson(res, 200, { ok: false, target, row, message: 'no menu segment at (' + cssX + ',' + cssY + '); y must be within 4..32 DIP' })
          return
        }
        respondJson(res, 400, { ok:false, message:'menu target required' })
      } catch (error) {
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/hittest') {
    void (async () => {
      try {
        const body = await readJson(req)
        const target = String(body.target ?? 'menu')
        if (target === 'menu') {
          respondJson(res, 200, { ok: true, target, zone: 'client', code: hitTestCode('client') })
          return
        }
        respondJson(res, 400, { ok:false, message:'menu target required' })
      } catch (error) {
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/context') {
    void (async () => {
      try {
        const body = await readJson(req)
        if (contextReader === null) {
          respondJson(res, 200, { ok: false, message: 'context reader disabled' })
          return
        }
        const point = { x: Number(body.x ?? 0), y: Number(body.y ?? 0) }
        if (body.diagnose === true) {
          respondJson(res, 200, { ok: true, diagnose: await contextReader.diagnose(point) })
          return
        }
        const expected = typeof body.expected === 'string' ? body.expected : undefined
        respondJson(res, 200, { ok: true, context: await contextReader.read(point, expected), stats: contextReader.stats() })
      } catch (error) {
        reportError('context', error)
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/ocr') {
    void (async () => {
      try {
        const body = await readJson(req)
        const rect = {
          x: Number(body.x ?? 0),
          y: Number(body.y ?? 0),
          width: Number(body.width ?? 0),
          height: Number(body.height ?? 0),
        }
        const result = await ocrScreenRect(api, gdi, rect, {
          timeoutMs: Number.isFinite(body.timeoutMs) ? Number(body.timeoutMs) : 9000,
        })
        respondJson(res, 200, { ok: true, rect, ...result })
      } catch (error) {
        reportError('ocr', error)
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  if (req.method === 'POST' && url.pathname === '/capture') {
    void (async () => {
      try {
        const body = await readJson(req)
        const file = String(body.file ?? join(tmpdir(), 'dsh-selection-overlay.bmp'))
        const rect = (body.target ?? 'menu') === 'menu' ? menu.rect : null
        if (rect === null) {
          respondJson(res, 400, { ok: false, message: 'window hidden' })
          return
        }
        const shot = captureScreenRect(api, gdi, rect.x, rect.y, rect.width, rect.height, file)
        respondJson(res, 200, { ok: true, ...shot })
      } catch (error) {
        respondJson(res, 500, { ok: false, message: String(error?.message ?? error) })
      }
    })()
    return
  }
  respondJson(res, 404, { ok: false, message: 'not found' })
})

if (managed) {
  const control = createInterface({ input: process.stdin })
  control.on('close', shutdown)
  control.on('line', line => {
    const packet = JSON.parse(line)
    if (packet.type === 'desk.trigger') { triggerSelection('hotkey'); return }
    if (packet.type === 'desk.focus') {
      void focusDesktop().then(ok => { if (!ok) reportError('focus', '无法唤起 DSH 主窗') }).catch(error => reportError('focus', error))
      return
    }
    const first = !token
    token = packet.token
    config = { triggers: ['auto'], holdMs: 550, pausedUntil: 0, ...packet.config }
    layout = menuLayout(menuItems(config), true)
    contextReader?.dispose()
    pressSnapshot = null
    hideMenu('preferences')
    if (first) void resolveDshDesktopPid().then(pid => process.stdout.write(`host-ready=${pid > 0}\n`))
  })
}

server.listen(Number(process.env.DSH_SELECTION_PORT ?? 0), '127.0.0.1', () => {
  const port = server.address().port
  process.stdout.write(`native-ready=${menuReady()}\n`)
  process.stdout.write('dsh-floating-assistant companion (native) listening on http://127.0.0.1:' + port + ' (hook=' + (HOOK_ENABLED ? 'on' : 'off') + ')\n')
  if (api === null || gdi === null) {
    reportError('init', new Error('koffi / GDI+ 不可用：系统级划词已禁用'))
    return
  }
  if (HOOK_ENABLED) startHook()
})

function shutdown() {
  try {
    contextReader?.dispose()
    menuWindow?.destroy()
    if (gdiReady) gdi.shutdown()
  } finally {
    process.exit(0)
  }
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('uncaughtException', (error) => reportError('uncaught', error))
process.on('unhandledRejection', (error) => reportError('unhandled', error))
