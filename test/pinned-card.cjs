// Run with Electron on Windows. No model calls or desktop input.
const {app}=require('electron')
const {setup}=require('../runtime/electron-helper/cards.cjs')
const assert=require('node:assert/strict')
const wait=()=>new Promise(resolve=>setTimeout(resolve,100))
app.on('window-all-closed',()=>{})
app.whenReady().then(async()=>{
  const show=setup({offline:true})
  for(const action of ['ask','translate','explain','summarize','custom-0']){
    const card=await show({payload:{action,customName:'Test',text:'test',x:400,y:250,style:'claude',theme:'dark'}})
    const w=card.win
    w.setOpacity(0);w.setIgnoreMouseEvents(true);w.showInactive();await wait()
    const click=async i=>{await w.webContents.executeJavaScript(`document.querySelectorAll('.dst-card-actions button')[${i}].click()`);await wait()}
    assert(w.isAlwaysOnTop());w.setAlwaysOnTop(false);await click(0)
    assert(card.pinned&&w.isAlwaysOnTop());w.emit('blur');await wait();assert(!w.isDestroyed())
    w.setAlwaysOnTop(false);await wait();assert(w.isAlwaysOnTop(),'lost topmost')
    await click(1);assert(card.height&&w.isAlwaysOnTop());await click(1);assert(!card.height&&w.isAlwaysOnTop())
    w.hide();w.showInactive();await wait();assert(w.isAlwaysOnTop())
    await click(0);assert(!card.pinned);w.emit('blur');await wait()
    assert(w.isVisible(),'unpin must keep the card open');await wait()
    w.emit('blur');await wait();assert(w.isDestroyed());console.log(action,'ok')
  }
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
