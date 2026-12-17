'use strict'

// CommonJS entry embedded by the combined DSH client factory.
const React = require('react')
const { createElement: h, useState, useEffect, useRef } = React
const id = 'dsh-desk'
const actions = ['explain', 'summarize', 'translate', 'ask']
const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super']
const copy = {
  zh: {
    general: '常规与外观', panel: '快捷框', selectText: '划词', search: '搜索',
    noProject: '不选项目', noProjectHelp: '使用独立空目录，不绑定任何项目。保存的会话会出现在「未分组」。',
    activation: '触发方式', toolbar: '工具栏动作', connection: '实例与启动路径', editPage: '前往',
    saveAll: '保存全部更改', changedPages: '待保存',
    title: '桌面助手', keys: '全局快捷键', hotkey: '唤起快捷框', captureHotkey: '截图',
    defaults: '新会话', defaultWorkspace: '默认项目', defaultPreset: '默认预设', automatic: '自动选择', defaultsHelp: '自动选择时使用项目列表中的第一个项目和 DSH 默认预设。',
    unavailable: '当前不可用', catalogError: '无法读取项目和预设。已保存的选择不会丢失。',
    history: '历史记录', keepPanelHistory: '保留快捷框对话', keepSelectionHistory: '保留划词对话',
    historyHelp: '保留的对话可在 DSH 侧栏查看。关闭后，快捷框仍使用所选 Agent 预设，主会话仅在内存中运行。选择「继续聊天」一定会保存对话。工具、附件和记忆仍遵循 DSH 设置。',
    files: '本地文件搜索', everythingEnabled: '使用 Everything 搜索文件', everythingInstance: '实例名称', everythingPath: '程序路径（可选）',
    instanceHelp: '默认实例请留空。使用 Everything 1.5 命名实例时，填写对应的实例名。',
    pathHelp: '保存 Everything.exe 的完整路径后，可在此确认启动。测试连接不会启动程序或保存设置。',
    openPanel: '打开快捷框', openEverything: '打开已绑定的 Everything', requested: '已发送打开请求', pause: '暂停划词 15 分钟',
    test: '测试连接', testing: '正在连接…', untested: '尚未测试', connected: '已连接', testFailed: '连接失败，请确认 Everything 正在运行并检查实例名。', count: '结果数',
    keyHelp: '点击录制，或直接输入组合键。按 Esc 取消录制，清空截图快捷键可停用它。',
    invalid: '请用 Ctrl、Alt、Shift 或 Super 搭配字母、数字、Space 或 F1–F24。', duplicate: '不同功能不能使用相同的快捷键。',
    record: '录制', listening: '请按组合键…', off: '已停用', active: '已注册', actual: '当前生效',
    conflict: '无法注册，请释放占用或更换组合键。', retryKeys: '重试注册', unknown: '等待确认',
    look: '快捷框与划词外观', style: '界面风格', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色', noActions: '请至少保留一个动作，或关闭划词。',
    selection: '划词助手', selectionEnabled: '启用划词工具栏', actions: '常用动作',
    triggers: '选中文字后触发（可多选）', auto: '自动弹出', triggerKey: '快捷键', ctrl: '长按 Ctrl', right: '长按右键',
    selectionHotkey: '唤起划词工具栏', holdMs: '长按时长（毫秒）', rightHelp: '长按右键不会拦截应用原生菜单。',
    noTriggers: '请至少选择一种触发方式，或关闭划词。', paused: '划词已暂停至', resume: '立即恢复', resumed: '已恢复划词',
    explain: '解释', summarize: '总结', translate: '翻译', ask: '问一问', custom: '自定义动作', add: '添加动作',
    name: '动作名称（最多 8 字）', prompt: '提示词', example: '例如，将选中的内容整理成三条要点。',
    hint: '在提示词中用 {token} 指定选中文字的位置。省略时，文字会附在末尾。', incomplete: '请填写每个动作的名称和提示词。',
    remove: '移除', filter: '应用范围', deny: '排除列表中的应用', allow: '仅在列表中的应用启用', apps: '应用进程名',
    appHelp: '每行一个进程名，也可以用逗号分隔。忽略大小写和 .exe 后缀。', empty: '当前列表为空，所有应用都将停用划词。',
    stopped: '已停止', starting: '正在启动', running: '运行中', failedState: '启动失败', native: '桌面划词', host: '主机连接', ready: '就绪', pending: '未就绪',
    advanced: '划词高级设置（独立自动保存）', save: '保存更改', reset: '撤销更改', dirty: '有未保存的更改', saved: '已保存', loading: '正在读取…',
    busy: '正在应用…', retry: '重试', failed: '无法确认桌面助手状态，请检查连接后重试。', refresh: '刷新状态',
  },
  en: {
    general: 'General & appearance', panel: 'Quick panel', selectText: 'Selection', search: 'Search',
    noProject: 'No project', noProjectHelp: 'Use a separate empty directory without a project. Saved chats appear under Ungrouped.',
    activation: 'Triggers', toolbar: 'Toolbar actions', connection: 'Instance and executable path', editPage: 'Go to',
    saveAll: 'Save all changes', changedPages: 'Unsaved',
    title: 'Desktop assistant', keys: 'Global shortcuts', hotkey: 'Open quick panel', captureHotkey: 'Screenshot',
    defaults: 'New sessions', defaultWorkspace: 'Default project', defaultPreset: 'Default preset', automatic: 'Automatic', defaultsHelp: 'Automatic uses the first project in the list and the DSH default preset.',
    unavailable: 'Unavailable', catalogError: 'Could not load projects and presets. Saved choices are preserved.',
    history: 'History', keepPanelHistory: 'Keep quick panel chats', keepSelectionHistory: 'Keep text selection chats',
    historyHelp: 'Saved chats appear in the DSH sidebar. With history off, the quick panel still runs your agent preset but keeps the main session in memory. Continuing a chat always saves it. Tools, attachments and memory follow DSH settings.',
    files: 'Local file search', everythingEnabled: 'Search files with Everything', everythingInstance: 'Instance name', everythingPath: 'Executable path (optional)',
    instanceHelp: 'Leave blank for the default instance. For a named Everything 1.5 instance, enter its name.',
    pathHelp: 'Save the full path to Everything.exe to launch it here after confirmation. Testing does not launch it or save changes.',
    openPanel: 'Open quick panel', openEverything: 'Open linked Everything', requested: 'Open request sent', pause: 'Pause selection for 15 minutes',
    test: 'Test connection', testing: 'Connecting…', untested: 'Not tested', connected: 'Connected', testFailed: 'Connection failed. Check that Everything is running and verify the instance name.', count: 'Results',
    keyHelp: 'Record a shortcut or type it directly. Esc cancels recording. Clear the screenshot shortcut to disable it.',
    invalid: 'Combine Ctrl, Alt, Shift or Super with a letter, digit, Space or F1–F24.', duplicate: 'Choose different shortcuts for each action.',
    record: 'Record', listening: 'Press keys…', off: 'Disabled', active: 'Registered', actual: 'In use',
    conflict: 'Registration failed. Free the shortcut or choose another.', retryKeys: 'Retry registration', unknown: 'Unconfirmed',
    look: 'Panel and selection appearance', style: 'Style', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark', noActions: 'Keep at least one action or disable selection.',
    selection: 'Text selection', selectionEnabled: 'Enable selection toolbar', actions: 'Quick actions',
    triggers: 'After selection (select one or more)', auto: 'Automatic', triggerKey: 'Shortcut', ctrl: 'Hold Ctrl', right: 'Hold right button',
    selectionHotkey: 'Show selection toolbar', holdMs: 'Hold duration (ms)', rightHelp: 'Holding the right mouse button does not block the native context menu.',
    noTriggers: 'Choose a trigger or disable selection.', paused: 'Selection paused until', resume: 'Resume now', resumed: 'Selection resumed',
    explain: 'Explain', summarize: 'Summarize', translate: 'Translate', ask: 'Ask', custom: 'Custom actions', add: 'Add action',
    name: 'Action name (up to 8 characters)', prompt: 'Prompt', example: 'Summarize the selection in three bullet points.',
    hint: 'Use {token} to place the selection in your prompt. Otherwise the text is appended.', incomplete: 'Fill in the name and prompt for each action.',
    remove: 'Remove', filter: 'Application scope', deny: 'Exclude listed apps', allow: 'Only listed apps', apps: 'Process names',
    appHelp: 'Separate process names with commas or new lines. Case and the .exe suffix are ignored.', empty: 'The empty list disables selection in every app.',
    stopped: 'Stopped', starting: 'Starting', running: 'Running', failedState: 'Failed to start', native: 'Desktop selection', host: 'Host connection', ready: 'Ready', pending: 'Not ready',
    advanced: 'Advanced selection settings (auto-saved separately)', save: 'Save changes', reset: 'Discard changes', dirty: 'Unsaved changes', saved: 'Saved', loading: 'Loading…',
    busy: 'Applying…', retry: 'Retry', failed: 'Could not confirm the desktop assistant status. Check your connection and retry.', refresh: 'Refresh status',
  },
}

function shortcut(text) {
  const parts = text.trim().toUpperCase().split(/\s*\+\s*/)
  const key = parts.pop()
  const mods = modifiers.filter(m => parts.includes(m.toUpperCase()))
  if (!mods.length || mods.length !== parts.length || !/^(?:[A-Z0-9]|SPACE|F(?:[1-9]|1\d|2[0-4]))$/.test(key)) return ''
  return [...mods, key === 'SPACE' ? 'Space' : key].join('+')
}

function processes(text) {
  const names = text.split(/[,，;；\n]/).map(s => s.trim().split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase().replace(/^dsh next$/, 'dsh')).filter(Boolean)
  return [...new Set(names)]
}

function preferences(settings) {
  return { defaultWorkspace: '', defaultPreset: '', keepPanelHistory: true, keepSelectionHistory: true,
    everythingEnabled: true, everythingInstance: '', everythingPath: '', triggers: ['auto'], holdMs: 550, selectionHotkey: 'Alt+Q',
    ...settings, apps: settings.apps.join('\n') }
}

function shortcutProblem(draft, hotkey, captureHotkey, selectionHotkey) {
  if (!hotkey || (draft.captureHotkey.trim() && !captureHotkey) || !selectionHotkey) return 'invalid'
  if (hotkey === captureHotkey || (draft.triggers.includes('hotkey') && [hotkey, captureHotkey].includes(selectionHotkey))) return 'duplicate'
  if (draft.selectionEnabled && !draft.triggers.length) return 'noTriggers'
  return ''
}

function binding(draft) {
  return { everythingEnabled: draft.everythingEnabled, everythingInstance: draft.everythingInstance.trim(), everythingPath: draft.everythingPath.trim() }
}

async function deskRequest(route, controller, fallback, data) {
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await fetch('/api/dsh-desk/' + route, {
      signal: controller.signal, cache: 'no-store', mode: 'same-origin',
      ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    })
    const result = await res.json().catch(() => null)
    if (!res.ok || !result || result.ok === false) throw new Error(result?.error || fallback)
    return result
  } finally { clearTimeout(timer) }
}

function catalogOptions(entries, value, t, field) {
  const options = entries.map(({ id, title, path }) => ({ id, label: [title || id, path].filter(Boolean).join(' · ') }))
  const defaults = [{ id: '', label: t('automatic') }]
  if (field === 'defaultWorkspace') defaults.push({ id: '__none__', label: t('noProject') })
  if (value && ![...defaults, ...options].some(item => item.id === value)) options.unshift({ id: value, label: `${t('unavailable')} · ${value}` })
  return [...defaults, ...options]
}

// Merge the external action into both snapshots independently, preserving unrelated draft edits.
function excludeApp(snapshot, app) {
  if (!snapshot || typeof app !== 'string') return snapshot
  const [name] = processes(app)
  if (!name) return snapshot
  const listed = processes(snapshot.apps).includes(name)
  if (snapshot.filter === 'allow') {
    if (!listed) return snapshot
    const apps = snapshot.apps.split(/[,，;；\n]/).filter(item => processes(item)[0] !== name).join('\n')
    return { ...snapshot, apps }
  }
  if (listed) return snapshot
  return { ...snapshot, apps: snapshot.apps + (snapshot.apps && !snapshot.apps.endsWith('\n') ? '\n' : '') + name }
}

const pages = {
  general: ['defaultWorkspace', 'defaultPreset', 'style', 'theme'],
  panel: ['hotkey', 'captureHotkey', 'keepPanelHistory'],
  selectText: ['selectionEnabled', 'keepSelectionHistory', 'triggers', 'selectionHotkey', 'holdMs', 'actions', 'custom', 'filter', 'apps'],
  search: ['everythingEnabled', 'everythingInstance', 'everythingPath'],
}

function changedPages(saved, draft) {
  return Object.keys(pages).filter(page => pages[page].some(field => JSON.stringify(saved[field]) !== JSON.stringify(draft[field])))
}

function Defaults({ t, draft, change }) {
  const [catalog, setCatalog] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    deskRequest('catalog', controller, t('catalogError')).then(result => {
      if (live) setCatalog(Array.isArray(result.workspaces) && Array.isArray(result.presets) ? result : false)
    }).catch(() => { if (live) setCatalog(false) })
    return () => { live = false; controller.abort() }
  }, [attempt])
  if (catalog === null) return row(h('span', { role: 'status' }, t('loading')), h('progress'))
  function select(field, entries) {
    return row(t(field), h('select', { 'aria-label': t(field), value: draft[field], onChange: e => change(field, e.target.value) },
      catalogOptions(entries, draft[field], t, field).map(({ id, label }) => h('option', { key: id, value: id }, label))))
  }
  return catalog ? h(React.Fragment, null, select('defaultWorkspace', catalog.workspaces), select('defaultPreset', catalog.presets), row(h('span', { className: 'dp-note' }, t(draft.defaultWorkspace === '__none__' ? 'noProjectHelp' : 'defaultsHelp'))))
    : row(h('span', { role: 'alert' }, t('catalogError')), h('button', { type: 'button', onClick: () => { setCatalog(null); retry(attempt + 1) } }, t('retry')))
}

function Connection({ t, data }) {
  const [result, setResult] = useState(null)
  const pending = useRef(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])
  async function test() {
    const controller = pending.current = new AbortController()
    setResult('testing')
    try {
      const response = await deskRequest('everything-test', controller, t('testFailed'), data)
      if (pending.current === controller) setResult(response)
    } catch (err) {
      if (pending.current === controller) setResult({ error: err.name === 'AbortError' ? '' : err.message })
    }
  }
  const testing = result === 'testing'
  const failed = result && !testing && result.ok !== true
  const text = failed ? [...new Set([t('testFailed'), result.error].filter(Boolean))].join(' ')
    : result?.ok ? [t('connected'), result.version, Number.isFinite(result.count) && `${t('count')} ${result.count}`].filter(Boolean).join(' · ')
    : t(testing ? 'testing' : 'untested')
  return row(h('span', { role: failed ? 'alert' : 'status', className: result?.ok ? 'dp-ok' : 'dp-note' }, text),
    testing && h('progress'), h('button', { type: 'button', disabled: testing, onClick: test }, t('test')))
}

const row = (...items) => h('div', { className: 'dp-row' }, ...items)

function Recorder({ t, label, change }) {
  const [recording, setRecording] = useState(false)
  const [invalid, setInvalid] = useState(false)
  function keyDown(e) {
    if (!recording) return
    if (e.key === 'Tab') return setRecording(false)
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return setRecording(false)
    if (e.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
    const mods = modifiers.filter((_, i) => [e.ctrlKey, e.altKey, e.shiftKey, e.metaKey][i])
    const key = e.code.replace(/^(Key|Digit)/, '')
    const value = shortcut([...mods, key].join('+'))
    if (!value) return setInvalid(true)
    change(value)
    setRecording(false)
  }
  return h('button', { type: 'button', 'aria-pressed': recording, 'aria-label': `${t('record')} · ${label}`,
    onClick: e => { e.currentTarget.focus(); setInvalid(false); setRecording(!recording) },
    onBlur: () => setRecording(false), onKeyDown: keyDown,
  }, t(recording ? 'listening' : 'record'), recording && invalid && h('span', { role: 'alert' }, t('invalid')))
}

const css = `
.desk-prefs{--edge:var(--dsw-alias-border-l1);--muted:var(--dsw-alias-label-secondary);--accent:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.55;min-width:0;container-type:inline-size;overflow-wrap:anywhere}
.desk-prefs h3{font:inherit;font-weight:600;margin:20px 0 8px}
.desk-prefs .dp-group{border:1px solid var(--edge);border-radius:13px;padding:0 16px;background:var(--dsw-alias-bg-layer-1)}
.desk-prefs .dp-row{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between;padding:13px 0}
.desk-prefs .dp-row+.dp-row{border-top:1px solid var(--edge)}
.desk-prefs .dp-wide{flex-basis:100%;min-width:0}
.desk-prefs .dp-controls{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.desk-prefs :is(button,input,textarea,select){font:inherit;font-size:13px;line-height:20px;color:inherit;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 10px;box-sizing:border-box;min-width:0;background:var(--dsw-alias-bg-base)}
.desk-prefs :is(select,input.dp-file){width:min(100%,360px);flex:none;text-overflow:ellipsis}
.desk-prefs option{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.desk-prefs button{cursor:pointer;background:transparent}
.desk-prefs button:disabled{opacity:.48;cursor:default}
.desk-prefs button:enabled:where(:not([role=switch])):hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--accent)}
.desk-prefs button[aria-pressed=true],.desk-prefs .dp-primary:enabled{background:color-mix(in srgb,var(--accent) 12%,transparent);border-color:color-mix(in srgb,var(--accent) 65%,transparent);font-weight:600}
.desk-prefs :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.desk-prefs input{flex:1;width:174px;font-variant-numeric:tabular-nums}
.desk-prefs textarea{display:block;width:100%;resize:vertical;min-height:60px}
.desk-prefs .dp-note{font-size:12px;color:var(--muted)}
.desk-prefs [role=alert]{color:var(--dsw-alias-state-error-primary);font-size:13px;display:block}
.desk-prefs .dp-ok{color:var(--dsw-alias-state-success-primary)}
.desk-prefs button[role=switch]{display:flex;background:var(--dsw-alias-state-idle-primary);width:36px;padding:3px;border:0;border-radius:20px}
.desk-prefs button[role=switch]:after{content:'';display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-overlay)}
.desk-prefs button[aria-checked=true]{background:var(--accent);justify-content:flex-end}
.desk-prefs fieldset{border:0;margin:0;padding:0;min-width:0}
.desk-prefs.dp-footer{position:sticky;bottom:0;background:var(--dsw-alias-bg-base);padding:12px 0;z-index:1;margin-top:16px;border-top:1px solid var(--edge)}
.desk-prefs .dp-save{justify-content:flex-end}
.desk-prefs .dp-save>span{flex:1;min-width:8em;font-size:13px;font-weight:600}
.desk-prefs .dp-save .dp-primary:enabled{background:var(--accent);color:var(--dsw-alias-bg-base);padding-inline:16px}
.desk-prefs .dp-save .dp-primary:enabled:hover{filter:brightness(.92)}
.desk-prefs .dp-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;padding:4px;background:var(--dsw-alias-bg-layer-2);border-radius:12px}
.desk-prefs .dp-tabs button{position:relative;border-color:transparent;color:var(--muted);padding:7px 10px}
.desk-prefs .dp-tabs button[aria-selected=true]{background:var(--dsw-alias-bg-base);border-color:var(--edge);font-weight:600;color:inherit}
.desk-prefs .dp-tabs button[data-dirty=true]:after{content:'';position:absolute;right:5px;top:5px;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.desk-prefs input[type=range]{accent-color:var(--accent);padding:0}
.desk-prefs .dp-key input{font-family:ui-monospace,monospace}
.desk-prefs .dp-key button{flex:none}
.desk-prefs .dp-group>summary{padding:12px 0;cursor:pointer;font-weight:500}
.desk-prefs .dp-group>summary+.dp-row{border-top:1px solid var(--edge)}
.desk-prefs .dp-group+.dp-group{margin-top:12px}
.desk-prefs progress{max-width:100%;accent-color:var(--accent)}
.desk-prefs .dp-custom{display:grid;gap:8px;border-left:2px solid var(--edge);padding-left:12px}
.desk-advanced>summary{font-size:14px;cursor:pointer;padding:14px 0;font-weight:600;margin-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
@container (max-width:440px){.desk-prefs .dp-tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.desk-prefs .dp-pick,.desk-prefs .dp-save>span:not(:empty){flex-basis:100%}.desk-prefs .dp-pick button{flex:auto}.desk-prefs .dp-key{width:100%}.desk-prefs .dp-group{padding-inline:12px}}
`

function Preferences({ t, advanced }) {
  const [page, setPage] = useState('general')
  const tabs = useRef({})
  const exclusions = useRef([])
  const [saved, setSaved] = useState(null)
  const [draft, setDraft] = useState(null)
  const [status, setStatus] = useState({})
  const [busy, setBusy] = useState('loading')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(null)
  const pausedUntil = Number(status.pausedUntil) || 0
  useEffect(() => {
    function syncSettings(event) {
      const until = event.detail?.pausedUntil
      if (Number.isFinite(until)) setStatus(prev => ({ ...prev, pausedUntil: until }))
      const app = event.detail?.excludedApp
      if (typeof app === 'string' && app.trim()) {
        if (pending.current) exclusions.current.push(app)
        setSaved(prev => excludeApp(prev, app))
        setDraft(prev => excludeApp(prev, app))
      }
    }
    window.addEventListener('dsh-desk:settings', syncSettings)
    return () => window.removeEventListener('dsh-desk:settings', syncSettings)
  }, [])
  useEffect(() => {
    if (!(pausedUntil > Date.now())) return
    const timer = setTimeout(() => setStatus(prev => prev.pausedUntil === status.pausedUntil ? { ...prev, pausedUntil: 0 } : prev), pausedUntil - Date.now())
    return () => clearTimeout(timer)
  }, [pausedUntil])
  async function request(operation, data) {
    pending.current?.abort()
    exclusions.current = []
    const controller = pending.current = new AbortController()
    setBusy(operation)
    setError('')
    setMessage('')
    try {
      if (operation === 'open-panel' || operation === 'open-everything') {
        const result = await deskRequest(operation, controller, t('failed'), {})
        if (pending.current !== controller) return
        if (result.ok !== true) throw new Error(t('failed'))
        setMessage('requested')
        return
      }
      if (operation === 'resume' || operation === 'pause') {
        const pause = operation === 'pause'
        const result = await deskRequest('pause', controller, t('failed'), { minutes: pause ? 15 : 0 })
        if (pending.current !== controller) return
        if (result.ok !== true || !Number.isFinite(result.pausedUntil) || (result.pausedUntil > Date.now()) !== pause) throw new Error(t('failed'))
        window.dispatchEvent(new CustomEvent('dsh-desk:settings', { detail: { pausedUntil: result.pausedUntil } }))
        if (!pause) setMessage('resumed')
        return
      }
      const result = await deskRequest(operation === 'retryKeys' ? 'retry' : 'settings', controller, t('failed'), data)
      if (pending.current !== controller) return
      if (!Array.isArray(result.settings?.apps)) throw new Error(t('failed'))
      const next = exclusions.current.reduce(excludeApp, preferences(result.settings))
      setSaved(next)
      setDraft(next)
      setStatus(result.status || {})
      if (operation === 'save') {
        setMessage('saved')
        window.dispatchEvent(new CustomEvent('dsh-desk:settings', { detail: result.settings }))
      }
    } catch (err) {
      if (pending.current === controller) setError(err.name === 'AbortError' ? t('failed') : err.message)
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy('') }
    }
  }
  useEffect(() => {
    request('loading')
    return () => { pending.current?.abort(); pending.current = null }
  }, [])
  if (!draft) return busy ? h('div', { role: 'status' }, t('loading')) : h('div', { role: 'alert' }, error, ' ',
    h('button', { type: 'button', onClick: () => request('loading') }, t('retry')))

  const changed = changedPages(saved, draft)
  const dirty = changed.length > 0
  const hotkey = shortcut(draft.hotkey)
  const captureHotkey = shortcut(draft.captureHotkey)
  const selectionHotkey = shortcut(draft.selectionHotkey) || (!draft.triggers.includes('hotkey') ? saved.selectionHotkey : '')
  const apps = processes(draft.apps)
  const problem = shortcutProblem(draft, hotkey, captureHotkey, selectionHotkey)
    || (draft.selectionEnabled && !draft.actions.length && !draft.custom.length ? 'noActions'
      : draft.custom.some(a => !a.name.trim() || !a.prompt.trim()) ? 'incomplete' : '')
  function change(field, value) {
    setDraft(prev => ({ ...prev, [field]: value }))
    setError('')
    setMessage('')
  }
  function button(text, onClick, props) {
    return h('button', { type: 'button', onClick, ...props }, text)
  }
  const files = binding(draft)
  function toggle(field, ...items) {
    return row(t(field), button(null, () => change(field, !draft[field]), {
      role: 'switch', 'aria-label': t(field), 'aria-checked': draft[field] }), ...items)
  }
  function fileField(field, placeholder, help) {
    return row(t(field), h('input', { className: 'dp-file', 'aria-label': t(field), value: draft[field], spellCheck: false,
      placeholder, onChange: e => change(field, e.target.value) }), note(t(help)))
  }
  const note = text => h('div', { className: 'dp-wide dp-note' }, text)
  const section = (key, ...items) => h(React.Fragment, null, h('h3', null, t(key)), h('div', { className: 'dp-group' }, ...items))
  function choices(field, keys) {
    const multi = field === 'actions' || field === 'triggers'
    return row(t(field), h('div', { role: 'group', 'aria-label': t(field), className: 'dp-controls dp-pick' }, keys.map(key => {
      const selected = multi ? draft[field].includes(key) : draft[field] === key
      const next = multi ? selected ? draft[field].filter(a => a !== key) : [...draft[field], key] : key
      return button((multi && selected ? '✓ ' : '') + (field === 'style' ? { claude: 'Claude', codex: 'Codex', dsh: 'DSH' }[key] : t(key === 'hotkey' ? 'triggerKey' : key)),
        () => change(field, next), { key, 'aria-pressed': selected })
    })))
  }
  function keyRow(field) {
    const info = status[field]
    const isSelection = field === 'selectionHotkey'
    const changed = draft[field] !== saved[field] || (isSelection && (!saved.triggers.includes('hotkey') || draft.selectionEnabled !== saved.selectionEnabled))
    const disabled = !saved[field] || (isSelection && !draft.selectionEnabled)
    const failed = !changed && !disabled && info?.ok === false
    const label = t(field)
    const state = changed ? 'dirty' : disabled ? 'off' : failed ? 'conflict' : info?.ok ? 'active' : 'unknown'
    return row(h('div', null, label, h('div', { className: 'dp-note' + (state === 'active' ? ' dp-ok' : '') },
      t(state), info?.actual && info.actual !== draft[field] && ` · ${t('actual')} ${info.actual}`)),
      h('div', { className: 'dp-controls dp-key' }, h('input', { 'aria-label': label, value: draft[field], spellCheck: false,
        placeholder: field === 'captureHotkey' ? t('off') : isSelection ? 'Alt+Q' : 'Alt+Space', onChange: e => change(field, e.target.value) }),
      h(Recorder, { t, label, change: value => change(field, value) })),
      failed && info.error && h('div', { className: 'dp-wide', role: 'alert' }, info.error))
  }
  function customAction(action, index) {
    const update = (field, value) => change('custom', draft.custom.map((a, i) => i === index ? { ...a, [field]: value } : a))
    return h('div', { className: 'dp-wide dp-custom', key: index },
      h('div', { className: 'dp-controls' }, h('input', { value: action.name, maxLength: 8, placeholder: t('name'),
        'aria-label': `${t('name')} ${index + 1}`, onChange: e => update('name', e.target.value) }),
      button(t('remove'), () => change('custom', draft.custom.filter((_, i) => i !== index)), { 'aria-label': `${t('remove')} ${action.name || index + 1}` })),
      h('textarea', { value: action.prompt, maxLength: 2000, rows: 3, placeholder: t('example'),
        'aria-label': `${t('prompt')} ${index + 1}`, onChange: e => update('prompt', e.target.value) }))
  }
  const retry = ['hotkey', 'captureHotkey'].some(field => saved[field] && status[field]?.ok === false)
  const service = status.selection
  const state = service?.state === 'failed' ? 'failedState' : service?.state
  const readiness = [['native', service?.nativeReady], ['host', service?.hostReady]]
    .filter(([, ready]) => typeof ready === 'boolean').map(([key, ready]) => `${t(key)} · ${t(ready ? 'ready' : 'pending')}`)
  const problemPage = !hotkey || (draft.captureHotkey.trim() && !captureHotkey) || hotkey === captureHotkey ? 'panel' : 'selectText'
  const pageKeys = Object.keys(pages)
  function activate(key) {
    setPage(key)
    tabs.current[key]?.focus()
  }
  function tab(key, index) {
    const unsaved = changed.includes(key)
    return button(t(key), () => setPage(key), {
      key, ref: node => { tabs.current[key] = node }, role: 'tab', id: `desk-tab-${key}`,
      'aria-controls': `desk-pane-${key}`, 'aria-selected': page === key, tabIndex: page === key ? 0 : -1,
      'data-dirty': unsaved, 'aria-label': unsaved ? `${t(key)} · ${t('dirty')}` : t(key),
      onKeyDown: e => {
        const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: pageKeys.length - 1 }[e.key]
        if (typeof target !== 'number') return
        e.preventDefault()
        activate(pageKeys[(target + pageKeys.length) % pageKeys.length])
      },
    })
  }
  function pane(key, ...items) {
    return h('div', { role: 'tabpanel', id: `desk-pane-${key}`, 'aria-labelledby': `desk-tab-${key}`, hidden: page !== key },
      h('div', { className: 'desk-prefs' }, h('fieldset', { disabled: !!busy, 'aria-busy': !!busy }, ...items)),
      key === 'selectText' && advanced)
  }
  const details = (key, ...items) => h('details', { className: 'dp-group' }, h('summary', null, t(key),
    key === 'filter' && h('span', { className: 'dp-note' }, ` · ${t(draft.filter)} (${apps.length})`)), ...items)
  return h('div', null,
    h('div', { className: 'desk-prefs' }, h('div', { role: 'tablist', className: 'dp-tabs', 'aria-label': t('title') }, pageKeys.map(tab))),
    pane('general', section('defaults', h(Defaults, { t, draft, change })),
      section('look', choices('style', ['claude', 'codex', 'dsh']), choices('theme', ['system', 'light', 'dark']))),
    pane('panel',
    section('keys', keyRow('hotkey'), keyRow('captureHotkey'), row(note(t('keyHelp')),
      button(t('openPanel'), () => request('open-panel')),
      retry && button(t('retryKeys'), () => request('retryKeys', {}), { disabled: dirty }))),
    section('history', toggle('keepPanelHistory', note(t('historyHelp'))))),
    pane('selectText',
    section('selection', toggle('selectionEnabled',
      h('div', { className: 'dp-wide dp-controls dp-note', role: 'status' },
        h('span', { className: state === 'running' ? 'dp-ok' : '' }, t(service?.enabled === false ? 'off' : state || 'unknown')),
        service?.enabled && readiness.join(' / '), button(t('refresh'), () => request('loading'), { disabled: dirty })),
      service?.lastError && h('div', { className: 'dp-wide', role: 'alert' }, service.lastError)),
      pausedUntil > Date.now() ? row(h('span', { role: 'status' }, `${t('paused')} ${new Date(pausedUntil).toLocaleString()}`),
        button(t('resume'), () => request('resume'))) : saved.selectionEnabled && row(button(t('pause'), () => request('pause'))),
      toggle('keepSelectionHistory')),
    section('activation',
      choices('triggers', ['auto', 'hotkey', 'ctrl', 'right']),
      draft.triggers.includes('hotkey') && keyRow('selectionHotkey'),
      draft.triggers.includes('hotkey') && saved.triggers.includes('hotkey') && saved.selectionEnabled && status.selectionHotkey?.ok === false
        && row(button(t('retryKeys'), () => request('retryKeys', {}), { disabled: dirty })),
      (draft.triggers.includes('ctrl') || draft.triggers.includes('right')) && row(`${t('holdMs')} · ${draft.holdMs}`,
        h('input', { type: 'range', 'aria-label': t('holdMs'), min: 350, max: 1500, step: 1, value: draft.holdMs,
          onChange: e => change('holdMs', Number(e.target.value)) }), draft.triggers.includes('right') && note(t('rightHelp')))),
    section('toolbar',
      choices('actions', actions), row(`${t('custom')} · ${draft.custom.length}/8`,
        button('+ ' + t('add'), () => change('custom', [...draft.custom, { name: '', prompt: '' }]), { disabled: draft.custom.length >= 8 }),
        draft.custom.length > 0 && note(t('hint', { token: '{{text}}' })), ...draft.custom.map(customAction))),
    details('filter',
      choices('filter', ['deny', 'allow']), row(h('textarea', { rows: 3, spellCheck: false, value: draft.apps, 'aria-label': t('apps'),
        placeholder: 'chrome.exe\nnotepad.exe', onChange: e => change('apps', e.target.value) }), note(t('appHelp')))),
    draft.filter === 'allow' && !apps.length && h('div', { role: 'alert' }, t('empty'))),
    pane('search',
      section('files', toggle('everythingEnabled', !files.everythingEnabled && note(t('off'))),
        files.everythingEnabled && h(Connection, { key: JSON.stringify(files), t, data: files }),
        files.everythingEnabled && row(button(t('openEverything'), () => request('open-everything'),
          { disabled: !files.everythingPath || changed.includes('search') }), (!files.everythingPath || changed.includes('search')) && note(t('pathHelp')))),
      files.everythingEnabled && details('connection', fileField('everythingInstance', '1.5a', 'instanceHelp'),
        fileField('everythingPath', 'C:\\Program Files\\Everything\\Everything.exe', 'pathHelp'))),
    h('div', { className: 'desk-prefs dp-footer' }, h('div', { className: 'dp-controls dp-save' },
      h('span', { role: error || problem ? 'alert' : 'status', className: message && !dirty ? 'dp-ok' : '' },
        error || (problem ? t(problem) : busy ? t('busy') : dirty ? `${t('changedPages')} · ${changed.map(key => t(key)).join(' / ')}` : message ? `✓ ${t(message)}` : ''), busy && h('progress')),
      problem && page !== problemPage && button(`${t('editPage')} · ${t(problemPage)}`, () => activate(problemPage)),
      dirty && button(t('reset'), () => { setDraft(saved); setError(''); setMessage('') }, { disabled: !!busy }),
      button(t(changed.length > 1 ? 'saveAll' : 'save'), () => request('save', { ...draft, ...files, hotkey, captureHotkey, selectionHotkey, apps }),
        { className: 'dp-primary', disabled: !!busy || !dirty || !!problem }))))
}

function Icon({ size = 16 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('rect', { x: 2, y: 3, width: 20, height: 14, rx: 3 }), h('path', { d: 'M12 17v4m-5 0h10M6 8l3 2-3 2m6 0h5' }))
}

exports.apply = function apply(ctx, config, SettingsSection) {
  ctx.effect(() => ctx.locale.register(id, copy))
  const t = ctx.locale.bind(id)
  function Page() {
    const advanced = SettingsSection && h('details', { className: 'desk-advanced' }, h('summary', null, t('advanced')), h(SettingsSection, { ctx }))
    return h(React.Fragment, null, h('style', null, css), h(Preferences, { t, advanced }))
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order: 40, label: () => t('title'), locale: id }, Page))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id }, Icon))
}
