'use strict'
function normalize(key) {
  if (typeof key !== 'string') throw Error('请填写有效快捷键')
  const parts = key.trim().toUpperCase().split('+').map(x => x.trim())
  const last = parts.pop()
  const mods = ['Ctrl','Alt','Shift','Super'].filter(x => parts.includes(x.toUpperCase()))
  if (!mods.length || mods.length !== parts.length || !/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|SPACE)$/.test(last)) throw Error('请使用修饰键加字母、数字、空格或功能键')
  return [...mods, last === 'SPACE' ? 'Space' : last].join('+')
}

function bind(api, prefs, toggle, capture, trigger) {
  api.unregisterAll()
  const used = new Set()
  function register(key, fn, alternatives) {
    if (!key) return {ok:true,actual:''}
    for (const candidate of [key,...alternatives]) {
      if (used.has(candidate)) continue
      try {
        if (!api.register(candidate,fn)) continue
        used.add(candidate)
        return candidate === key ? {ok:true,actual:key} : {ok:false,actual:candidate,error:`${key} 被占用，暂用 ${candidate}。释放后可重试。`}
      } catch {}
    }
    return {ok:false,actual:'',error:`${key} 无法注册，请在 DSH 设置 → 桌面助手中更换快捷键或重试。`}
  }
  const manual = prefs.selectionEnabled && prefs.triggers?.includes('hotkey') ? prefs.selectionHotkey : ''
  const hotkey = register(prefs.hotkey,toggle,['Ctrl+Alt+Space','Alt+Shift+Space','Ctrl+Shift+Space'].filter(k=>k!==prefs.captureHotkey && k!==manual))
  const captureHotkey = register(prefs.captureHotkey,capture,[])
  const selectionHotkey=register(manual,trigger,[])
  return {hotkey,captureHotkey,selectionHotkey}
}
module.exports = {normalize, bind}
