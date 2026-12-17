export const labels = { explain: '解释', summarize: '总结', translate: '翻译', ask: '问一问' }
const clean = (value, size) => typeof value === 'string' ? Array.from(value.trim()).slice(0, size).join('') : ''

export function processName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim().split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '')
  return name === 'dsh next' ? 'dsh' : name
}

export function preferences(raw = {}) {
  const triggers = Array.isArray(raw.triggers) ? [...new Set(raw.triggers.filter(id => ['auto','hotkey','ctrl','right'].includes(id)))] : ['auto']
  const actions = Array.isArray(raw.actions) ? [...new Set(raw.actions.filter(id => typeof id === 'string' && Object.hasOwn(labels, id)))] : Object.keys(labels)
  const custom = (Array.isArray(raw.custom) ? raw.custom : []).map(item => ({
    name: clean(item?.name, 8).replace(/[\r\n\t]/g, ' '), prompt: clean(item?.prompt, 2000),
  })).filter(item => item.name && item.prompt).slice(0, 8).map((item, index) => ({ ...item, id: `custom-${index}` }))
  return {
    helperPid: Number.isSafeInteger(raw.helperPid) && raw.helperPid > 0 ? raw.helperPid : 0,
    selectionEnabled: raw.selectionEnabled !== false,
    triggers,
    holdMs: Number.isFinite(raw.holdMs) ? Math.max(350, Math.min(1500, Math.round(raw.holdMs))) : 550,
    pausedUntil: Number.isFinite(raw.pausedUntil) ? Math.max(0, raw.pausedUntil) : 0,
    style: ['claude', 'codex', 'dsh'].includes(raw.style) ? raw.style : 'dsh',
    theme: ['light', 'dark'].includes(raw.theme) ? raw.theme : 'system',
    filter: raw.filter === 'allow' ? 'allow' : 'deny',
    apps: [...new Set((Array.isArray(raw.apps) ? raw.apps : []).map(processName).filter(Boolean))],
    actions, custom,
  }
}

export function publicPreferences(config) {
  return { ...config, custom: config.custom.map(({ name, id }) => ({ name, id })) }
}

export function menuItems(config) {
  return [...config.actions.map(id => ({ id, name: labels[id] })), ...config.custom]
}

export function permits(config, image, pid) {
  if (!config.selectionEnabled || (config.helperPid > 0 && config.helperPid === pid)) return false
  if (!config.apps.length) return config.filter === 'deny'
  const name = processName(image)
  return !!name && config.apps.includes(name) === (config.filter === 'allow')
}
