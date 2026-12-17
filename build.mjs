import {readFileSync,writeFileSync} from 'node:fs'
import {Script} from 'node:vm'
import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
const source = name=>readFileSync(new URL(name,import.meta.url),'utf8')
const code = [
  `window.__ModuleLoader__.load({id:'dsh-desk',factory(require){`,
  `const overlay=(()=>{`,source('./selection/client.js'),`return {apply,SettingsSection}})()`,
  `const preferences={};`, `(function(require,exports){`,source('./client.js'),`})(require,preferences);`,
  `return {inject:['slots','locale'],apply(ctx,config){overlay.apply(ctx); preferences.apply(ctx,config,overlay.SettingsSection)}}`,
  `}})`
].join('\n')
new Script(code)
await build({absWorkingDir:fileURLToPath(new URL('.',import.meta.url)),stdin:{contents:[
  source('./selection/client.js'),
  `const css=document.createElement('style'); css.textContent=CSS; document.head.appendChild(css);`,
  `require('react-dom/client').createRoot(document.getElementById('root')).render(react.createElement(Overlay,{ctx:{get(){}}}))`
].join('\n'),resolveDir:fileURLToPath(new URL('.',import.meta.url)),sourcefile:'desktop-card-entry.js'},bundle:true,platform:'browser',minify:true,define:{'process.env.NODE_ENV':'"production"'},outfile:'runtime/ui/card.js'})
writeFileSync(new URL('./bundle.js',import.meta.url),code)
