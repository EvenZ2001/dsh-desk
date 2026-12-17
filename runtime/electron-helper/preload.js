'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Set()
function dispatch(frame) {
  for (const listener of listeners) {
    try {
      listener(frame)
    } catch {
      /* a renderer callback must not break the channel */
    }
  }
}
ipcRenderer.on('float:event', (_event, frame) => dispatch(frame))
ipcRenderer.on('desk:appearance', (_event, appearance) => dispatch({ type: 'appearance', appearance }))

contextBridge.exposeInMainWorld('float', {
  appearance() {
    return ipcRenderer.invoke('desk:appearance')
  },
  search(query) {
    return ipcRenderer.invoke('desk:search', query)
  },
  file(action, path) {
    return ipcRenderer.invoke('desk:file', action, path)
  },
  request(method, params) {
    return ipcRenderer.invoke('float:request', { method, params })
  },
  capture() {
    return ipcRenderer.invoke('float:capture')
  },
  prewarmCapture() {
    ipcRenderer.send('float:capture-prewarm')
  },
  stopCapturePrewarm() {
    ipcRenderer.send('float:capture-stop-prewarm')
  },
  resizeBy(dx, dy) {
    return ipcRenderer.invoke('float:resize-by', { dx, dy })
  },
  hide() {
    return ipcRenderer.invoke('float:hide')
  },
  quit() {
    return ipcRenderer.invoke('float:quit')
  },
  onEvent(callback) {
    listeners.add(callback)
    return () => listeners.delete(callback)
  },
})
