// A separator moves the shared edge of its two adjacent panes.
export function wireLayout() {
  const main=document.querySelector('main')
  const limits={references:163,listing:268,intro:169,diff:250}
  const panes={
    changes:['listing','diff'],
    stashes:['listing','intro','diff'],
    history:['references','listing','intro','diff']
  }
  const desktop=matchMedia('(min-width:1040px)')
  function reset(tab){
    for(const id of panes[tab])main.style.removeProperty('--'+tab+'-'+id)
  }
  function start(el){
    const tab=document.body.dataset.tab
    const id=el.dataset.resize
    const right=panes[tab][panes[tab].indexOf(id)+1]
    const width=name=>document.getElementById(name).getBoundingClientRect().width
    const a=width(id),b=width(right)
    return delta=>{
      const next=Math.max(limits[id],Math.min(a+delta,a+b-limits[right]))
      main.style.setProperty('--'+tab+'-'+id,next+'px')
      if(right!=='diff')main.style.setProperty('--'+tab+'-'+right,(a+b-next)+'px')
      el.setAttribute('aria-valuenow',Math.round(next))
    }
  }
  for(const el of main.querySelectorAll('[data-resize]')){
    el.addEventListener('pointerdown',event=>{
      if(event.button!==0)return
      event.preventDefault()
      const drag=start(el)
      el.setPointerCapture(event.pointerId)
      el.onpointermove=e=>drag(e.clientX-event.clientX)
      el.onlostpointercapture=()=>{el.onpointermove=null;document.body.classList.remove('resizing')}
      document.body.classList.add('resizing')
    })
    el.addEventListener('dblclick',()=>reset(document.body.dataset.tab))
    el.addEventListener('keydown',e=>{
      if(e.key!=='ArrowLeft' && e.key!=='ArrowRight')return
      e.preventDefault()
      start(el)(e.key==='ArrowLeft'?-16:16)
    })
  }
  window.addEventListener('resize',()=>Object.keys(panes).forEach(reset))
  desktop.addEventListener('change',()=>document.body.classList.remove('refs-open','refs-hidden'))
}
