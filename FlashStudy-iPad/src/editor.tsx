import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type PointerEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bold, Crop, Highlighter, ImagePlus, Italic, List, ListOrdered, Maximize, Minus, Plus, Replace, RotateCcw, RotateCw, Subscript, Superscript, Trash2, Underline, Undo2 } from 'lucide-react'
import { api, ButtonStar, imageUrl, message, Modal, PictureTile, type Card, type Img, type Notice, type Picture, type Side, type TextSide } from './lib'

type Draft = {front:TextSide;back:TextSide;starred:boolean}
const emptySide = ():TextSide=>({html:'',images:[]})
function fromCard(card?:Card):Draft {
  return card ? {front:{html:card.front,images:card.frontImages},back:{html:card.back,images:card.backImages},starred:!!card.starred}
    : {front:emptySide(),back:emptySide(),starred:false}
}
function valid(side:TextSide) {
  const box=document.createElement('div')
  box.innerHTML=side.html
  return !!side.images.length || !!box.textContent?.replace(/\u200b/g,'').trim()
}
async function upload(file:Blob) {
  const form=new FormData()
  form.append('file',file,file instanceof File?file.name:'image.png')
  return api<Img>('/image',form)
}

export function Editor({card,deck,onClose,onSaved,notice,view}:{card?:Card;deck:string;onClose:()=>void;onSaved:(card:Card)=>void; notice:Notice;view:Picture}) {
  const initial=useRef(fromCard(card))
  const [draft,setDraft]=useState(initial.current), [status,setStatus]=useState(''), [revision,setRevision]=useState(0)
  const [pending,setPending]=useState(0), [closing,setClosing]=useState(false)
  const latest=useRef(draft), id=useRef(card?.id), saved=useRef(initial.current)
  const inFlight=useRef<Promise<boolean>|null>(null)
  const savedCallback=useRef(onSaved)
  savedCallback.current=onSaved

  function update(next:Draft) {
    latest.current=next
    setDraft(next)
    setStatus('')
  }
  function change(side:Side,data:TextSide) {update({...latest.current,[side]:data})}

  async function commit():Promise<boolean> {
    if(inFlight.current) await inFlight.current
    const next=latest.current
    if(next===saved.current) return true
    if(!valid(next.front)||!valid(next.back)) {setStatus('Нужны текст или изображение на обеих сторонах.');return false}
    const run=async()=>{
      try {
        setStatus('Сохранение…')
        const result=await api<Card>('/card',{id:id.current,deck,front:next.front.html,back:next.back.html,
          frontImages:next.front.images.map(x=>x.id),backImages:next.back.images.map(x=>x.id),starred:next.starred})
        id.current=result.id
        if(!!result.starred!==next.starred) {
          await api('/bulk',{action:next.starred?'star':'unstar',ids:[result.id]})
          result.starred=Number(next.starred)
        }
        saved.current=next
        savedCallback.current(result)
        setStatus('Сохранено')
        return true
      } catch(error) {setStatus(message(error));return false}
    }
    const task=run()
    inFlight.current=task
    try {return await task} finally {if(inFlight.current===task)inFlight.current=null}
  }

  useEffect(()=>{
    if(draft===saved.current || pending || closing) return
    const timer=setTimeout(()=>{void commit()},650)
    return ()=>clearTimeout(timer)
  },[draft,pending,closing])

  useEffect(()=>{
    const warn=(e:BeforeUnloadEvent)=>{if(latest.current!==saved.current){e.preventDefault();e.returnValue=''}}
    window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[])

  async function close() {
    if (pending || closing) return
    setClosing(true)
    if(await commit() || window.confirm('Изменения не сохранены. Закрыть редактор?')) onClose()
    else setClosing(false)
  }

  function reset() {
    if(window.confirm('Вернуть карточку к состоянию на момент открытия редактора?')) {
      update({...initial.current})
      setRevision(n=>n+1)
    }
  }

  return <Modal title={card?'Редактирование карточки':'Новая карточка'} onClose={()=>void close()} wide>
    <div className="dialog-content editor-content">
      <div className="editor-grid" key={revision}>
        {(['front','back'] as const).map(side=><SideEditor key={side} title={side==='front'?'Термин или вопрос':'Определение или ответ'} value={draft[side]}
          change={data=>change(side,data)} notice={notice} view={view} pending={delta=>setPending(n=>n+delta)}/>)}
      </div>
      <div className="editor-tip">Снимок можно вставить из меню «Вставить» или выбрать в «Фото» и «Файлах».</div>
    </div>
    <footer className="dialog-foot">
      <ButtonStar active={draft.starred} onClick={()=>update({...latest.current,starred:!latest.current.starred})}/>
      {card && <button className="button ghost icon-label" onClick={reset}><Undo2 size={17}/> Вернуть исходное</button>}
      <span className="save-status" role="status">{pending?'Загрузка изображения…':status}</span>
      <button className="button primary" disabled={!!pending||closing} onClick={()=>void close()}>Готово</button>
    </footer>
  </Modal>
}

function SideEditor({title,value,change,notice,view,pending}:{title:string;value:TextSide;change:(side:TextSide)=>void;notice:Notice;view:Picture;pending:(delta:number)=>void}) {
  const node=useRef<HTMLDivElement>(null), input=useRef<HTMLInputElement>(null), range=useRef<Range|null>(null)
  const valueRef=useRef(value), dragIndex=useRef<number|null>(null)
  valueRef.current=value
  const [replace,setReplace]=useState<number|null>(null), [crop,setCrop]=useState<number|null>(null), [drag,setDrag]=useState(false)
  const [busy,setBusy]=useState(false),[uploadError,setUploadError]=useState('')
  useEffect(()=>{if(node.current)node.current.innerHTML=valueRef.current.html},[])
  function remember() {
    const selection=window.getSelection()
    if(selection?.rangeCount && node.current?.contains(selection.anchorNode))range.current=selection.getRangeAt(0).cloneRange()
  }
  function sync() {change({...valueRef.current,html:node.current?.innerHTML ?? ''})}
  function command(name:string,val?:string) {
    node.current?.focus()
    if(range.current && node.current?.contains(range.current.commonAncestorContainer)) {
      const selection=window.getSelection()
      selection?.removeAllRanges();selection?.addRange(range.current)
    }
    document.execCommand(name,false,val)
    remember();sync()
  }
  async function add(files:File[], target:number|null=null) {
    if(!files.length || busy) return
    pending(1); setBusy(true);setUploadError('')
    try {
      const images=[...valueRef.current.images]
      for(const file of files.slice(0,target===null ? 100-images.length : 1)) {
        try {
          const image=await upload(file)
          if(target===null) images.push(image)
          else images[target]=image
        } catch(e) {setUploadError(message(e))}
      }
      change({...valueRef.current,images})
    } finally {pending(-1);setBusy(false)}
  }
  function paste(e:ClipboardEvent) {
    const files=Array.from(e.clipboardData.files)
    if(!files.length)for(const item of Array.from(e.clipboardData.items??[])){
      const file=item.kind==='file'?item.getAsFile():null
      if(file)files.push(file)
    }
    if(files.length) {e.preventDefault();void add(files);return}
    if(e.currentTarget===node.current) {
      e.preventDefault()
      document.execCommand('insertText',false,e.clipboardData.getData('text/plain'))
      sync()
    }
  }
  function reorder(from:number,to:number) {
    const images=[...valueRef.current.images]
    if(to<0 || to>=images.length || from===to)return
    images.splice(to,0,images.splice(from,1)[0])
    change({...valueRef.current,images})
  }
  function drop(e:DragEvent) {
    e.preventDefault(); setDrag(false)
    if(e.dataTransfer.files.length)void add(Array.from(e.dataTransfer.files))
  }
  const commands=[
    ['Жирный','bold',Bold],['Курсив','italic',Italic],['Подчёркнутый','underline',Underline],
    ['Маркированный список','insertUnorderedList',List],['Нумерованный список','insertOrderedList',ListOrdered],
    ['Надстрочный','superscript',Superscript],['Подстрочный','subscript',Subscript],
  ] as const
  return <section className={'side-editor '+(drag?'drop-target':'')} aria-label={title} tabIndex={0} onPaste={paste}
    onDragOver={e=>{e.preventDefault();if(e.dataTransfer.types.includes('Files'))setDrag(true)}} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDrag(false)}} onDrop={drop}>
    <h3>{title}</h3>
    <div className="format-toolbar" aria-label="Форматирование">
      {commands.map(([label,action,Icon])=><button type="button" className="icon compact" key={action} aria-label={label} title={label}
        onMouseDown={e=>e.preventDefault()} onClick={()=>command(action)}><Icon size={16}/></button>)}
      <label className="color-control" title="Цвет текста">А<input type="color" aria-label="Цвет текста" defaultValue="#4841d8" onPointerDown={remember} onChange={e=>{document.execCommand('styleWithCSS',false,'true');command('foreColor',e.target.value)}}/></label>
      <label className="color-control" title="Выделение цветом"><Highlighter size={16}/><input type="color" aria-label="Выделение цветом" defaultValue="#fff3a1" onPointerDown={remember} onChange={e=>{document.execCommand('styleWithCSS',false,'true');command('hiliteColor',e.target.value)}}/></label>
    </div>
    <div className="editable rich" ref={node} contentEditable suppressContentEditableWarning role="textbox"
      aria-label={title} aria-multiline data-placeholder={title} onInput={sync} onKeyUp={remember} onMouseUp={remember} onBlur={remember}/>
    <div className="editor-images">
      {value.images.map((image,index)=><div className="editor-image" key={image.id+index} draggable={!busy}
        onDragStart={e=>{dragIndex.current=index;e.dataTransfer.setData('text/x-image-order',String(index))}} onDragEnd={()=>{dragIndex.current=null}}
        onDragOver={e=>e.preventDefault()} onDrop={e=>{if(dragIndex.current!==null){e.preventDefault();e.stopPropagation();reorder(dragIndex.current,index);dragIndex.current=null}}}>
        <PictureTile image={image} open={()=>view(value.images,index)}/>
        <div className="image-actions">
          <button type="button" className="icon compact" title="Раньше" aria-label="Переместить изображение выше" disabled={busy||!index} onClick={()=>reorder(index,index-1)}><ArrowUp size={14}/></button>
          <button type="button" className="icon compact" title="Позже" aria-label="Переместить изображение ниже" disabled={busy||index===value.images.length-1} onClick={()=>reorder(index,index+1)}><ArrowDown size={14}/></button>
          <button type="button" className="icon compact" title="Обрезать или повернуть" aria-label="Обрезать или повернуть" disabled={busy} onClick={()=>setCrop(index)}><Crop size={15}/></button>
          <button type="button" className="icon compact" title="Заменить" aria-label="Заменить изображение" disabled={busy} onClick={()=>{setReplace(index);input.current?.click()}}><Replace size={15}/></button>
          <button type="button" className="icon compact danger-text" title="Удалить" aria-label="Удалить изображение" disabled={busy} onClick={()=>change({...valueRef.current,images:valueRef.current.images.filter((_,i)=>i!==index)})}><Trash2 size={15}/></button>
        </div>
      </div>)}
    </div>
    <input hidden ref={input} type="file" multiple={replace===null} accept=".png,.jpeg,.jpg,.webp" onChange={e=>{void add(Array.from(e.currentTarget.files??[]),replace);e.currentTarget.value=''}}/>
    <button className="button ghost icon-label" type="button" disabled={busy} onClick={()=>{setReplace(null);input.current?.click()}}><ImagePlus size={19}/> Добавить изображение</button>
    {uploadError&&<p className="image-error danger-text" role="alert">{uploadError}</p>}
    {crop!==null && <Cropper image={value.images[crop]} onClose={()=>setCrop(null)} onSave={async blob=>{
      pending(1)
      try {
        const image=await upload(blob)
        change({...valueRef.current,images:valueRef.current.images.map((item,index)=>index===crop?image:item)})
        setCrop(null)
      } finally {pending(-1)}
    }}/>}
  </section>
}

function Cropper({image,onClose,onSave}:{image:Img;onClose:()=>void;onSave:(blob:Blob)=>Promise<void>}) {
  const canvas=useRef<HTMLCanvasElement>(null), original=useRef<HTMLImageElement|null>(null)
  const [rotation,setRotation]=useState(0), [ready,setReady]=useState(false), [error,setError]=useState('')
  const [box,setBox]=useState([0,0,100,100]), [busy,setBusy]=useState(false)
  const start=useRef<[number,number]|null>(null)
  useEffect(()=>{
    const img=new Image()
    img.onload=()=>{original.current=img;setReady(true)}
    img.onerror=()=>setError('Файл изображения недоступен.')
    img.src=imageUrl(image,true)
  },[image])
  function draw(target:HTMLCanvasElement, img:HTMLImageElement, scale:number, crop:number[]) {
    const w=img.naturalWidth*scale, h=img.naturalHeight*scale
    const [fullW,fullH]=rotation%2===0?[w,h]:[h,w]
    target.width=Math.max(1,Math.round((crop[2]-crop[0])*fullW/100))
    target.height=Math.max(1,Math.round((crop[3]-crop[1])*fullH/100))
    const ctx=target.getContext('2d')
    if(!ctx)throw new Error('Не удалось обработать изображение.')
    ctx.translate(fullW*(0.5-crop[0]/100),fullH*(0.5-crop[1]/100))
    ctx.rotate(rotation*Math.PI/2)
    ctx.drawImage(img,-w/2,-h/2,w,h)
  }
  useEffect(()=>{
    if(canvas.current && original.current)draw(canvas.current,original.current,Math.min(1,650/Math.max(original.current.naturalWidth,original.current.naturalHeight)),[0,0,100,100])
  },[ready,rotation])
  function point(e:PointerEvent<HTMLDivElement>):[number,number] {
    const bounds=e.currentTarget.getBoundingClientRect()
    const clamp=(n:number)=>Math.max(0,Math.min(n,100))
    return [clamp((e.clientX-bounds.left)/bounds.width*100),clamp((e.clientY-bounds.top)/bounds.height*100)]
  }
  async function submit() {
    if(!original.current || box[2]-box[0]<0.5 || box[3]-box[1]<0.5)return
    setBusy(true);setError('')
    try {
      const output=document.createElement('canvas')
      draw(output,original.current,1,box)
      const blob=await new Promise<Blob|null>(resolve=>output.toBlob(resolve,'image/png'))
      if(!blob)throw new Error('Не удалось закодировать изображение.')
      await onSave(blob)
    } catch(e){setError(message(e));setBusy(false)}
  }
  return <Modal title="Обрезка и поворот" onClose={()=>{if(!busy)onClose()}}>
    <div className="dialog-content crop-content">
      <p className="muted">Выделите нужную область мышью или задайте границы в процентах.</p>
      <div className="crop-wrap" onPointerDown={e=>{if(ready){start.current=point(e);e.currentTarget.setPointerCapture(e.pointerId)}}}
        onPointerMove={e=>{if(start.current){const [x,y]=point(e),[a,b]=start.current;setBox([Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)])}}}
        onPointerUp={()=>{start.current=null}} onPointerCancel={()=>{start.current=null}}>
        <canvas ref={canvas}/>
        {ready && <div className="crop-box" style={{left:box[0]+'%',top:box[1]+'%',width:(box[2]-box[0])+'%',height:(box[3]-box[1])+'%'}}/>}
      </div>
      <div className="crop-fields">{['Слева','Сверху','Справа','Снизу'].map((label,i)=><label key={label}>{label}<input type="number" min="0" max="100" value={Math.round(box[i])} onChange={e=>setBox(box.map((v,j)=>i===j?Math.max(0,Math.min(100,+e.target.value)):v))}/></label>)}</div>
      {error && <p className="danger-text" role="alert">{error}</p>}
    </div>
    <footer className="dialog-foot">
      <button className="icon" aria-label="Повернуть влево" onClick={()=>{setRotation(n=>n-1);setBox([0,0,100,100])}}><RotateCcw size={19}/></button>
      <button className="icon" aria-label="Повернуть вправо" onClick={()=>{setRotation(n=>n+1);setBox([0,0,100,100])}}><RotateCw size={19}/></button>
      <button className="button ghost" onClick={()=>setBox([0,0,100,100])}>Весь кадр</button>
      <button className="button primary push" disabled={busy||!ready||box[2]-box[0]<0.5||box[3]-box[1]<0.5} onClick={()=>void submit()}>Применить</button>
    </footer>
  </Modal>
}

export function Viewer({images,index,onClose}:{images:Img[];index:number;onClose:()=>void}) {
  const [selected,setSelected]=useState(index), [zoom,setZoom]=useState(1), [pos,setPos]=useState([0,0]), [error,setError]=useState(false)
  const [expanded,setExpanded]=useState(false)
  const stage=useRef<HTMLDivElement>(null)
  type Point={x:number;y:number}
  const pointers=useRef(new Map<number,Point>())
  const transform=useRef({zoom:1,x:0,y:0})
  const pinching=useRef<{distance:number;mid:Point;zoom:number;x:number;y:number}|null>(null)
  const clamp=(n:number)=>Math.max(0.5,Math.min(12,n))
  function apply(next:{zoom:number;x:number;y:number}){
    transform.current=next;setZoom(next.zoom);setPos([next.x,next.y])
  }
  function scale(change:number){apply({...transform.current,zoom:clamp(transform.current.zoom*change)})}
  useEffect(()=>{
    const area=stage.current
    const wheel=(e:WheelEvent)=>{e.preventDefault();scale(e.deltaY<0?1.18:1/1.18)}
    area?.addEventListener('wheel',wheel,{passive:false})
    return ()=>area?.removeEventListener('wheel',wheel)
  },[])
  function reset(){apply({zoom:1,x:0,y:0})}
  function next(step:number){setSelected(i=>(i+step+images.length)%images.length);setError(false);reset()}
  function pair(){
    const [a,b]=[...pointers.current.values()]
    if(!a||!b)return null
    return {distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),mid:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}}
  }
  function down(e:PointerEvent<HTMLDivElement>){
    if(e.button!==0||pointers.current.size>=2)return
    pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY})
    e.currentTarget.setPointerCapture(e.pointerId)
    const start=pair()
    if(start)pinching.current={...start,...transform.current}
  }
  function move(e:PointerEvent<HTMLDivElement>){
    const old=pointers.current.get(e.pointerId)
    if(!old)return
    const point={x:e.clientX,y:e.clientY}
    pointers.current.set(e.pointerId,point)
    const start=pinching.current, current=pair()
    if(start&&current){
      const stage=e.currentTarget.getBoundingClientRect()
      const cx=stage.left+stage.width/2,cy=stage.top+stage.height/2
      const zoom=clamp(start.zoom*current.distance/start.distance),ratio=zoom/start.zoom
      apply({zoom,x:current.mid.x-cx-(start.mid.x-cx-start.x)*ratio,y:current.mid.y-cy-(start.mid.y-cy-start.y)*ratio})
    }else apply({...transform.current,x:transform.current.x+point.x-old.x,y:transform.current.y+point.y-old.y})
  }
  function up(e:PointerEvent<HTMLDivElement>){pointers.current.delete(e.pointerId);pinching.current=null}
  return <Modal title={'Изображение '+(selected+1)+' из '+images.length} onClose={onClose} wide variant={'viewer'+(expanded?' viewer-expanded':'')}>
    <div className="viewer-stage" ref={stage} onPointerDown={down} onPointerMove={move}
      onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
      {error ? 'Файл изображения недоступен.' : <img alt="Оригинал изображения карточки" draggable={false} src={imageUrl(images[selected],true)}
        style={{transform:'translate('+pos[0]+'px,'+pos[1]+'px) scale('+zoom+')'}} onError={()=>setError(true)}/>}
    </div>
    <footer className="dialog-foot viewer-controls">
      {images.length>1&&<><button className="icon" aria-label="Предыдущее изображение" onClick={()=>next(-1)}><ArrowLeft size={19}/></button>
        <button className="icon" aria-label="Следующее изображение" onClick={()=>next(1)}><ArrowRight size={19}/></button></>}
      <button className="icon" aria-label="Уменьшить изображение" onClick={()=>scale(1/1.25)}><Minus size={19}/></button>
      <button className="button ghost scale-label" onClick={reset} title="Сбросить масштаб и положение">{Math.round(zoom*100)}%</button>
      <button className="icon" aria-label="Увеличить масштаб изображения" onClick={()=>scale(1.25)}><Plus size={19}/></button>
      <button className="icon push" aria-label={expanded?'Свернуть изображение':'На весь экран'} onClick={()=>setExpanded(value=>!value)}><Maximize size={19}/></button>
    </footer>
  </Modal>
}

