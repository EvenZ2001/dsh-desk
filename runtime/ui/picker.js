'use strict'

// Keep the user's choice separate from its resolved label. Only the host
// resolves an empty value at send time, including after a settings change.
function chatTarget(data, restore) {
  return { workspace: restore ? data.workspace ?? '' : '', preset: restore ? data.preset ?? '' : '' }
}

function preserveTarget(target, catalog, config, hasMessages) {
  if (!hasMessages) return target
  return {
    workspace: target.workspace || config.defaultWorkspace || catalog.workspace || '',
    preset: target.preset || config.defaultPreset || catalog.preset || '',
  }
}

function targetOptions(key, catalog, config, selected) {
  const workspace = key === 'workspace'
  const effective = (workspace ? config.defaultWorkspace : config.defaultPreset) || catalog[key]
  const items = new Map()
  if (workspace) items.set('__none__', { id: '__none__', label: '不选项目', detail: '未分组' })
  for (const item of catalog[key + 's'] || []) {
    if (!item?.id || items.has(item.id)) continue
    const title = item.title || item.name || item.path || item.id
    const label = item.path && title === item.path ? title.split(/[\\/]/).filter(Boolean).pop() || title : title
    items.set(item.id, { id: item.id, label, detail: item.path || (label !== item.id ? item.id : '') })
  }
  if (selected && !items.has(selected)) items.set(selected, { id: selected, label: selected, detail: '当前列表中不可用' })
  const resolved = items.get(effective)?.label || effective || (workspace ? '默认项目' : '默认预设')
  return [
    { id: '', label: '跟随设置', detail: resolved, caption: `默认 · ${resolved}` },
    ...Array.from(items.values(), item => ({ ...item, isDefault: item.id === effective })),
  ]
}

function filterTargets(options, query) {
  const parts = query.trim().toLowerCase().split(/\s+/)
  return options.filter(item => {
    const text = `${item.label} ${item.detail} ${item.id} ${item.isDefault || !item.id ? '默认' : ''}`.toLowerCase()
    return parts.every(part => text.includes(part))
  })
}

function setupPicker(buttons, onChange) {
  const popup = document.getElementById('picker')
  const filter = document.getElementById('filter')
  const list = document.getElementById('choices')
  const empty = document.getElementById('noChoices')
  const labels = { workspace: '项目', preset: 'Agent 预设' }
  const options = {}
  let target, key, matches, active

  function close(restoreFocus = false) {
    if (!key) return
    const button = buttons[key]
    key = null
    popup.hidden = true
    button.setAttribute('aria-expanded', 'false')
    filter.setAttribute('aria-expanded', 'false')
    filter.removeAttribute('aria-activedescendant')
    if (restoreFocus) button.focus()
  }

  function update(value, catalog, config) {
    close()
    target = value
    for (const name of Object.keys(labels)) {
      options[name] = targetOptions(name, catalog, config, value[name])
      const current = options[name].find(item => item.id === value[name])
      const button = buttons[name]
      button.querySelector('span').textContent = current.caption || current.label
      button.title = `${labels[name]}：${[current.label, current.detail].filter(Boolean).join(' · ')}`
      button.setAttribute('aria-label', button.title)
      button.dataset.follow = String(!current.id)
    }
  }

  function highlight(index) {
    if (!matches.length) return
    list.children[active]?.classList.remove('active')
    active = (index + matches.length) % matches.length
    const row = list.children[active]
    row.classList.add('active')
    filter.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  }

  function choose(item) {
    if (!key || !item || buttons[key].disabled) return
    const name = key
    close(true)
    if (target[name] !== item.id) onChange({ ...target, [name]: item.id })
  }

  function render() {
    matches = filterTargets(options[key], filter.value)
    active = -1
    filter.removeAttribute('aria-activedescendant')
    empty.hidden = Boolean(matches.length)
    list.hidden = !matches.length
    list.replaceChildren(...matches.map((item, index) => {
      const row = document.createElement('div')
      row.id = `choice-${index}`
      row.title = [item.label, item.detail].filter(Boolean).join('\n')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(item.id === target[key]))
      const name = document.createElement('span')
      name.textContent = item.label
      row.append(name)
      if (item.isDefault) {
        const badge = document.createElement('small')
        badge.textContent = '默认'
        row.append(badge)
      }
      if (item.detail) {
        const detail = document.createElement('div')
        detail.textContent = item.detail
        row.append(detail)
      }
      row.addEventListener('click', () => choose(item))
      return row
    }))
    list.scrollTop = 0
    highlight(filter.value.trim() ? 0 : Math.max(0, matches.findIndex(item => item.id === target[key])))
  }

  function position() {
    if (!key) return
    const anchor = buttons[key].getBoundingClientRect()
    popup.style.left = `${Math.max(10, Math.min(anchor.left, innerWidth - popup.offsetWidth - 10))}px`
    popup.style.bottom = `${innerHeight - anchor.top + 6}px`
  }

  function open(name) {
    if (!options[name]) return
    close()
    key = name
    popup.hidden = false
    popup.setAttribute('aria-label', `选择${labels[key]}`)
    list.setAttribute('aria-label', labels[key])
    buttons[key].setAttribute('aria-expanded', 'true')
    filter.value = ''
    filter.placeholder = key === 'workspace' ? '搜索项目名称或路径' : '搜索 Agent 预设'
    filter.setAttribute('aria-label', filter.placeholder)
    filter.setAttribute('aria-expanded', 'true')
    position()
    render()
    filter.focus()
  }

  for (const name of Object.keys(labels)) {
    buttons[name].addEventListener('click', () => key === name ? close(true) : open(name))
    buttons[name].addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        open(name)
      }
    })
  }
  filter.addEventListener('input', render)
  filter.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'Tab') return close(true)
    if (event.key === 'Escape') close(true)
    else if (event.key === 'Enter') choose(matches[active])
    else if (event.key === 'ArrowDown') highlight(active + 1)
    else if (event.key === 'ArrowUp') highlight(active - 1)
    else return
    event.preventDefault()
  })
  function dismiss(event) {
    if (key && !popup.contains(event.target) && !buttons[key].contains(event.target)) close()
  }
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('focusin', dismiss)
  list.addEventListener('mousedown', event => {
    if (event.target.closest('[role="option"]')) event.preventDefault()
  })
  window.addEventListener('resize', position)
  window.addEventListener('blur', () => close())
  return { update, close }
}
