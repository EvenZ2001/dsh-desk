/**
 * 划词的两条纯策略：**菜单该不该弹**、**这次到底用哪段文字**。
 *
 * 为什么单独拎出来：这两条判断决定了用户能不能呼出菜单、以及回答的是不是他选的那段，
 * 全是踩坑最多的地方——把它们从 main.mjs 的时序代码里拆成纯函数，才能用假数据钉住。
 * 这里不碰任何系统 API。
 */

/** 折叠空白后的文字，用来比对"是不是同一段"。 */
function fold(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * 按下快照的"信任期"（像素）：读数到手的那一刻，指针离按下点有多远以内还算**手势之前**。
 *
 * 为什么需要：按下快照是异步读的，探针发出去了不等于读到的是那一刻的状态。浏览器（Chrome/
 * Edge）的 UIA 首查常要 100ms 以上，拖选一段 80px 只要 150ms——读数回来时用户早就拖完了，
 * 于是"按下那一刻"读到的是**这次拖拽自己选出来的文字**，跟松开时一模一样，被判成
 * `unchanged-selection`（这次手势没改动选区）→ 菜单再也不出来。用户报的就是这条：
 * 第一次划词因别的理由没弹出，之后每次重划同一段都被这条挡住。
 *
 * 判据用"读数到手时指针挪了多远"而不是"读了多久"：指针没动，读数再慢也代表按下时的状态
 * （办公套件里拖一个已选中的形状正是这样——探针慢，但形状一直是选中的，读数照样是真的）；
 * 指针已经跑出去了，读数就可能是这次手势自己造出来的。WPS/Office 的 PPT 里这条判据不怎么
 * 受影响：它们的 UIA 树里根本没有文档的 TextPattern，按下快照本来就是空的（`before === ''`
 * 直接跳过这条分支）。
 */
export const PRESS_SETTLE_SLOP = 12

/**
 * 允许"选区矩形"在两帧之间抖动多少像素仍算"原地没动"。
 * 用来区分：
 * - 用户在文本区重新划了同一段（矩形基本不动）→ 应该弹；
 * - 用户在拖一个已选中的形状/单元格（矩形跟着指针挪了）→ 不弹。
 */
export const SELECTION_MOVE_SLOP = 6


/**
 * 这张按下快照拍得够不够"及时"——能不能代表**手势之前**的选区。
 *
 * 判据是 `driftPx`：读数到手那一刻，指针离按下点有多远（调用方量，见 companion/main.mjs
 * 的 startPressProbe）。三种情形，**只有第一种有资格当"没改动选区"的证据**：
 * - `true`：量到了且指针没离开按下点（≤ {@link PRESS_SETTLE_SLOP}）→ **可信**；
 * - `false`：量到了、指针已经跑出去了 → **拍晚了**，读数多半是这次手势自己改出来的，丢掉；
 * - `null`：位置没量到（老数据、GetCursorPos 失败、探针关掉）→ **说不准**，不下结论。
 *
 * 为什么"说不准"要单列，而不是像老版本那样当成可信：把它当可信时，`pressProbe` 有文字、
 * 位置又恰好量不到，一次**重新划同一段**的手势就会被判成 unchanged-selection 而吞掉
 * （README 里记的"极短又极快的一次拖选"就是它，用户看到的是"这一段再也划不出来"）。
 * 宁可少一条保护——拖对象还有"矩形有没有跟着指针挪"这条兜着（见 {@link rectsMoved}）——
 * 也不能反过来把用户真的划词吞掉。
 *
 * @param pressProbe - 按下快照摘要（`{ selection, driftPx }`，可为 null）。
 * @returns `true` = 可信；`false` = 拍晚了；`null` = 说不准。
 */
function pressTiming(pressProbe) {
  if (pressProbe === null || pressProbe === undefined) return null
  const drift = pressProbe.driftPx
  if (!Number.isFinite(drift)) return null
  return drift <= PRESS_SETTLE_SLOP
}

/**
 * 判断两段选区矩形有没有"跟着指针一起挪动"。
 *
 * @param pressRects - 按下快照里的矩形数组（`{left,top,right,bottom}[]`），可能为 null。
 * @param releaseRects - 松开时探针读到的矩形数组，可能为 null。
 * @returns `true` = 明显挪动了（对象拖动）；`false` = 没挪动（原地重划）；
 *   `null` = 矩形信息不全，调用方按"不知道"处理。
 */
function rectsMoved(pressRects, releaseRects) {
  if (!Array.isArray(pressRects) || !Array.isArray(releaseRects)) return null
  if (pressRects.length === 0 || releaseRects.length === 0) return null
  if (pressRects.length !== releaseRects.length) return null
  for (let i = 0; i < pressRects.length; i++) {
    const a = pressRects[i]
    const b = releaseRects[i]
    if (
      a === null || b === null ||
      typeof a !== 'object' || typeof b !== 'object'
    ) return null
    const keys = ['left', 'top', 'right', 'bottom']
    for (const key of keys) {
      const av = Number(a[key])
      const bv = Number(b[key])
      if (!Number.isFinite(av) || !Number.isFinite(bv)) return null
      if (Math.abs(av - bv) > SELECTION_MOVE_SLOP) return true
    }
  }
  return false
}

/** 自动弹出需要本次选区证据。null 表示 UIA 无结论，可按应用类型补查；false 不再兜底。 */
export function menuDecision(probe, previous, options = {}) {
  if (probe === null || probe === undefined) {
    // UIA 说不出话来：**不表态**。调用方会用剪贴板核实一次（open 为 null 就是"待核实"）。
    return { open: null, reason: options.reason ?? 'unknown' }
  }
  const selected = fold(probe.selection)
  if (selected === '') {
    // 手势落在桌面/任务栏这类系统外壳上：外壳不含可选文本，也是"确实没在选文字"。
    if (probe.source === 'shell') return { open: false, reason: 'shell' }
    // 普通元素带 TextPattern 却报不出选区：**不能**就此认定"没在选文字"——WPS/Office
    // 的探针可能只命中一个跟文档无关的文本控件（比如功能区），那里本来就没有选区。
    // 这一档同样**不表态**，交给剪贴板核实去区分"真选中了文字"和"在拖对象/窗口"。
    return { open: null, reason: 'unknown' }
  }
  // 按下和松开选区相同，可信快照即能排除旧选区；快照时间未知时还需对象移动证据。
  const before = fold(options.pressProbe?.selection)
  if (before !== '' && before === selected) {
    const timing = pressTiming(options.pressProbe)
    const moved = rectsMoved(options.pressProbe?.rects, probe.rects)
    if (timing === true) return { open: false, reason: 'unchanged-selection' }
    if (timing === null && moved === true) return { open: false, reason: 'unchanged-selection' }
  }
  // 1) 手势碰到了这段选区（按下点或松开点就在它附近）：这次手势选的就是它。
  if (probe.atGesture === true) return { open: true, reason: 'selection' }
  // 双击没有拖选的字符边界吸附问题：读到文字但没有命中选区，不足以证明这次选了词。
  // 必须在文字差异兜底之前拒绝，否则旧选区与上次菜单文本不同就会在空白处误弹。
  if (options.kind === 'double') return { open: false, reason: 'double-not-at-gesture' }
  // A positive miss is not a missing rectangle. Never revive a distant range
  // solely because the last menu showed something else (or timed out).
  if (probe.atGesture === false) return { open: false, reason: 'not-at-gesture' }
  // Providers with no rectangles need positive evidence of a new range.
  const last = fold(previous)
  if (selected !== last && selected !== before && pressTiming(options.pressProbe) === true) return { open: true, reason: 'selection' }
  return { open: false, reason: 'stale-selection' }
}

/** 无法确认文字的手势不自动弹窗，手动调用不走此分支。 */
export function unknownFallback(kind) {
  return { open: false, reason: kind === 'double' ? 'double-unverified' : 'drag-unverified' }
}

/**
 * 手势框出的屏幕矩形（物理像素），给 OCR 用。
 *
 * ⚠️ 形状必须对着**真实的手势对象**：`gesture.x/y` 是松开点、`gesture.downX/downY` 是按下点，
 * `gesture.at` 是**时间戳**（不是点）。早期版本按 `gesture.at.x/y` 取松开点，于是每次都是
 * `NaN` → 返回 null → **图片取词这条路一次都没跑起来过**（实测：Edge 里对着一张带文字的
 * 截图拖选，确认链已经正确报 `non-text-copy`、决定也退到 `unconfirmed`，OCR 却始终没被调用）。
 *
 * 只认"按下点 → 松开点"的外接框；太小的框（<48px）不识别——那多半是单击/双击误判。
 *
 * @param gesture - 手势对象（`{x,y,downX,downY,press}`；也兼容 `at:{x,y}` 的老形状）。
 * @param selection - 这次划词的锚点（缺 down/up 时兜底）。
 * @param minSize - 最小边长（像素），默认 48。
 * @returns `{x,y,width,height}` 或 null。
 */
export function ocrRectForGesture(gesture, selection = null, minSize = 48) {
  if (gesture === null || gesture === undefined) return null
  const at = typeof gesture.at === 'object' && gesture.at !== null ? gesture.at : null
  const press = gesture.press ?? null
  const upX = at?.x ?? gesture.x
  const upY = at?.y ?? gesture.y
  const downX = gesture.downX ?? press?.x ?? selection?.x
  const downY = gesture.downY ?? press?.y ?? selection?.y
  const x1 = Number(downX)
  const y1 = Number(downY)
  const x2 = Number(upX ?? selection?.x)
  const y2 = Number(upY ?? selection?.y)
  if (![x1, y1, x2, y2].every((value) => Number.isFinite(value))) return null
  const width = Math.abs(x2 - x1)
  const height = Math.abs(y2 - y1)
  if (width < minSize || height < minSize) return null
  return {
    x: Math.round(Math.min(x1, x2)),
    y: Math.round(Math.min(y1, y2)),
    width: Math.round(width),
    height: Math.round(height),
  }
}

/**
 * 卡片尺寸的唯一真值：DIP → 物理像素。
 *
 * 为什么尺寸只能存 DIP：`SetWindowPos`/`WM_SIZE`/`GetWindowRect` 全在物理像素里，很容易
 * 顺手把读到的物理值记成"用户的尺寸"。但物理值一离开那扇屏就失效——同一个 475×575
 * 在 125% 上是 380×460 DIP，换到 150% 就只剩 317×383，字挤在一起、右下留白（实测踩过）。
 * 所以对外只存 DIP，每次显示按**这扇卡要去的那块屏**的缩放现算物理像素。
 *
 * @param dip - `{ width, height }`（DIP）；缺失或非正数返回 null。
 * @param scale - 目标屏的缩放（1.0 = 96dpi）。
 * @returns `{ width, height }`（物理像素，已取整）或 null。
 */
export function panelPixelSize(dip, scale) {
  if (dip === null || dip === undefined) return null
  const s = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1
  const width = Math.round((Number(dip.width) || 0) * s)
  const height = Math.round((Number(dip.height) || 0) * s)
  if (width <= 0 || height <= 0) return null
  return { width, height }
}

/**
 * 物理像素 → DIP（`panelPixelSize` 的反向，`WM_SIZE` 里记用户尺寸时用）。
 *
 * 取整到 1/100 DIP：物理像素都是整数，除回去常常是 316.666…，原样存下来会让
 * "显示 → WM_SIZE → 记尺寸"这一圈每转一次就漂一点。两位小数足够，且换算回物理像素
 * 稳定（见单测的往返用例）。
 */
export function panelDipSize(size, scale) {
  if (size === null || size === undefined) return null
  const s = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1
  const width = (Number(size.width) || 0) / s
  const height = (Number(size.height) || 0) / s
  if (!(width > 0) || !(height > 0)) return null
  return { width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100 }
}

/**
 * 从几个来源里挑出这次要用的选区文字（按调用方给的优先级）。
 *
 * 优先级由调用方排：菜单弹出时的 UIA 预读 → 点菜单项时的 UIA 补读 → 剪贴板兜底。
 * 剪贴板放最后，是因为它要注入一次 Ctrl+C 并短暂接管用户的剪贴板——只在 UIA 真的
 * 读不到时才付这个代价。
 *
 * @param sources - `{ source, text }[]`（source 只用于诊断）。
 * @returns `{ text, source }`（text 保持原样，不做 trim——选区里的换行/缩进是用户的原文）；
 *   一个都没有时返回 null。
 */
export function pickSelection(sources) {
  for (const entry of Array.isArray(sources) ? sources : []) {
    const text = typeof entry?.text === 'string' ? entry.text : ''
    if (text.trim() === '') continue
    return { text, source: typeof entry?.source === 'string' ? entry.source : 'unknown' }
  }
  return null
}
