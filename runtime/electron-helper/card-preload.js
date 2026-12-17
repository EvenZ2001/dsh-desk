'use strict'
const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('deskCard',{
  init:()=>ipcRenderer.invoke('deskcard:init'),
  copy:text=>ipcRenderer.invoke('deskcard:copy',text),
  close:()=>ipcRenderer.send('deskcard:control','close'),
  pin:value=>ipcRenderer.send('deskcard:control','pin',!!value),
  fold:value=>ipcRenderer.send('deskcard:control','fold',!!value),
  minimize:()=>ipcRenderer.send('deskcard:control','minimize'),
})
