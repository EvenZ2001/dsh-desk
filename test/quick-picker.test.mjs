import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../runtime/ui/picker.js', import.meta.url), 'utf8')
const { chatTarget, preserveTarget, targetOptions, filterTargets } = runInNewContext(
  `${source}\n;({ chatTarget, preserveTarget, targetOptions, filterTargets })`,
)
const catalog = {
  workspaces: [
    { id: 'a', path: 'D:\\One\\报告', title: '报告' },
    { id: 'b', path: 'D:\\Two\\报告', title: '报告' },
    { id: 'c', path: 'C:\\目录\\草稿', title: 'C:\\目录\\草稿' },
  ],
  presets: [{ id: 'p', title: '通用' }, { id: 'q', title: '研究' }],
  workspace: 'a', preset: 'p',
}
const config = { defaultWorkspace: '__none__', defaultPreset: 'q' }

test('a fresh panel follows settings while a restored panel retains its actual placement', () => {
  const data = { config, workspace: 'b', preset: 'p' }
  assert.deepEqual({ ...chatTarget(data, false) }, { workspace: '', preset: '' })
  assert.deepEqual({ ...chatTarget(data, true) }, { workspace: 'b', preset: 'p' })
  assert.equal(chatTarget({ workspace: '__none__' }, true).workspace, '__none__')
})

test('follow, explicit ungrouped and real projects are distinct even when default is ungrouped', () => {
  const options = targetOptions('workspace', catalog, config, '')
  assert.deepEqual(Array.from(options, item => item.id), ['', '__none__', 'a', 'b', 'c'])
  assert.equal(options[0].detail, '不选项目')
  assert.equal(options[1].isDefault, true)
  assert.equal(targetOptions('workspace', { workspace: '__none__' }, {}, '')[0].detail, '不选项目')
  const presets = targetOptions('preset', catalog, config, '')
  assert.deepEqual(Array.from(presets, item => item.id), ['', 'p', 'q'])
  assert.equal(presets[0].detail, '研究')
  assert.equal(targetOptions('preset', catalog, {}, '')[0].detail, '通用')
})

test('search disambiguates duplicate names, keeps full paths and tolerates unavailable targets', () => {
  const options = targetOptions('workspace', catalog, {}, 'removed')
  assert.equal(options.find(item => item.isDefault).id, 'a')
  assert.equal(options.at(-1).id, 'removed')
  assert.equal(filterTargets(options, '  TWO  报告 ')[0].id, 'b')
  assert.equal(filterTargets(options, '目录')[0].label, '草稿')
  assert.equal(filterTargets(options, '不存在').length, 0)
  assert.equal(filterTargets(options, ' ').length, options.length)
})

test('settings changes only resolve following values for ongoing conversations', () => {
  const fresh = { workspace: '', preset: '' }
  assert.equal(preserveTarget(fresh, catalog, config, false), fresh)
  assert.deepEqual({ ...preserveTarget(fresh, catalog, config, true) }, { workspace: '__none__', preset: 'q' })
  assert.deepEqual({ ...preserveTarget(fresh, catalog, {}, true) }, { workspace: 'a', preset: 'p' })
  const explicit = { workspace: 'b', preset: 'p' }
  assert.deepEqual({ ...preserveTarget(explicit, catalog, config, true) }, explicit)
})
