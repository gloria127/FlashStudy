import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Star, X, ImageOff, LoaderCircle } from 'lucide-react'

export type Folder = {id:string; parent:string|null; name:string}
export type Deck = {id:string; folder:string|null; name:string; description:string; favorite:number; created:number; updated:number; opened:number; last:number; total:number; stars:number; studied:number}
export type Img = {id:string; width:number; height:number}
export type Side = 'front'|'back'
export type TextSide = {html:string; images:Img[]}
export type Card = {id:string; deck:string; front:string; back:string; frontImages:Img[]; backImages:Img[]; front_text:string; back_text:string; starred:number; seen:number; wrong:number; correct:number}
export type Prefs = {theme:string; font:number; animation:number; cardSize:string; direction:string; shuffle:boolean; intervals:number[]; keys:Record<string,string>; backupEvery:number; backupKeep:number; backupFolder:string}
export type Library = {folders:Folder[]; decks:Deck[]; settings:Prefs; path:string; version:string}
export type Scope = {decks?:string[]; folder?:string; query?:string; filter?:string}
export type Source = {scope:Scope; label:string}
export type Notice = (text:string)=>void
export type Picture = (images:Img[], index:number)=>void

export const filters = [
  ['', 'Все карточки'], ['star','Избранные'], ['plain','Неизбранные'], ['seen','Изученные'], ['unseen','Неизученные'],
  ['hard','Сложные'], ['new','Новые'], ['images','С изображениями'], ['noimages','Без изображений'],
]

export async function api<T = unknown>(path:string, body?:object, method?:string):Promise<T> {
  const form = body instanceof FormData
  const headers:Record<string,string> = {'X-FlashStudy':'1'}
  if (body && !form) headers['Content-Type'] = 'application/json'
  const response = await fetch('/api' + path, { method:method || (body ? 'POST' : 'GET'), headers,
    body:body ? (form ? body : JSON.stringify(body)) : undefined })
  if (!response.ok) {
    const error = await response.json().catch(()=>({}))
    throw new Error(typeof error.detail === 'string' ? error.detail : 'Не удалось выполнить операцию.')
  }
  return response.json()
}
export function message(error:unknown) {
  return error instanceof TypeError ? 'Связь с FlashStudy прервана. Проверьте, запущено ли приложение.' : error instanceof Error ? error.message : String(error)
}
export function titleFor(lib:Library, id:string) {return lib.decks.find(d=>d.id===id)?.name ?? 'Набор'}
export function formatDate(ts:number) {
  return ts ? new Date(ts*1000).toLocaleDateString('ru-RU',{day:'numeric',month:'short',year:'numeric'}) : 'Ещё не изучали'
}
export function scopeFilter(scope:Scope, filter:string) {
  return {...scope, filter:[scope.filter,filter].filter(Boolean).join(',')}
}
export function folderLabels(folders:Folder[]) {
  const names = new Map(folders.map(f=>[f.id,f]))
  return folders.map(f=>{
    const route = [f.name]
    let parent = f.parent
    while(parent && route.length <= folders.length) {
      const match = names.get(parent)
      if(!match) break
      route.unshift(match.name); parent=match.parent
    }
    return {id:f.id, label:route.join(' / ')}
  }).sort((a,b)=>a.label.localeCompare(b.label,'ru'))
}

export function ButtonStar({active,onClick}:{active:boolean; onClick:()=>void}) {
  return <button type="button" className={'icon star '+(active?'active':'')} aria-pressed={active}
    aria-label={active?'Убрать звёздочку':'Поставить звёздочку'} title={active?'Убрать звёздочку':'Поставить звёздочку'}
    onClick={e=>{e.stopPropagation();onClick()}}><Star size={20} fill={active?'currentColor':'none'}/></button>
}

export function Modal({title,children,onClose,wide=false,variant=''}:{title:string;children:ReactNode;onClose:()=>void;wide?:boolean;variant?:string}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=ref.current
    dialog?.showModal()
    return ()=>{dialog?.close()}
  },[])
  return <dialog ref={ref} className={'modal '+(wide?'wide ':'')+variant} aria-label={title} onCancel={e=>{e.preventDefault();onClose()}}>
    <header className="dialog-head"><h2>{title}</h2><button className="icon" aria-label="Закрыть" onClick={onClose}><X size={21}/></button></header>
    {children}
  </dialog>
}

export function Empty({icon, title, children}:{icon:ReactNode;title:string;children?:ReactNode}) {
  return <div className="empty"><div className="empty-icon">{icon}</div><h3>{title}</h3>{children}</div>
}
export function Loading(){return <div className="loading" role="status"><LoaderCircle size={23}/> Загрузка…</div>}
export function Html({html}:{html:string}) {return <div className="rich" dangerouslySetInnerHTML={{__html:html}}/>}
export function imageUrl(image:Img, original=false){return '/api/image/'+image.id+(original?'?original=true':'')}
export function PictureTile({image, open, original=false}:{image:Img;open:()=>void;original?:boolean}) {
  const [failed,setFailed]=useState(false)
  useEffect(()=>{setFailed(false)},[image.id, original])
  return <button type="button" className="picture" onClick={open} aria-label="Увеличить изображение">
    {failed ? <span className="image-missing"><ImageOff size={20}/> Файл недоступен</span> :
      <img src={imageUrl(image, original)} alt="Изображение карточки" loading="lazy" decoding="async" onError={()=>setFailed(true)}/>}
  </button>
}
export function SideView({html,images,view}:{html:string;images:Img[];view:Picture}) {
  return <div className="side-view">{html && <Html html={html}/>}
    {images.length>0 && <div className="picture-grid">{images.map((image,index)=><PictureTile key={image.id+index} image={image} open={()=>view(images,index)}/>)}</div>}
  </div>
}

