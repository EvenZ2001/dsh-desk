// Keep pointer coordinates intact for UIA/OCR. Only the visual anchor moves.
export function selectionAnchor(selection) {
  const {x,y,press,kind}=selection
  const lines=(selection.rects??[]).filter(r=>r.right>r.left && r.bottom>r.top && [r.right,r.bottom,r.left,r.top].every(Number.isFinite))
  const drag=kind==='drag' && press
  const end=drag && (press.y>y+12 || (Math.abs(press.y-y)<=12 && press.x>x))?press:{x,y}
  const line=lines.filter(r=>end.y>=r.top-16 && end.y<=r.bottom+16 && end.x>=r.left-36 && end.x<=r.right+36)
    .sort((a,b)=>Math.abs(a.top+a.bottom-2*end.y)-Math.abs(b.top+b.bottom-2*end.y))[0]
  if (!line) return end
  return {x:Math.round(line.right),y:Math.round(line.bottom),top:Math.round(line.top)}
}

export function placePanelBySelection({workArea:w,selection,width,height,gap,occupied=[]}) {
  const clamp=(v,min,max)=>Math.round(Math.max(min,Math.min(max,v)))
  const right=w.right-width,bottom=w.bottom-height
  const sx=selection?.x??(w.left+w.right)/2,sy=selection?.y??(w.top+w.bottom)/2
  const x=clamp(sx,w.left,right)
  const below=sy+gap,above=(selection?.top??sy)-height-gap
  // Prefer a local adjustment when neither side fits, never a screen corner.
  const y=clamp(below<=bottom?below:above>=w.top?above:sy-height*.28,w.top,bottom)
  const fits=(p)=>p.x>=w.left && p.y>=w.top && p.x<=right && p.y<=bottom && !occupied.some(o=>
    p.x<o.x+o.width+6 && p.x+width>o.x-6 && p.y<o.y+o.height+6 && p.y+height>o.y-6)
  const base={x,y}
  if(fits(base)) return base
  for(const p of [{x,y:above},{x:sx-width-gap,y},{x:sx+gap,y}]) if(fits(p)) return p
  return {x:clamp(x+gap,w.left,right),y:clamp(y+gap,w.top,bottom)}
}
