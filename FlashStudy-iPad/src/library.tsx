import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownUp, ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, ChevronRight, Clock3, Download, Ellipsis, FileUp, Folder, FolderPlus, GripVertical, Layers3, Pencil, Play, Plus, Search, Star, Zap } from 'lucide-react'
import { api, ButtonStar, Empty, filters, formatDate, Loading, message, scopeFilter, SideView, titleFor, type Card, type Deck, type Folder as F, type Library, type Notice, type Picture, type Scope } from './lib'
import { type ExportConfig } from './tools'

export type Selection={ids:string[];scope?:Scope}
export type Shared={lib:Library;generation:number;notice:Notice;view:Picture;edit:(c:Card)=>void;
  share:(config:ExportConfig)=>void;start:(scope:Scope,label:string)=>void;openDeck:(id:string)=>void;openFolder:(id:string)=>void;
  bulk:(body:object)=>Promise<boolean>;order:(id:string,position:string|number)=>Promise<boolean>;
  transfer:(operation:'copy'|'move',selection:Selection,current?:string)=>void}
export type MenuEntry=[string,()=>void,boolean?]
export function Actions({label,entries}:{label:string;entries:MenuEntry[]}) {
  const ref=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{
    function outside(e:PointerEvent){if(!ref.current?.contains(e.target as Node)&&ref.current)ref.current.open=false}
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&ref.current?.open)ref.current.open=false}
    window.addEventListener('pointerdown',outside);window.addEventListener('keydown',escape)
    return ()=>{window.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',escape)}
  },[])
  return <details className="action-menu" ref={ref}><summary className="icon" aria-label={label} title={label}><Ellipsis size={21}/></summary>
    <div className="menu-list">{entries.map(([text,doIt,danger])=><button className={danger?'danger-text':''} key={text} onClick={()=>{
      if(ref.current)ref.current.open=false;doIt()
    }}>{text}</button>)}</div>
  </details>
}
export function FolderTree({folders,selected,navigate}:{folders:F[];selected?:string;navigate:(id:string)=>void}){
  const [folded,setFolded]=useState<string[]>([])
  function nodes(parent:string|null,depth:number):ReactNode {
    if(depth>32)return null
    return folders.filter(f=>f.parent===parent).map(f=>{
      const has=folders.some(node=>node.parent===f.id),open=!folded.includes(f.id)
      return <Fragment key={f.id}>
        <div className={'folder-tree-row '+(selected===f.id?'active':'')} style={{paddingInlineStart:Math.min(depth,5)*11}}>
          {has?<button className="icon compact" aria-label={open?'Свернуть папку':'Развернуть папку'} aria-expanded={open} onClick={()=>setFolded(list=>open?[...list,f.id]:list.filter(id=>id!==f.id))}>{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</button>:<span className="folder-indent"/>}
          <button className="nav-link" onClick={()=>navigate(f.id)} title={f.name}><Folder size={17}/><span>{f.name}</span></button>
        </div>
        {has&&open&&nodes(f.id,depth+1)}
      </Fragment>
    })
  }
  return <div>{nodes(null,0)}</div>
}
export function LibraryView(props:Shared&{kind:string;activeFolder?:F;query:string;newDeck:()=>void;newFolder:()=>void;importing:()=>void;
  deckMenu:(d:Deck)=>MenuEntry[];folderMenu:(f:F)=>MenuEntry[];home:()=>void}){
  const {lib,kind,activeFolder,query,newDeck,newFolder,importing,deckMenu,folderMenu,openFolder,home,start,share,openDeck}=props
  const [sort,setSort]=useState(kind==='recent'?'opened':'updated')
  const [select,setSelect]=useState(false),[selected,setSelected]=useState<string[]>([]),[limit,setLimit]=useState(36)
  const q=query.toLocaleLowerCase('ru'),all=lib.decks
  const folders=lib.folders.filter(f=>kind==='search'?!!q&&f.name.toLocaleLowerCase('ru').includes(q):kind==='home'?!f.parent:kind==='folder'&&f.parent===activeFolder?.id)
  const decks=all.filter(d=>{
    switch(kind){
      case 'recent':return !!d.opened
      case 'favorite':return !!d.favorite
      case 'folder':return d.folder===activeFolder?.id
      case 'search':return !!q&&(d.name+' '+d.description).toLocaleLowerCase('ru').includes(q)
      default:return true
    }
  }).sort((a,b)=>{
    if(sort==='name')return a.name.localeCompare(b.name,'ru')
    const key=sort as 'created'|'updated'|'last'|'total'|'opened'
    return b[key]-a[key]||a.name.localeCompare(b.name,'ru')
  })
  const total=all.reduce((a,d)=>a+d.total,0),studied=all.reduce((a,d)=>a+d.studied,0)
  const picked=selected.filter(id=>decks.some(d=>d.id===id))
  const title=kind==='folder'?activeFolder?.name??'Папка':kind==='recent'?'Недавние наборы':kind==='favorite'?'Избранные наборы':'Результаты поиска'
  const toggle=(id:string)=>setSelected(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id])
  return <div className="page-content">
    {kind==='folder'&&<button className="breadcrumb" onClick={()=>activeFolder?.parent?openFolder(activeFolder.parent):home()}><ArrowLeft size={17}/> {lib.folders.find(f=>f.id===activeFolder?.parent)?.name??'Библиотека'}</button>}
    {kind==='home'?<section className="hero">
      <div className="hero-content"><div className="hero-kicker"><Zap size={16} fill="currentColor"/> FlashStudy</div><h1>Ваша библиотека</h1>
        <p>Создавайте карточки из конспектов, схем и скриншотов. Повторяйте материал в своём темпе.</p>
        <div className="actions wrap"><button className="button primary" onClick={newDeck}><Plus size={19}/> Создать набор</button>
          <button className="button hero-secondary" onClick={newFolder}><FolderPlus size={19}/> Создать папку</button></div>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="orbit one"/><div className="orbit two"/><div className="art-dot dot-one"/><div className="art-dot dot-two"/>
        <div className="art-card art-back"/><div className="art-card art-mid"/><div className="art-card art-front"><div className="art-symbol"><Layers3 size={47} strokeWidth={1.7}/></div>
          <div className="art-line a"/><div className="art-line b"/><span className="art-star"><Star size={25} fill="currentColor"/></span></div></div>
    </section>:<div className="page-head"><div><h1>{title}</h1>{kind==='search'&&query&&<p>По запросу «{query}»</p>}</div>
      {activeFolder&&<div className="actions wrap"><button className="button primary" onClick={()=>start({folder:activeFolder.id},activeFolder.name)}><Play size={18}/> Учить папку</button>
        <button className="button" onClick={newFolder}><FolderPlus size={18}/> Вложенная папка</button><Actions label="Действия папки" entries={folderMenu(activeFolder)}/></div>}</div>}
    {kind==='home'&&<div className="home-metrics">
      <div><span className="metric-icon purple"><Layers3 size={21}/></span><span><small>Наборы</small><strong>{all.length}</strong></span></div>
      <div><span className="metric-icon aqua"><BookOpen size={21}/></span><span><small>Карточки</small><strong>{total}</strong></span></div>
      <div><span className="metric-icon peach"><Check size={22}/></span><span><small>Изучено</small><strong>{studied}<em> / {total}</em></strong></span></div>
    </div>}
    {kind==='home'&&all.some(d=>d.opened)&&<section className="library-section"><div className="section-head"><h2>Недавно открытые</h2></div>
      <div className="recent-row">{all.filter(d=>d.opened).sort((a,b)=>b.opened-a.opened).slice(0,4).map(d=><button className="recent-card" key={d.id} onClick={()=>openDeck(d.id)}><Layers3 size={18}/><span>{d.name}</span><ChevronRight size={17}/></button>)}</div></section>}
    {(folders.length>0 || kind==='folder')&&<section className="library-section">
      <div className="section-head"><h2>Папки</h2></div>
      {folders.length?<div className="folder-grid">{folders.map(f=><div className="folder-tile" key={f.id}><button onClick={()=>openFolder(f.id)}><span className="folder-symbol"><Folder size={22}/></span><span>{f.name}</span></button>
        <Actions label={'Действия папки '+f.name} entries={folderMenu(f)}/></div>)}</div>:<p className="muted">Вложенных папок пока нет.</p>}
    </section>}
    <section className="library-section"><div className="section-head">
      <h2>{kind==='home'?'Все наборы':'Наборы'} <span className="counter">{decks.length}</span></h2>
      <div className="actions wrap">
        {decks.length>0&&<><label className="sort-control"><ArrowDownUp size={16}/><select aria-label="Сортировка наборов" value={sort} onChange={e=>setSort(e.target.value)}>
          {kind==='recent'&&<option value="opened">Недавно открытые</option>}<option value="updated">По изменению</option><option value="created">По созданию</option><option value="name">По названию</option><option value="last">По последнему изучению</option><option value="total">По числу карточек</option></select></label>
          <button className={'button '+(select?'selected':'')} onClick={()=>{setSelect(n=>!n);setSelected([])}}>{select?'Отменить выбор':'Выбрать наборы'}</button></>}
        {(all.length>0||lib.folders.length>0)&&kind==='home'&&<button className="icon" aria-label="Экспортировать всю библиотеку" title="Экспортировать всю библиотеку" onClick={()=>share({scope:{},label:'Все наборы'})}><Download size={19}/></button>}
      </div>
    </div>
    {select&&<div className="bulk-bar"><span>Выбрано: {picked.length}</span><button className="button ghost" onClick={()=>setSelected(decks.map(d=>d.id))}>Выбрать все</button><span className="push"/>
      <button className="button" disabled={!picked.length} onClick={()=>share({scope:{decks:picked},label:'Выбранные наборы'})}><Download size={16}/> Экспорт</button>
      <button className="button primary" disabled={!picked.length} onClick={()=>start({decks:picked},picked.length===1?titleFor(lib,picked[0]):'Выбранные наборы')}><Play size={17}/> Учить вместе</button></div>}
    {decks.length?<><div className="deck-grid">{decks.slice(0,limit).map((d,i)=><div className="deck-tile" key={d.id}>
      <div className="tile-top"><span className={'deck-icon tint-'+(i%4)}><Layers3 size={23}/></span><span className="push"/>
        {select?<input type="checkbox" checked={picked.includes(d.id)} onChange={()=>toggle(d.id)} aria-label={'Выбрать набор '+d.name}/>:<Actions label={'Действия набора '+d.name} entries={deckMenu(d)}/>}</div>
      <button className="deck-open" onClick={()=>select?toggle(d.id):openDeck(d.id)}><strong>{d.name}</strong><span>{d.description||'\u00a0'}</span></button>
      <div className="tile-counts"><span><BookOpen size={15}/> {d.total} карточек</span><span><Star size={15}/> {d.stars}</span>{!!d.favorite&&<span className="tile-favorite" title="Избранный набор"><Star size={15} fill="currentColor"/></span>}</div>
      <div className="tile-progress"><progress value={d.studied} max={Math.max(d.total,1)} aria-label="Прогресс обучения"/><span>{d.total?Math.round(d.studied/d.total*100):0}%</span></div>
      <div className="tile-date"><Clock3 size={14}/> {formatDate(d.last)}</div>
    </div>)}</div>{decks.length>limit&&<button className="button show-more" onClick={()=>setLimit(n=>n+36)}>Показать ещё наборы</button>}</>:
      kind==='home'?<Empty icon={<Layers3 size={32}/>} title="Здесь будут ваши учебные наборы"><p>Начните с нового набора или импортируйте готовые карточки.</p>
        <div className="actions centered wrap"><button className="button primary" onClick={newDeck}><Plus size={18}/> Новый набор</button><button className="button" onClick={importing}><FileUp size={18}/> Импортировать</button></div></Empty>:
      <Empty icon={kind==='search'?<Search/>:kind==='favorite'?<Star/>:<Layers3/>} title={kind==='search'?'Подходящих наборов нет':kind==='favorite'?'Нет избранных наборов':'Наборов пока нет'}>
        {kind==='folder'&&<button className="button" onClick={newDeck}><Plus size={18}/> Создать набор в папке</button>}
        {kind==='favorite'&&<p>Отметьте набор избранным через меню на его плитке.</p>}
      </Empty>}
    </section>
    {kind==='search'&&query&&<section className="library-section"><div className="section-head"><h2>Карточки</h2></div><CardList {...props} scope={{query}}/></section>}
  </div>
}


const PAGE_LIMIT=24
export function CardList({lib,scope,generation,deck,add,notice,view,edit,bulk,order,transfer,share,start,openDeck}:Shared&{scope:Scope;deck?:Deck;add?:()=>void}){
  const [cards,setCards]=useState<Card[]>([]),[total,setTotal]=useState(0),[filter,setFilter]=useState(''),[search,setSearch]=useState(''),[text,setText]=useState('')
  const [offset,setOffset]=useState(0),[chosen,setChosen]=useState<string[]>([]),[all,setAll]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState('')
  const [dragging,setDragging]=useState<string>(),[hover,setHover]=useState<string>()
  const key=JSON.stringify(scope)
  const effective={...scopeFilter(scope,filter),query:scope.query??text}
  const current:Selection = all?{ids:[],scope:effective}:{ids:chosen}
  useEffect(()=>{const timer=setTimeout(()=>setText(search.trim()),250);return ()=>clearTimeout(timer)},[search])
  useEffect(()=>{setOffset(0);setChosen([]);setAll(false)},[key,filter,text])
  useEffect(()=>{
    let active=true;setLoading(true);setError('')
    api<{cards:Card[];total:number}>('/cards',{...effective,offset,limit:PAGE_LIMIT}).then(result=>{
      if(!active)return
      if(offset>=result.total && offset>0){setOffset(Math.floor(Math.max(0,result.total-1)/PAGE_LIMIT)*PAGE_LIMIT);return}
      setCards(result.cards);setTotal(result.total);setLoading(false)
    }).catch(e=>{if(active){setError(message(e));setLoading(false)}})
    return ()=>{active=false}
  },[key,text,filter,offset,generation])
  function choose(id:string){if(all){setAll(false);setChosen(cards.filter(c=>c.id!==id).map(c=>c.id))}else setChosen(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id])}
  async function modify(action:string,selection:Selection){
    if(action==='delete'&&!window.confirm('Удалить выбранные карточки?'))return
    if(await bulk({action,...selection})){
      if(action==='delete'){setChosen([]);setAll(false)}
      if(action==='star'||action==='unstar')notice(action==='star'?'Звёздочки поставлены.':'Звёздочки сняты.')
    }
  }
  const canDrag=!!deck&&!filter&&!text
  const totalChosen=all?total:chosen.length
  return <div className="card-list">
    <div className="section-head">
      {deck&&<h2>Карточки <span className="counter">{total}</span></h2>}
      <div className="actions wrap">
        {deck&&<label className="inline-search"><Search size={17}/><input value={search} onChange={e=>setSearch(e.target.value)} aria-label="Поиск внутри набора" placeholder="Поиск по набору" maxLength={240}/></label>}
        <select aria-label="Фильтр карточек" value={filter} onChange={e=>setFilter(e.target.value)}>{filters.map(([id,n])=><option key={id} value={id}>{n}</option>)}</select>
        {(filter||scope.query||text)&&total>0&&<button className="button" onClick={()=>start(effective,deck?.name??'Результаты поиска')}><Play size={16}/> Учить выборку</button>}
      </div>
    </div>
    {total>0&&<div className="select-line">
      <label className="check"><input type="checkbox" checked={all} onChange={e=>{setAll(e.target.checked);setChosen([])}}/> Выбрать все {total}</label>
      {totalChosen>0&&<div className="actions wrap"><span>Выбрано: {totalChosen}</span><button className="icon" aria-label="Поставить звёздочки выбранным" title="Поставить звёздочки" onClick={()=>void modify('star',current)}><Star size={17}/></button>
        <button className="button ghost" onClick={()=>void modify('unstar',current)}>Снять звёздочки</button>
        <Actions label="Действия с выбранными карточками" entries={[
          ['Копировать в набор',()=>transfer('copy',current,deck?.id)],['Переместить в набор',()=>transfer('move',current,deck?.id)],
          ['Экспорт выбранных',()=>share({scope:all?effective:scope,ids:all?undefined:chosen,label:'Выбранные карточки'})],
          ['Удалить выбранные',()=>void modify('delete',current),true]]}/></div>}
    </div>}
    {loading?<Loading/>:error?<Empty icon={<Layers3/>} title="Не удалось загрузить карточки">{error}</Empty>:!cards.length?
      <Empty icon={<Layers3/>} title={filter||text||scope.query?'Карточки не найдены':'В наборе пока нет карточек'}>
        {add&&!filter&&!text&&<button className="button primary" onClick={add}><Plus size={18}/> Добавить карточку</button>}
      </Empty>:<div className="card-rows">{cards.map((c,i)=><article key={c.id} className={'card-row '+(hover===c.id?'row-drop':'')}
        onDragOver={e=>{if(canDrag&&dragging&&dragging!==c.id){e.preventDefault();setHover(c.id)}}}
        onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setHover(undefined)}}
        onDrop={e=>{if(canDrag&&dragging){e.preventDefault();void order(dragging,c.id);setDragging(undefined);setHover(undefined)}}}>
        <div className="card-row-top">{canDrag&&<button className="icon compact grip" title="Перетащите для изменения порядка" aria-label="Перетащить карточку" draggable
          onDragStart={e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',c.id);setDragging(c.id)}} onDragEnd={()=>{setDragging(undefined);setHover(undefined)}}><GripVertical size={18}/></button>}
          <input type="checkbox" aria-label={'Выбрать карточку '+(offset+i+1)} checked={all||chosen.includes(c.id)} onChange={()=>choose(c.id)}/>
          <span className="muted">{offset+i+1}</span>{!deck&&<button className="text-button" onClick={()=>openDeck(c.deck)}>{titleFor(lib,c.deck)}</button>}
          <span className="push"/><ButtonStar active={!!c.starred} onClick={()=>void modify(c.starred?'unstar':'star',{ids:[c.id]})}/>
          <button className="icon" aria-label="Редактировать карточку" title="Редактировать карточку" onClick={()=>edit(c)}><Pencil size={17}/></button>
          <Actions label="Действия карточки" entries={[
            ['Дублировать',()=>void modify('duplicate',{ids:[c.id]})],
            ...(deck?[['Изменить позицию',()=>{const value=window.prompt('Номер новой позиции карточки',String(offset+i+1))
              if(value?.trim()){
                const position=Number(value)
                if(Number.isInteger(position)&&position>0)void order(c.id,position)
                else notice('Введите целый положительный номер.')
              }
            }] as MenuEntry]:[]),
            ['Копировать в набор',()=>transfer('copy',{ids:[c.id]},c.deck)],
            ['Переместить в набор',()=>transfer('move',{ids:[c.id]},c.deck)],
            ['Экспортировать карточку',()=>share({scope:{decks:[c.deck]},ids:[c.id],label:'Одна карточка'})],
            ['Удалить карточку',()=>void modify('delete',{ids:[c.id]}),true]]}/>
        </div>
        <div className="card-row-sides"><SideView html={c.front} images={c.frontImages} view={view}/><SideView html={c.back} images={c.backImages} view={view}/></div>
      </article>)}</div>}
    {total>PAGE_LIMIT&&<div className="pagination"><button className="button" disabled={offset===0||loading} onClick={()=>setOffset(n=>Math.max(0,n-PAGE_LIMIT))}><ArrowLeft size={17}/> Назад</button>
      <span>{offset+1}–{Math.min(offset+PAGE_LIMIT,total)} из {total}</span>
      <button className="button" disabled={offset+PAGE_LIMIT>=total||loading} onClick={()=>setOffset(n=>n+PAGE_LIMIT)}>Далее <ArrowRight size={17}/></button></div>}
  </div>
}


