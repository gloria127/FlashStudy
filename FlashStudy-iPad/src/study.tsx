import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronLeft, Edit3, Maximize, Minus, Plus, RotateCcw, RotateCw, Shuffle, X } from 'lucide-react'
import { api, ButtonStar, Empty, Loading, message, Modal, SideView, type Card, type Notice, type Picture, type Prefs, type Source } from './lib'

type Mode = 'flip'|'know'|'review'
type StarFilter = ''|'star'|'plain'
type StudyRow = {id:string;starred:number}
type Progress = {order:string[];current:string;visited:string[];index:number;flipped:boolean;direction:string;results:Record<string,boolean>;done:boolean;shuffled:boolean;random:Record<string,boolean>;retry?:string[]}
const modeNames:Record<Mode,string>={flip:'Карточки',know:'Знаю / Не знаю',review:'Интервальное повторение'}
const shuffledOrder=(ids:string[])=>{
  const result=[...ids]
  for(let i=result.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[result[i],result[j]]=[result[j],result[i]]}
  return result
}
async function sessionKey(value:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('')
}

export function StudySetup({source,prefs,onClose,onStart,notice}:{source:Source;prefs:Prefs;onClose:()=>void;onStart:(mode:Mode,filter:StarFilter,direction:string,shuffle:boolean)=>void;notice:Notice}){
  const [mode,setMode]=useState<Mode>('flip'),[filter,setFilter]=useState<StarFilter>(''),[direction,setDirection]=useState(prefs.direction)
  const [shuffle,setShuffle]=useState(prefs.shuffle),[rows,setRows]=useState<StudyRow[]|null>(null)
  useEffect(()=>{
    let active=true;setRows(null)
    api<StudyRow[]>('/study',{...source.scope,mode}).then(r=>{if(active)setRows(r)}).catch(e=>{if(active)notice(message(e))})
    return ()=>{active=false}
  },[mode,source])
  const counts=[rows?.length??0,rows?.filter(r=>r.starred).length??0]
  return <Modal title="Начать обучение" onClose={onClose}>
    <div className="dialog-content form-stack">
      <p className="muted">{source.label}</p>
      <label>Режим<select value={mode} onChange={e=>setMode(e.target.value as Mode)}>{Object.entries(modeNames).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      <fieldset><legend>Карточки</legend><div className="choice-stack">
        {([['','Все карточки',counts[0]],['star','Избранные',counts[1]],['plain','Неизбранные',counts[0]-counts[1]]] as const).map(([v,n,count])=>
          <label className="choice" key={v}><input type="radio" name="star-filter" checked={filter===v} onChange={()=>setFilter(v)}/>{n}<span>{rows===null?'…':count}</span></label>)}
      </div></fieldset>
      <label>Какая сторона показывается первой<select value={direction} onChange={e=>setDirection(e.target.value)}>
        <option value="front">Термин</option><option value="back">Определение</option><option value="random">Случайная сторона</option>
      </select></label>
      <label className="check"><input type="checkbox" checked={shuffle} onChange={e=>setShuffle(e.target.checked)}/> Перемешать карточки</label>
    </div>
    <footer className="dialog-foot"><button className="button ghost push" onClick={onClose}>Отмена</button><button className="button primary"
      disabled={!rows||!(filter==='star'?counts[1]:filter==='plain'?counts[0]-counts[1]:counts[0])}
      onClick={()=>onStart(mode,filter,direction,shuffle)}>Начать <ArrowRight size={17}/></button></footer>
  </Modal>
}

export type StudyConfig = {source:Source;mode:Mode;filter:StarFilter;direction:string;shuffle:boolean}
export function Study({config,prefs,onClose,view,notice,onEdit,edited}:{config:StudyConfig;prefs:Prefs;onClose:()=>void;view:Picture;notice:Notice;onEdit:(c:Card)=>void;edited?:Card}){
  const {source,mode,filter}=config
  const identity=JSON.stringify([mode,filter,source.scope.folder??'',source.scope.decks?.slice().sort()??null,source.scope.query??'',source.scope.filter??''])
  const [rows,setRows]=useState<StudyRow[]|null>(null),[progress,setProgress]=useState<Progress|null>(null),[resume,setResume]=useState<Progress|null>(null)
  const [card,setCard]=useState<Card|null>(null),[font,setFont]=useState(1),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [flipAnim,setFlipAnim]=useState(0),[expanded,setExpanded]=useState(false)
  const rowsRef=useRef<StudyRow[]>([]), markTime=useRef(Date.now()), writing=useRef(false), lastActive=useRef(Date.now())
  const saveQueue=useRef(Promise.resolve<unknown>(undefined))
  const swipe=useRef<{id:number;x:number;y:number}|null>(null)
  const ignoreClickUntil=useRef(0)
  function matching(row:StudyRow){return !filter || (filter==='star' ? !!row.starred : !row.starred)}
  const eligible=(all:StudyRow[])=>all.filter(matching).map(row=>row.id)
  function start(all:StudyRow[],shuffle=config.shuffle,direction=config.direction,subset?:string[]):Progress{
    const subsetIds=subset?new Set(subset):null
    const original=all.map(row=>row.id).filter(id=>!subsetIds || subsetIds.has(id))
    const order=shuffle?shuffledOrder(original):original
    const included=new Set(eligible(all))
    const current=order.find(id=>included.has(id))??''
    return {order,current,visited:current?[current]:[],index:0,flipped:false,direction,results:{},done:!current,shuffled:shuffle,random:{[current]:Math.random()<0.5},retry:subset}
  }

  useEffect(()=>{
    let active=true
    Promise.all([api<StudyRow[]>('/study',{...source.scope,mode}),sessionKey(identity).then(key=>api<Progress|null>('/session/'+key))])
      .then(([all,saved])=>{
        if(!active)return
        rowsRef.current=all;setRows(all)
        const valid=new Set(all.map(r=>r.id))
        if(saved?.current&&!saved.done&&valid.has(saved.current)){
          const previous=new Set(saved.order)
          setResume({...saved,order:[...saved.order.filter(id=>valid.has(id)),...all.filter(r=>!previous.has(r.id)&&!saved.retry).map(r=>r.id)],
            visited:saved.visited.filter(id=>valid.has(id)), index:saved.visited.slice(0,saved.index).filter(id=>valid.has(id)).length})
        } else setProgress(start(all))
      }).catch(e=>{if(active)setError(message(e))})
    return ()=>{active=false}
  },[identity])

  useEffect(()=>{
    const id=progress?.current
    let active=true
    setCard(null)
    if(id)api<Card>('/card/'+id).then(c=>{if(active){setCard(c);markTime.current=Date.now();lastActive.current=Date.now()}})
      .catch(e=>{if(active)notice(message(e))})
    return ()=>{active=false}
  },[progress?.current])

  useEffect(()=>{
    if(edited?.id===progress?.current && edited) {
      rowsRef.current=rowsRef.current.map(r=>r.id===edited.id?{...r,starred:edited.starred}:r)
      setRows(rowsRef.current)
      setCard(edited)
    }
  },[edited])

  useEffect(()=>{
    function touch(){lastActive.current=Date.now()}
    function visibility(){if(!document.hidden){touch();markTime.current=Date.now()}}
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pointermove',touch)
    window.addEventListener('keydown',touch)
    return ()=>{document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pointermove',touch);window.removeEventListener('keydown',touch)}
  },[])

  function persist(next:Progress,mark?:{id:string;result:boolean|null;seconds:number}){
    const task=saveQueue.current.catch(()=>{}).then(sessionKey.bind(null,identity))
      .then(key=>api('/session/'+key,{progress:next,mark,scope:source.scope},'PUT'))
    saveQueue.current=task
    return task
  }
  function change(next:Progress) {setProgress(next);void persist(next).catch(e=>notice(message(e)))}
  function flip(){if(progress && card && !busy){setFlipAnim(n=>n+1);change({...progress,flipped:!progress.flipped})}}
  function back(){
    if(!progress || (!progress.done&&progress.index===0) || busy)return
    const index=progress.done?progress.index:progress.index-1
    change({...progress,index,current:progress.visited[index],flipped:false,done:false})
  }
  function nextCard(p:Progress) {
    const allowed=new Set(eligible(rowsRef.current))
    const visited=[...p.visited]
    for(let i=p.index+1;i<visited.length;i++){
      if(allowed.has(visited[i]))return {id:visited[i],visited,index:i}
    }
    const seen=new Set(visited)
    const current=p.order.indexOf(p.current)
    const id=[...p.order.slice(current+1),...p.order.slice(0,current)].find(v=>allowed.has(v)&&!seen.has(v))
    if(!id)return null
    visited.push(id)
    return {id,visited,index:visited.length-1}
  }
  async function advance(rating?:boolean,skip=false){
    if(!progress || !card || card.id!==progress.current || writing.current || progress.done)return
    if(mode!=='flip' && !skip && (rating===undefined || !progress.flipped))return
    const move=nextCard(progress)
    const results=rating===undefined?progress.results:{...progress.results,[card.id]:rating}
    const next=move ? {...progress, ...{current:move.id,index:move.index,visited:move.visited},flipped:false,results,
      random:{...progress.random,[move.id]:progress.random[move.id]??Math.random()<0.5}} : {...progress,done:true,results}
    writing.current=true;setBusy(true)
    try{
      const seconds=Math.round(Math.max(0,Math.min(lastActive.current+45_000,Date.now())-markTime.current)/1000)
      await persist(next,skip&&mode!=='flip'?undefined:{id:card.id,result:rating??null,seconds})
      setProgress(next);markTime.current=Date.now()
    } catch(e){notice(message(e))} finally {writing.current=false;setBusy(false)}
  }
  async function star(){
    if(!card||writing.current)return
    const target=card.id, value=card.starred ? 0 : 1
    writing.current=true;setBusy(true)
    try{
      await api('/bulk',{ids:[target],action:value?'star':'unstar'})
      rowsRef.current=rowsRef.current.map(row=>row.id===target?{...row,starred:value}:row)
      setRows(rowsRef.current);setCard(c=>c?.id===target?{...c,starred:value}:c)
    } catch(e){notice(message(e))}finally{writing.current=false;setBusy(false)}
  }
  async function full(){
    if(expanded){setExpanded(false);return}
    try {
      if(document.fullscreenElement)await document.exitFullscreen()
      else if(document.fullscreenEnabled&&document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen()
      else setExpanded(true)
    }catch{setExpanded(true)}
  }
  function exit(){if(document.fullscreenElement)void document.exitFullscreen().catch(()=>{});onClose()}

  function swipeStart(e:PointerEvent<HTMLElement>){
    if(e.pointerType!=='touch'||!e.isPrimary||(e.target as Element).closest('button'))return
    swipe.current={id:e.pointerId,x:e.clientX,y:e.clientY}
  }
  function swipeEnd(e:PointerEvent<HTMLElement>){
    const start=swipe.current
    if(start?.id!==e.pointerId)return
    swipe.current=null
    const dx=e.clientX-start.x,dy=e.clientY-start.y
    if(Math.abs(dx)<64||Math.abs(dx)<1.5*Math.abs(dy))return
    ignoreClickUntil.current=performance.now()+350
    if(mode==='flip'){if(dx<0)void advance();else back()}
    else void advance(dx>0)
  }

  useEffect(()=>{
    function keydown(e:KeyboardEvent){
      if(e.defaultPrevented||e.repeat||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]'))return
      if((e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable], button, a')) {
        if(e.code==='Space'||(e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]'))return
      }
      const code=e.code
      if(code===prefs.keys.flip){e.preventDefault();flip()}
      else if(mode!=='flip'&&code==='ArrowLeft'&&
        (prefs.keys.prev===code||prefs.keys.wrong===code||!Object.values(prefs.keys).includes(code))){
        e.preventDefault();if(e.shiftKey)back();else void advance(false)
      }
      else if(code===prefs.keys.prev){e.preventDefault();back()}
      else if(code===prefs.keys.next){e.preventDefault();void advance(undefined,true)}
      else if(code===prefs.keys.star){e.preventDefault();void star()}
      else if(mode!=='flip'&&code===prefs.keys.wrong){e.preventDefault();void advance(false)}
      else if(mode!=='flip'&&code===prefs.keys.right){e.preventDefault();void advance(true)}
      else if(code===prefs.keys.full){e.preventDefault();void full()}
      else if(e.key==='Escape'&&expanded){e.preventDefault();setExpanded(false)}
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  })

  const flipBack=progress?.direction==='back'||(progress?.direction==='random'&&progress.random[progress.current])
  const side=(!!flipBack!==!!progress?.flipped)?'back':'front'
  const unknown=Object.entries(progress?.results??{}).filter(([,v])=>!v).map(([id])=>id)
  const correct=Object.values(progress?.results??{}).filter(Boolean).length
  const total=rows?eligible(rows).filter(id=>!progress?.retry||progress.retry.includes(id)).length:0
  const size=Math.max(total,progress?.visited.length??0)
  const at=(progress?.index??0)+1
  const percent=progress?.done?100:Math.round(Math.min(1,Math.max(0,(at-1)/Math.max(size,1)))*100)
  function reorder(shuffle:boolean) {
    if(!progress||!rows)return
    const original=rows.map(row=>row.id).filter(id=>!progress.retry||progress.retry.includes(id))
    const order=shuffle?shuffledOrder(original):original
    change({...progress,order,shuffled:shuffle})
  }

  return <div className={'study-screen study-'+prefs.cardSize+(expanded?' study-expanded':'')}>
    <header className="study-top"><button className="button ghost icon-label" onClick={exit}><ChevronLeft size={20}/> В библиотеку</button>
      <div className="study-title"><strong>{source.label}</strong><span>{modeNames[mode]}</span></div>
      <button className="icon" aria-label="Полноэкранный режим" title="Полноэкранный режим" onClick={()=>void full()}><Maximize size={21}/></button>
    </header>
    {error ? <Empty icon={<BookOpen/>} title="Не удалось начать обучение">{error}</Empty> : resume ?
      <Empty icon={<RotateCw/>} title="Продолжить обучение?"><p>Сохранена карточка № {resume.index+1}.</p>
        <div className="actions centered"><button className="button" onClick={()=>{setResume(null);change(start(rowsRef.current))}}>Начать заново</button>
          <button className="button primary" onClick={()=>{setProgress(resume);setResume(null)}}>Продолжить</button></div></Empty> :
      !progress ? <Loading/> : progress.done ?
      <Empty icon={<Check/>} title={progress.visited.length?'Обучение завершено':'Нет подходящих карточек'}>
        {mode==='flip'?<p>Просмотрено карточек: {progress.visited.length}</p>:<p>Знаю: {correct} · Не знаю: {unknown.length}</p>}
        <div className="actions centered">{unknown.length>0&&<button className="button primary" onClick={()=>change(start(rowsRef.current,progress.shuffled,progress.direction,unknown))}>Повторить сложные</button>}
          <button className="button" onClick={()=>change(start(rowsRef.current,progress.shuffled,progress.direction))}>Начать заново</button>
          {progress.visited.length>0&&<button className="button ghost" onClick={back}>Назад к карточке</button>}</div>
      </Empty> : <>
      <div className="study-meter"><progress value={percent} max="100" aria-label="Ход обучения"/><span>{at} / {size}</span></div>
      <div className="study-tools">
        <button className="icon" aria-label={progress.shuffled?'Восстановить порядок':'Перемешать карточки'} title={progress.shuffled?'Восстановить порядок':'Перемешать карточки'} onClick={()=>reorder(!progress.shuffled)} disabled={busy}>{progress.shuffled?<RotateCcw size={19}/>:<Shuffle size={19}/>}</button>
        <select aria-label="Направление изучения" value={progress.direction} disabled={busy} onChange={e=>change({...progress,direction:e.target.value,flipped:false})}><option value="front">Сначала термин</option><option value="back">Сначала определение</option><option value="random">Случайная сторона</option></select>
        <button className="icon" aria-label="Начать заново" title="Начать заново" disabled={busy} onClick={()=>change(start(rowsRef.current,progress.shuffled,progress.direction))}><RotateCw size={18}/></button>
        <span className="push"/>
        <button className="icon compact" aria-label="Уменьшить текст" onClick={()=>setFont(n=>Math.max(0.65,n-0.1))}><Minus size={17}/></button>
        <button className="icon compact" aria-label="Увеличить текст" onClick={()=>setFont(n=>Math.min(2.5,n+0.1))}><Plus size={17}/></button>
        {card&&<><button className="icon" aria-label="Редактировать текущую карточку" disabled={busy} onClick={()=>onEdit(card)}><Edit3 size={18}/></button><ButtonStar active={!!card.starred} onClick={()=>void star()}/></>}
      </div>
      <section className="study-card" onPointerDown={swipeStart} onPointerUp={swipeEnd} onPointerCancel={()=>{swipe.current=null}}
        onClick={e=>{if(performance.now()>=ignoreClickUntil.current&&!(e.target as HTMLElement).closest('button'))flip()}}>
        <div className="study-side-label">{side==='front'?'Термин':'Определение'}</div>
        {card ? <div key={flipAnim} className={'study-face '+(flipAnim?'flip-animate':'')} style={{fontSize:(font*1.6)+'rem'}}>
          <SideView html={card[side]} images={side==='front'?card.frontImages:card.backImages} view={view}/>
        </div>:<Loading/>}
        <button className="flip-hint button ghost" onClick={flip}><RotateCw size={16}/> Перевернуть</button>
      </section>
      <div className="study-navigation">
        <button className={mode==='flip'?'icon nav-circle':'button ghost'} aria-label="Предыдущая карточка" disabled={!progress.index||busy} onClick={back}>
          {mode==='flip'?<ArrowLeft size={22}/>:'Назад'}
        </button>
        {mode==='flip'?<button className="button primary" disabled={!card||busy} onClick={()=>void advance()}>Следующая <ArrowRight size={18}/></button>:
          <><button className="button negative" disabled={!card||!progress.flipped||busy} onClick={()=>void advance(false)}><X size={18}/> Не знаю</button>
            <button className="button positive" disabled={!card||!progress.flipped||busy} onClick={()=>void advance(true)}><Check size={18}/> Знаю</button>
            <button className="icon nav-circle" aria-label="Пропустить карточку" title="Пропустить карточку" disabled={!card||busy} onClick={()=>void advance(undefined,true)}><ArrowRight size={22}/></button></>}
      </div>
      <p className="study-key-hint muted">{mode==='flip'?'Коснитесь для переворота · Смахните для перехода':
        progress.flipped?'Смахните влево, если не знаете, или вправо, если знаете':'Откройте ответ, чтобы оценить себя'}</p>
    </>}
  </div>
}

