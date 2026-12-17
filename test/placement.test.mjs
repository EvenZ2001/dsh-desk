import test from 'node:test'
import assert from 'node:assert/strict'
import {selectionAnchor,placePanelBySelection} from '../companion/placement.mjs'
import {createGestureDetector} from '../companion/gesture.mjs'
test('forward, backward and double clicks anchor at the word end',()=>{
  const rects=[{left:100,right:190,top:40,bottom:66}]
  for(const [x,down,kind] of [[100,190,'drag'],[190,100,'drag'],[136,136,'double']]) {
    assert.deepEqual(selectionAnchor({x,y:50,press:{x:down,y:50},rects,kind}),{x:190,y:66,top:40})
  }
  assert.deepEqual(selectionAnchor({x:100,y:40,press:{x:180,y:41},kind:'drag'}),{x:180,y:41})
})
test('panel stays by the menu on a negative monitor even with a distant existing card',()=>{
  const workArea={left:-1440,right:0,top:-900,bottom:0}
  const options={workArea,width:560,height:700,selection:{x:-850,y:-480},gap:10,occupied:[{x:100,y:100,width:600,height:700}]}
  assert.deepEqual(placePanelBySelection(options),{x:-850,y:-700})
  assert.deepEqual(placePanelBySelection({...options,selection:{x:-1340,y:-860}}),{x:-1340,y:-850})
})
test('short drag can be checked without treating release-only travel as a drag',()=>{
  const events=[]; const detector=createGestureDetector({onGesture:e=>events.push(e)})
  for(const [time,down,x] of [[0,true,10],[16,true,13],[32,false,15],[700,true,4],[716,false,20]]) detector.push({down,x,y:0,time})
  assert.deepEqual(events.map(e=>e.kind),['drag'])
})
