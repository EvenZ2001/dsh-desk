'use strict'

// Invalidate pending responses immediately, including during debounce and IME input.
function createFileSearch(search, update) {
  let revision = 0
  let timer
  function cancel() {
    clearTimeout(timer)
    revision++
  }
  function run(value, delay = 160) {
    cancel()
    const query = value.trim()
    if (!query) return update([], '输入文件名或扩展名，例如 *.pdf')
    const current = revision
    update([], '正在搜索…')
    timer = setTimeout(async () => {
      try {
        const paths = await search(query)
        if (revision !== current) return
        update(paths, paths.length ? `${paths.length} 条结果 · ↑↓ 选择，双击打开` : '没有找到匹配项，请换个关键词。')
      } catch (error) {
        if (revision === current) update([], fileError(error, '请检查 Everything 是否正在运行。'), true)
      }
    }, delay)
  }
  return { run, cancel }
}

function fileError(error, fallback) {
  return error?.message?.replace(/^Error invoking remote method 'desk:\w+': (?:Error: )?/, '') || fallback
}

function fileShortcut(event) {
  if (event.isComposing || event.altKey || event.metaKey) return
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'c') return 'copy'
  if (event.key === 'Enter' && !event.shiftKey) return event.ctrlKey ? 'reveal' : 'open'
}

function setupFiles(api, toast) {
  const panel = document.getElementById('files')
  const toggle = document.getElementById('filesButton')
  const query = document.getElementById('query')
  const results = document.getElementById('results')
  const status = document.getElementById('searchStatus')
  const retry = document.getElementById('retry')
  const actions = document.getElementById('fileActions')
  const chat = document.getElementById('chatView')
  const models = document.getElementById('modelButton')
  const newChat = document.getElementById('newChatBtn')
  let paths = []
  let index = -1
  let acting = false

  function select(next) {
    if (!paths.length) return
    results.children[index]?.setAttribute('aria-selected', 'false')
    index = (next + paths.length) % paths.length
    const row = results.children[index]
    row.setAttribute('aria-selected', 'true')
    query.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  }

  function render(matches, message, failed = false) {
    paths = matches
    index = -1
    status.textContent = message
    retry.hidden = !failed
    actions.hidden = !paths.length
    query.setAttribute('aria-expanded', String(Boolean(paths.length)))
    query.removeAttribute('aria-activedescendant')
    results.replaceChildren(...paths.map((path, i) => {
      const row = document.createElement('div')
      row.id = `result-${i}`
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', 'false')
      row.title = path
      const name = document.createElement('strong')
      name.textContent = path.split(/[\\/]/).pop() || path
      const location = document.createElement('small')
      location.textContent = path
      row.append(name, location)
      row.addEventListener('click', () => {
        select(i)
        query.focus()
      })
      row.addEventListener('dblclick', () => void perform('open'))
      return row
    }))
    select(0)
  }

  const search = createFileSearch(api.search, render)
  function show(visible) {
    panel.hidden = !visible
    chat.hidden = visible
    models.hidden = visible
    newChat.hidden = visible
    toggle.setAttribute('aria-expanded', String(visible))
    if (visible) {
      search.run(query.value, 0)
      query.focus()
      query.select()
    } else {
      search.cancel()
      document.getElementById('input').focus()
    }
  }

  async function perform(action) {
    const path = paths[index]
    if (!path || acting) return
    acting = true
    try {
      if (await api.file(action, path) !== true) throw new Error('文件操作失败，请重新搜索。')
      if (action === 'copy') toast('已复制路径', 1600)
    } catch (error) {
      toast(fileError(error, '文件操作失败，请重新搜索。'))
    } finally {
      acting = false
    }
  }

  toggle.addEventListener('click', () => show(panel.hidden))
  document.getElementById('backToChat').addEventListener('click', () => show(false))
  retry.addEventListener('click', () => {
    query.focus()
    search.run(query.value, 0)
  })
  query.addEventListener('input', event => {
    if (event.isComposing) search.run('')
    else search.run(query.value)
  })
  query.addEventListener('compositionend', () => search.run(query.value))
  query.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      select(index + (event.key === 'ArrowDown' ? 1 : -1))
      return
    }
    const action = fileShortcut(event)
    if (!action) return
    event.preventDefault()
    if (event.repeat) return
    if (!retry.hidden && action === 'open') search.run(query.value, 0)
    else void perform(action)
  })
  actions.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    query.focus()
    void perform(button.dataset.action)
  })
  return { show, query, visible: () => !panel.hidden }
}
