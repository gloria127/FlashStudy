import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, BarChart3, CheckCircle2, Clock3, FileUp, FolderPlus, Home, Layers3, Menu, Play, Plus, Search, Settings2, Star, X } from 'lucide-react'
import { api, Empty, folderLabels, Loading, message, Modal, type Card, type Deck, type Folder, type Img, type Library, type Scope, type Source } from './lib'
import { Editor, Viewer } from './editor'
import { Study, StudySetup, type StudyConfig } from './study'
import { ExportDialog, ImportDialog, Settings, Stats, type ExportConfig } from './tools'
import { CardList, LibraryView, FolderTree, Actions, type MenuEntry, type Shared, type Selection } from './library'
import { installed, prepareOffline, storageStatus } from './offline'
import './style.css'

type Route={kind:string;id?:string}
type Dialog={kind:'deck';item?:Deck}|{kind:'folder';item?:Folder}|{kind:'import'}|
  {kind:'export';config:ExportConfig}|{kind:'editor';deck:string;card?:Card}|{kind:'study';source:Source}|
  {kind:'transfer';action:'copy'|'move';selection:Selection;current?:string}

function App(){
  const [lib,setLib]=useState<Library|null>(null),[route,setRoute]=useState<Route>({kind:'home'}),[issue,setIssue]=useState('')
  const [dialog,setDialog]=useState<Dialog|null>(null),[image,setImage]=useState<{images:Img[];index:number}|null>(null)
  const [toast,setToast]=useState(''),[search,setSearch]=useState(''),[query,setQuery]=useState('')
  const [study,setStudy]=useState<StudyConfig|null>(null),[edited,setEdited]=useState<Card>(),[generation,setGeneration]=useState(0),[menu,setMenu]=useState(false)
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),request=useRef(0)
  function notice(text:string){clearTimeout(timer.current);setToast(text);timer.current=setTimeout(()=>setToast(''),6500)}
  async function refresh(cards=false){
    if(cards)setGeneration(n=>n+1)
    const token=++request.current
    try{const response=await api<Library>('/library');if(token===request.current){setIssue('');setLib(response)}}
    catch(e){if(token===request.current){if(lib)notice(message(e));else setIssue(message(e))}}
  }
  useEffect(()=>{
    void refresh()
    if(installed())void storageStatus(true).catch(()=>{})
  },[])
  useEffect(()=>{const t=setTimeout(()=>setQuery(search.trim()),220);return ()=>clearTimeout(t)},[search])
  useEffect(()=>{
    if(!lib)return
    document.documentElement.dataset.theme=lib.settings.theme
    document.documentElement.style.fontSize=lib.settings.font+'px'
    document.documentElement.style.setProperty('--anim',lib.settings.animation+'ms')
  },[lib])

  function navigate(kind:string,id?:string){
    setRoute({kind,id});setMenu(false);setSearch('');setQuery('');window.scrollTo(0,0)
    if(kind==='deck')void api('/open',{id}).then(()=>refresh()).catch(e=>notice(message(e)))
  }
  async function act(endpoint:string,body:object,success?:string){
    try{await api(endpoint,body);if(success)notice(success);void refresh(true);return true}
    catch(e){notice(message(e));return false}
  }
  function view(images:Img[],index:number){setImage({images,index})}
  function close(){setDialog(null)}
  const activeDeck=route.kind==='deck'?lib?.decks.find(d=>d.id===route.id):undefined
  const activeFolder=route.kind==='folder'?lib?.folders.find(f=>f.id===route.id):undefined
  const newDeck=()=>setDialog({kind:'deck'}),newFolder=()=>setDialog({kind:'folder'}),importing=()=>setDialog({kind:'import'})
  const start=(scope:Scope,label:string)=>setDialog({kind:'study',source:{scope,label}})
  const share=(config:ExportConfig)=>setDialog({kind:'export',config})
  const edit=(card:Card)=>setDialog({kind:'editor',card,deck:card.deck})
  const add=()=>{if(activeDeck)setDialog({kind:'editor',deck:activeDeck.id})}
  const openDeck=(id:string)=>navigate('deck',id)
  const openFolder=(id:string)=>navigate('folder',id)
  if(!lib)return issue?<div className="closed"><h1>FlashStudy</h1><p>{issue}</p><button className="button primary" onClick={()=>void refresh()}>Повторить</button></div>:<Loading/>
  const shared:Shared={lib,generation,notice,view,edit,share,start,openDeck,openFolder,
    bulk:body=>act('/bulk',body),order:(id,position)=>act('/order',typeof position==='number'?{id,position}:{id,before:position}),
    transfer:(action,selection,current)=>setDialog({kind:'transfer',action,selection,current})}
  const deckMenu=(d:Deck):MenuEntry[]=>[
    ['Редактировать и переместить набор',()=>setDialog({kind:'deck',item:d})],
    [d.favorite?'Убрать из избранных':'Добавить в избранные',()=>void act('/deck',{id:d.id,favorite:!d.favorite})],
    ['Копировать набор',()=>void act('/deck',{id:d.id,name:d.name.slice(0,230)+' (копия)',copy:true},'Копия набора создана.')],
    ['Экспортировать набор',()=>share({scope:{decks:[d.id]},label:d.name})],
    ['Сбросить прогресс',()=>{if(confirm('Сбросить историю и прогресс этого набора?'))void act('/stats/reset',{id:d.id},'Прогресс сброшен.')},true],
    ['Удалить набор',()=>{if(confirm('Удалить набор «'+d.name+'» и его карточки?'))void act('/remove',{kind:'deck',id:d.id},'Набор удалён.').then(ok=>{if(ok&&route.kind==='deck')navigate('home')})},true],
  ]
  const folderMenu=(f:Folder):MenuEntry[]=>[
    ['Переименовать папку',()=>setDialog({kind:'folder',item:f})],
    ['Изучать папку',()=>start({folder:f.id},f.name)],
    ['Экспортировать папку',()=>share({scope:{folder:f.id},label:f.name})],
    ['Удалить папку',()=>{if(confirm('Удалить папку «'+f.name+'», вложенные папки и все их наборы?'))void act('/remove',{kind:'folder',id:f.id},'Папка удалена.').then(ok=>{if(ok&&route.id===f.id)navigate('home')})},true],
  ]
  const nav=[['home','Библиотека',Home],['recent','Недавние',Clock3],['favorite','Избранное',Star],['stats','Статистика',BarChart3],['settings','Настройки',Settings2]] as const
  const links=(a:number,b:number)=>nav.slice(a,b).map(([kind,label,Icon])=><button key={kind} className={'nav-link '+(route.kind===kind?'active':'')} onClick={()=>navigate(kind)}><Icon size={19}/><span>{label}</span></button>)
  return <>
    {study?<Study config={study} prefs={lib.settings} onClose={()=>{setStudy(null);setEdited(undefined);void refresh(true)}} onEdit={edit} edited={edited} view={view} notice={notice}/>:
    <div className="shell">
      {menu&&<button className="mobile-backdrop" aria-label="Закрыть меню" onClick={()=>setMenu(false)}/>}
      <aside className={'sidebar '+(menu?'show':'')}>
        <button className="brand" onClick={()=>navigate('home')}><img src="/mark.svg" width="36" height="36" alt=""/><span>FlashStudy</span></button>
        <div className="nav-section"><div className="nav-label">Библиотека</div>{links(0,3)}</div>
        <div className="nav-section side-folders">
          <div className="nav-label">Папки <button className="icon compact" aria-label="Добавить папку" onClick={newFolder}><Plus size={16}/></button></div>
          <FolderTree folders={lib.folders} selected={activeFolder?.id} navigate={openFolder}/>
          {!lib.folders.length&&<button className="nav-link subtle" onClick={newFolder}><FolderPlus size={18}/><span>Новая папка</span></button>}
        </div>
        <div className="sidebar-bottom">{links(3,5)}<span className="offline-label"><CheckCircle2 size={17}/> Готово к работе без сети</span></div>
      </aside>
      <main className="workspace">
        <header className="topbar">
          <button className="icon mobile-toggle" aria-label="Открыть меню" onClick={()=>setMenu(n=>!n)}><Menu size={23}/></button>
          <form className="global-search" role="search" onSubmit={e=>{e.preventDefault();if(search.trim()){setQuery(search.trim());setRoute({kind:'search'})}}}>
            <Search size={20}/><input aria-label="Поиск по библиотеке" value={search} placeholder="Поиск наборов, папок и карточек" maxLength={240} onChange={e=>{
              setSearch(e.target.value);if(e.target.value.trim())setRoute({kind:'search'});else if(route.kind==='search')setRoute({kind:'home'})
            }}/>
            {search&&<button type="button" className="icon compact" aria-label="Очистить поиск" onClick={()=>navigate('home')}><X size={16}/></button>}
          </form>
          <button className="button icon-label top-import" onClick={importing}><FileUp size={18}/><span>Импорт</span></button>
          <button className="button primary icon-label" onClick={newDeck}><Plus size={19}/><span>Новый набор</span></button>
        </header>
        {route.kind==='home'&&<div className="offline-banner"><CheckCircle2 size={19}/>
          <div><strong>Готово к работе без сети</strong>
            {!installed()&&<span> На iPad откройте «Поделиться → На экран „Домой“», затем запустите FlashStudy с иконки.</span>}
          </div>
        </div>}
        {route.kind==='home'&&lib.decks.some(deck=>deck.total>0)&&lib.settings.backupEvery>0&&
          (!lib.lastBackup||Date.now()/1000-lib.lastBackup>=lib.settings.backupEvery*86400)&&
          <div className="offline-banner backup-reminder"><span>Сохраните копию карточек и фотографий в «Файлы».</span>
            <button type="button" className="button ghost" onClick={()=>navigate('settings')}>Резервная копия</button></div>}
        {route.kind==='stats'?<Stats lib={lib} notice={notice} onDeck={openDeck}/>:route.kind==='settings'?<Settings lib={lib} notice={notice} onDone={()=>void refresh(true)} onImport={importing}/>:
          route.kind==='deck'?activeDeck?<div className="page-content deck-page">
            <button className="breadcrumb" onClick={()=>activeDeck.folder?openFolder(activeDeck.folder):navigate('home')}><ArrowLeft size={17}/> {lib.folders.find(f=>f.id===activeDeck.folder)?.name??'Библиотека'}</button>
            <div className="page-head"><div><div className="heading-icon"><Layers3 size={25}/></div><h1>{activeDeck.name}</h1>
              {activeDeck.description&&<p className="deck-description">{activeDeck.description}</p>}<p>{activeDeck.total} карточек · {activeDeck.stars} со звёздочкой</p></div>
              <div className="actions wrap"><button className="button primary" disabled={!activeDeck.total} onClick={()=>start({decks:[activeDeck.id]},activeDeck.name)}><Play size={18}/> Учить</button>
                <button className="button" onClick={add}><Plus size={18}/> Новая карточка</button><Actions label="Действия набора" entries={deckMenu(activeDeck)}/></div>
            </div><CardList key={activeDeck.id} {...shared} scope={{decks:[activeDeck.id]}} deck={activeDeck} add={add}/>
          </div>:<Empty icon={<Layers3/>} title="Набор загружается или отсутствует"><button className="button" onClick={()=>navigate('home')}>В библиотеку</button></Empty>:
          <LibraryView key={route.kind+(route.id??'')} {...shared} kind={route.kind} activeFolder={activeFolder} query={query}
            newDeck={newDeck} newFolder={newFolder} importing={importing} deckMenu={deckMenu} folderMenu={folderMenu} home={()=>navigate('home')}/>}
      </main>
    </div>}
    {(dialog?.kind==='deck'||dialog?.kind==='folder')&&<ObjectDialog key={dialog.kind} lib={lib} kind={dialog.kind} item={dialog.item}
      dest={activeFolder?.id} close={close} submit={async(name,description,folder)=>{
        const kind=dialog.kind
        const result=await api<{id:string}>('/'+kind,{id:dialog.item?.id,name,description,folder,parent:folder})
        await refresh();close();navigate(kind,result.id)
      }}/>}
    {dialog?.kind==='import'&&<ImportDialog lib={lib} deck={activeDeck?.id} folder={activeFolder?.id} notice={notice} onClose={close} onDone={()=>void refresh(true)}/>}
    {dialog?.kind==='export'&&<ExportDialog config={dialog.config} notice={notice} onClose={close}/>}
    {dialog?.kind==='editor'&&<Editor card={dialog.card} deck={dialog.deck} onSaved={setEdited} notice={notice} view={view} onClose={()=>{close();void refresh(true)}}/>}
    {dialog?.kind==='study'&&<StudySetup source={dialog.source} prefs={lib.settings} notice={notice} onClose={close}
      onStart={(mode,filter,direction,shuffle)=>{setStudy({source:dialog.source,mode,filter,direction,shuffle});setEdited(undefined);close();window.scrollTo(0,0)}}/>}
    {dialog?.kind==='transfer'&&<Transfer lib={lib} dialog={dialog} onClose={close} onSubmit={async target=>{
      if(await act('/bulk',{...dialog.selection,target,action:dialog.action},dialog.action==='copy'?'Карточки скопированы.':'Карточки перемещены.'))close()
    }}/>}
    {image&&<Viewer {...image} onClose={()=>setImage(null)}/>}
    {toast&&<div className="toast" role="status">{toast}<button className="icon compact" aria-label="Скрыть уведомление" onClick={()=>setToast('')}><X size={17}/></button></div>}
  </>
}

function ObjectDialog({lib,kind,item,dest,close,submit}:{lib:Library;kind:'deck'|'folder';item?:Deck|Folder;dest?:string;close:()=>void;
  submit:(name:string,description:string,dest:string|null)=>Promise<void>}){
  const deck=item&&'description' in item?item:undefined
  const [name,setName]=useState(item?.name??''),[desc,setDesc]=useState(deck?.description??''),[folder,setFolder]=useState(deck?deck.folder??'':dest??'')
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const isDeck=kind==='deck'
  const title=isDeck?(item?'Редактировать набор':'Новый набор'):(item?'Переименовать папку':'Новая папка')
  return <Modal title={title} onClose={()=>{if(!busy)close()}}><form onSubmit={async e=>{
    e.preventDefault();if(!name.trim()||busy)return
    setBusy(true);setError('')
    try{await submit(name.trim(),desc,folder||null)}catch(e){setError(message(e))}finally{setBusy(false)}
  }}>
    <div className="dialog-content form-stack"><label>Название<input autoFocus maxLength={240} placeholder={isDeck?'Например, История искусства':'Например, Университет'} value={name} onChange={e=>setName(e.target.value)} required/></label>
      {isDeck&&<label>Описание<textarea rows={3} value={desc} onChange={e=>setDesc(e.target.value)} maxLength={20000} placeholder="О чём этот набор?"/></label>}
      {(isDeck||!item)&&<label>{isDeck?'Папка':'Родительская папка'}<select value={folder} onChange={e=>setFolder(e.target.value)}><option value="">Библиотека</option>
        {folderLabels(lib.folders).map(f=><option key={f.id} value={f.id}>{f.label}</option>)}</select></label>}
      {error&&<p className="danger-text" role="alert">{error}</p>}
    </div>
    <footer className="dialog-foot"><button type="button" className="button ghost push" disabled={busy} onClick={close}>Отмена</button>
      <button type="submit" className="button primary" disabled={busy||!name.trim()}>{item?'Сохранить':'Создать'}</button></footer>
  </form></Modal>
}

function Transfer({lib,dialog,onClose,onSubmit}:{lib:Library;dialog:Extract<Dialog,{kind:'transfer'}>;onClose:()=>void;onSubmit:(id:string)=>Promise<void>}){
  const [target,setTarget]=useState(''),[busy,setBusy]=useState(false)
  const decks=lib.decks.filter(d=>d.id!==dialog.current)
  return <Modal title={dialog.action==='copy'?'Копировать карточки':'Переместить карточки'} onClose={()=>{if(!busy)onClose()}}>
    <div className="dialog-content">{decks.length?<label>Набор назначения<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">Выберите набор</option>
      {decks.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>:<p>Сначала создайте ещё один набор.</p>}</div>
    <footer className="dialog-foot"><button className="button ghost push" disabled={busy} onClick={onClose}>Отмена</button><button className="button primary" disabled={!target||busy}
      onClick={()=>{setBusy(true);void onSubmit(target).finally(()=>setBusy(false))}}>{dialog.action==='copy'?'Копировать':'Переместить'}</button></footer>
  </Modal>
}

const root=createRoot(document.getElementById('root')!)
root.render(<div className="closed"><Loading/><p>Подготавливаем приложение к работе без сети.</p></div>)
void prepareOffline().then(()=>root.render(<App/>)).catch(error=>{
  root.render(<div className="closed"><img src="/mark.svg" width="56" height="56" alt=""/><h1>FlashStudy для iPad</h1>
    <p>{message(error)}</p><button className="button primary" onClick={()=>location.reload()}>Повторить</button></div>)
})

