// Toolbar drawing and hit testing in DIP.
import { rgb } from './gdi.mjs'
import { menuItems, preferences } from '../preferences.mjs'

/** 深浅主题共用同一层级：正文底色、引用底色、蓝色强调与辅助文本。 */
export const THEMES = {
  dark: { menu: '#1c2433', layer1: '#273142', labelPrimary: '#eef3fb', labelSecondary: '#b9c6d9', labelTertiary: '#8fa1b8', hoverAlpha: 0x20, borderAlpha: 0x20, accent: '#7da6ff', danger: '#ff8f9c', success: '#7adbb5' },
  light: { menu: '#ffffff', layer1: '#f4f7fc', labelPrimary: '#1a1e2e', labelSecondary: '#3d4656', labelTertiary: '#5a6478', hoverAlpha: 0x10, borderAlpha: 0x1e, accent: '#2f63e0', danger: '#c03d50', success: '#1f7e60' },
}

export const MODES = {
  menu: { width: 328, height: 36, radius: 10 },
}

/** 取调色板（按明暗主题）。 */
const variants = {
  claude: {
    light: ['#fffdf8','#f3eee4','#352f29','#584d44','#766659','#a34422','#f9e7dd','#faf6ef'],
    dark: ['#282623','#34312d','#faf5ed','#d7ccc2','#bbaca0','#f6a580','#52392e','#23211f'],
  },
  codex: {
    light: ['#ffffff','#f1f3f4','#161819','#424749','#656c6f','#087559','#def5ed','#f8fafa'],
    dark: ['#191b1c','#272a2b','#f5f7f7','#c9cfcf','#a2acac','#65dfb9','#1c4136','#141617'],
  },
}
export function palette(dark, style = 'dsh') {
  const mode = dark ? 'dark' : 'light'
  const t = { ...THEMES[mode] }
  const colors = variants[style]?.[mode]
  if (colors) [t.menu,t.layer1,t.labelPrimary,t.labelSecondary,t.labelTertiary,t.accent,t.soft,t.footer] = colors
  return {
    ...t,
    menuColor: rgb(t.menu),
    layer1Color: rgb(t.layer1),
    labelPrimaryColor: rgb(t.labelPrimary),
    labelSecondaryColor: rgb(t.labelSecondary),
    labelTertiaryColor: rgb(t.labelTertiary),
    hoverColor: rgb(t.accent, t.hoverAlpha),
    borderColor: rgb(dark ? '#a8bddb' : '#7186a5', t.borderAlpha),
    dividerColor: rgb(dark ? '#a8bddb' : '#7186a5', dark ? 0x18 : 0x14),
    accentSoftColor: rgb(t.soft ?? (dark ? '#2b3d60' : '#eef3ff')),
    footerColor: rgb(t.footer ?? (dark ? '#19202d' : '#f9fbff')),
    accentColor: rgb(t.accent),
    dangerColor: rgb(t.danger),
    successColor: rgb(t.success),
  }
}

/** 菜单绘制与命中共享段尺寸，避免点按错位。 */
const MENU = { padding: 4, segmentWidth: 80, segmentHeight: 28 }

const defaultItems = menuItems(preferences())
export function menuLayout(items = defaultItems, controls = false, expanded = false) {
  if (controls && expanded && items.length) items = [
    { id: 'pause', name: '暂停15分' }, { id: 'dismiss', name: '关闭本次' }, { id: 'exclude', name: '排除该应用' },
  ]
  const widest = Math.max(3, ...items.map(item => Array.from(item.name).length))
  const cell = controls && expanded ? 320 / 3 : Math.max(MENU.segmentWidth, 32 + 15 * widest)
  const rows = Math.max(1, Math.ceil(items.length / Math.max(1, Math.floor(360 / cell))))
  const columns = Math.ceil(items.length / rows)
  const edge = controls && items.length ? 26 : 0
  const contentWidth = columns * cell
  const height = 2 * MENU.padding + rows * MENU.segmentHeight
  const boxes = items.map((item, i) => {
    const row = Math.floor(i / columns)
    const width = contentWidth / Math.min(columns, items.length - row * columns)
    return { ...item, x: MENU.padding + edge + i % columns * width,
      y: MENU.padding + row * MENU.segmentHeight, width, height: MENU.segmentHeight }
  })
  if (edge) {
    const rail = { y: MENU.padding, width: edge, height: height - 2 * MENU.padding }
    boxes.push({ ...rail, id: 'grip', x: MENU.padding },
      { ...rail, id: expanded ? 'back' : 'more', x: MENU.padding + edge + contentWidth })
  }
  return { boxes, width: 2 * (MENU.padding + edge) + contentWidth, height }
}

// All anchors and work areas are physical pixels, including negative desktops.
export function menuGeometry(layout, work, scale, point, gap = 8) {
  const s = Math.min(scale, (work.right - work.left) / layout.width, (work.bottom - work.top) / layout.height)
  const width = Math.round(layout.width * s), height = Math.round(layout.height * s)
  const offset = Math.round(gap * s)
  const below = point.y + offset
  const top = gap && below + height > work.bottom ? (point.top ?? point.y) - offset - height : below
  return {
    x: Math.max(work.left, Math.min(Math.round(point.x + offset), work.right - width)),
    y: Math.max(work.top, Math.min(Math.round(top), work.bottom - height)), width, height,
  }
}

export function menuPixelHit(x, y, layout, size) {
  return menuRowAt(x * layout.width / size.width, y * layout.height / size.height, layout)
}
export function menuRowAt(x, y, layout = menuLayout()) {
  return layout.boxes.findIndex(box => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)
}

function actionIcon(action) {
  if (action === 'dismiss') return 'close'
  if (action === 'exclude') return 'exclude'
  if (action === 'pause') return 'pause'
  if (action === 'summarize') return 'doc'
  if (action === 'translate') return 'translate'
  if (action === 'ask') return 'ask'
  return 'lens'
}

export function paintMenu(painter, width, height, state) {
  const p = palette(state.dark, state.style)
  const layout = state.layout ?? menuLayout()
  const sx = width / layout.width, sy = height / layout.height
  const s = Math.min(sx, sy)
  painter.fillRoundRect(0, 0, width, height, MODES.menu.radius * s, p.menuColor)
  painter.strokeRoundRect(0.5 * s, 0.5 * s, width - s, height - s, MODES.menu.radius * s, p.borderColor, Math.max(1, s))
  const segs = layout.boxes
  for (let i = 0; i < segs.length; i++) {
    const box = segs[i]
    const left = box.x * sx, top = box.y * sy, w = box.width * sx, h = box.height * sy
    if (box.x > MENU.padding) painter.line(left, top + 4*s, left, top + h - 4*s, p.dividerColor, 1)
    const active = state.hover === i
    if (active) {
      // 整段胶囊底色 + 文字加粗变色：轻量但一眼能认出当前项。
      painter.fillRoundRect(left, top, w, h, 8 * s, p.hoverColor)
    }
    // 图标 + 标签，水平居中，垂直居中于段高。
    // ⚠️ 标签宽度必须**量出来**：写死 34 DIP 时两个字的"解释/总结/翻译"刚好，三个字的
    // "问一问"会被截成"问…"；按 13 DIP/字粗估又会把两个字的也截断（字距比字宽大）。
    if (!box.name) {
      const x = left + w / 2, y = height / 2
      const color = active ? p.accentColor : p.labelSecondaryColor
      if (box.id === 'back') {
        for (const dir of [-1,1]) painter.line(x - 3*s, y, x + 2*s, y + dir*5*s, color, 1.6*s)
      } else {
        const grip = box.id === 'grip'
        for (const dx of grip ? [-2.5,2.5] : [-5,0,5]) for (const dy of grip ? [-5,0,5] : [0]) {
          painter.fillCircle(x + (dx-1.4)*s, y + (dy-1.4)*s, 2.8*s, color)
        }
      }
      continue
    }
    const labelSize = 13 * s
    const measured = painter.measure(box.name, { size: labelSize })
    const labelW = Math.min(w - 22 * s, Math.max(24 * s, measured.width + 4 * s))
    const iconW = 14 * s
    const gap = 4 * s
    const totalW = iconW + gap + labelW
    const cx = left + (w - totalW) / 2
    const iconY = top + (h - iconW) / 2
    drawIcon(painter, actionIcon(box.id), cx, iconY, iconW, p.accentColor, s)
    painter.text(box.name, cx + iconW + gap, top, labelW, h, { size: labelSize, middle: true, center: true, color: active ? p.accentColor : p.labelPrimaryColor })
  }
}

export function drawIcon(painter, id, x, y, size, color, s = 1) {
  const u = size / 16
  const px = (v) => x + v * u
  const py = (v) => y + v * u
  const w = Math.max(1, 1.4 * u)
  // 所有图标共用线宽与折线路径，不混用实心喇叭或实心星形。
  const path = (points, closed = false) => {
    const vertices = closed ? [...points, points[0]] : points
    for (let i = 0; i + 1 < vertices.length; i++) {
      painter.line(px(vertices[i][0]), py(vertices[i][1]), px(vertices[i + 1][0]), py(vertices[i + 1][1]), color, w)
    }
  }
  switch (id) {
    case 'ask': {
      // 对话气泡 + 三个点：菜单里"问问"那一格（把原文引用进会话去问）。
      painter.strokeRoundRect(px(1.8), py(3), 12.4 * u, 8 * u, 2.6 * u, color, w)
      path([[5, 11], [5, 13.6], [8.2, 11]])
      for (const dx of [4.4, 8, 11.6]) painter.fillCircle(px(dx), py(7), 0.9 * u, color)
      return
    }
    case 'lens': {
      // 放大镜：解释 = 凑近看清含义
      painter.strokeEllipse(px(2.8), py(2.6), 8.4 * u, 8.4 * u, color, w)
      path([[9.9, 9.7], [13.9, 13.7]])
      return
    }
    case 'doc': {
      // 文档：总结 = 把长文收成一页
      path([[4.2, 2.4], [8.6, 2.4], [11.8, 5.6], [11.8, 13.2], [4.2, 13.2]], true)
      path([[8.6, 2.4], [8.6, 5.6], [11.8, 5.6]])
      path([[6, 8.2], [10, 8.2]])
      path([[6, 10.6], [10, 10.6]])
      path([[6, 12.8], [8.4, 12.8]])
      return
    }
    case 'translate': {
      // 双向箭头：翻译 = 在两种语言之间来回转换
      path([[2.6, 5.6], [12.4, 5.6]])
      path([[9.9, 3.3], [12.4, 5.6], [9.9, 7.9]])
      path([[13.4, 10.4], [3.6, 10.4]])
      path([[6.1, 8.1], [3.6, 10.4], [6.1, 12.7]])
      return
    }
    case 'exclude': {
      painter.strokeEllipse(px(2), py(2), 12*u, 12*u, color, w)
      path([[4, 4], [12, 12]])
      return
    }
    case 'pause': {
      for (const xx of [5, 11]) path([[xx, 3], [xx, 13]])
      return
    }
    case 'close': {
      painter.line(px(4.4), py(4.4), px(11.6), py(11.6), color, w)
      painter.line(px(11.6), py(4.4), px(4.4), py(11.6), color, w)
      return
    }
    default:
      return
  }
}
