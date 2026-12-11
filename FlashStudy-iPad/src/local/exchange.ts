import type { Card, Folder, Img, Prefs, Scope } from '../lib'
import { compareCards, db, demand, descendants, joined, nameOf, nextPosition, now, prefs, safePrefs, scopedDecks, selectMeta,
  today, transaction, uid, validAsset, validId, type DeckData, type EventRow, type Faces, type Session, type Summary, type Tx } from './db'
import { cardSummary, touchDecks, type Selection } from './library'
import { draftFrom, facesFrom, putImage, type Draft } from './media'
import { htmlText, loadTable, type ImportOptions } from './tabular'
import { MAX_TEXT, readZip, writer } from './zip'

const FORMAT='FlashStudy', FILE_VERSION=1, MAX_IMAGE=40*1024**2
const backupType='ipad-backup'
const commonStores=['folders','decks','cards','faces'] as const
const backupStores=[...commonStores,'events','sessions','prefs'] as const
type Read=(name:string,limit:number)=>Promise<Blob>
type PortableCard={front:string;back:string;frontImages:string[];backImages:string[];starred?:boolean}
type ShareDeck={name:string;description:string;folder:string|null;cards:Draft[]}
type PackedCard=Summary&Omit<PortableCard,'starred'>
type Snapshot={folders:Folder[];decks:DeckData[];cards:PackedCard[];settings:Prefs;events:EventRow[];sessions:Session[]}
export type ImportProgress=({done,total}:{done:number;total:number})=>void

function record(value:unknown):Record<string,unknown>{
  demand(value&&typeof value==='object'&&!Array.isArray(value),'Некорректная структура файла.')
  return value as Record<string,unknown>
}
function list(value:unknown):unknown[]{
  demand(Array.isArray(value),'В файле отсутствует ожидаемый список.')
  return value
}
function str(value:unknown){return typeof value==='string'?value:''}
function integer(value:unknown,maximum=Number.MAX_SAFE_INTEGER){
  demand(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=maximum,'В архиве содержится некорректное число.')
  return value
}
function parseJson(text:string){
  try{return JSON.parse(text) as unknown}catch{throw new Error('В архиве повреждён файл JSON.')}
}
async function archiveManifest(read:Read){
  const manifest=record(parseJson(await (await read('manifest.json',MAX_TEXT)).text()))
  demand(manifest.format===FORMAT&&manifest.version===FILE_VERSION,'Формат или версия архива не поддерживается.')
  return manifest
}
function checkedFolders(raw:unknown){
  const input=list(raw??[]).map(item=>{
    const row=record(item)
    demand(validId(row.id)&&(!row.parent||validId(row.parent)),'Архив содержит некорректный идентификатор папки.')
    return {id:row.id,parent:(row.parent||null) as string|null,name:nameOf(row.name)}
  })
  const folders=new Map(input.map(folder=>[folder.id,folder]))
  demand(folders.size===input.length,'В архиве повторяется папка.')
  const ordered:Folder[]=[], children=new Map<string,Folder[]>()
  for(const folder of folders.values()){
    if(!folder.parent){ordered.push(folder);continue}
    const group=children.get(folder.parent)??[]
    group.push(folder);children.set(folder.parent,group)
  }
  for(let i=0;i<ordered.length;i++)for(const child of children.get(ordered[i].id)??[])ordered.push(child)
  demand(ordered.length===input.length,'В архиве нарушена вложенность папок.')
  return ordered
}
function shareData(raw:unknown){
  const data=Array.isArray(raw)?{decks:[{name:'Импортированные карточки',cards:raw}]}:record(raw)
  const folders=checkedFolders(data.folders)
  const folderIds=new Set(folders.map(f=>f.id))
  const decks=list(data.decks??[data]).map(item=>{
    const row=record(item)
    demand(!row.folder||(typeof row.folder==='string'&&folderIds.has(row.folder)),'В архиве есть набор с отсутствующей папкой.')
    const cards=list(row.cards).map(item=>{
      let value:Record<string,unknown>
      if(Array.isArray(item)&&item.length===2)value={front:htmlText(item[0]),back:htmlText(item[1])}
      else {
        value=record(item)
        if('term' in value && 'definition' in value)value={front:htmlText(value.term),back:htmlText(value.definition)}
      }
      return draftFrom({...value,id:undefined},'')
    })
    return {name:nameOf(row.name??'Импортированные карточки'),description:str(row.description).slice(0,20_000),
      folder:(row.folder||null) as string|null,cards}
  })
  demand(decks.length||folders.length,'В файле нет наборов или папок.')
  return {folders,decks}
}

function photoIds(cards:Iterable<{frontImages:string[];backImages:string[]}>){
  const ids=new Set<string>()
  for(const card of cards){
    for(const id of card.frontImages)ids.add(id)
    for(const id of card.backImages)ids.add(id)
  }
  return ids
}
async function stageImages(ids:Set<string>,read:Read){
  for(const id of ids)await putImage(await read('images/'+id,MAX_IMAGE),id)
}

function portable(card:Card,stars:boolean):PortableCard{
  const result={front:card.front,back:card.back,frontImages:card.frontImages.map(x=>x.id),backImages:card.backImages.map(x=>x.id)}
  return stars?{...result,starred:!!card.starred}:result
}

async function duplicateMap(tx:Tx,deck:string){
  const cards=(await tx.objectStore('cards').index('deck').getAll(deck)).sort(compareCards)
  const result=new Map<string,Summary>()
  for(const card of cards){
    const face=card.front_text?'':(await tx.objectStore('faces').get(card.id))?.frontImages.map(x=>x.id).join(',')??''
    const key=card.front_text?'t:'+card.front_text.toLocaleLowerCase('ru'):'i:'+face
    if(!result.has(key))result.set(key,card)
  }
  return result
}
function importKey(card:Draft){
  const term=card.frontText?.toLocaleLowerCase('ru')
  return term?'t:'+term:'i:'+card.frontImages.join(',')
}

const BATCH=192

async function imageInfo(tx:Tx,ids:Set<string>){
  const images=new Map<string,Img>(),keys=[...ids]
  for(let start=0;start<keys.length;start+=BATCH){
    const rows=await Promise.all(keys.slice(start,start+BATCH).map(id=>tx.objectStore('assets').get(id)))
    for(const row of rows){demand(row,'Файл изображения недоступен.');images.set(row.id,row)}
  }
  return images
}

async function putCards(tx:Tx<'readwrite'>,batch:Map<string,{meta:Summary;faces:Faces}>){
  const cards=tx.objectStore('cards'), faces=tx.objectStore('faces')
  await Promise.all([...batch.values()].flatMap(row=>[cards.put(row.meta),faces.put(row.faces)]))
  batch.clear()
}

async function applyImport(folders:Folder[],decks:ShareDeck[],options:ImportOptions,assetIds:Set<string>,progress?:ImportProgress){
  const {target,folder}=options, duplicate=options.duplicate??'skip'
  demand(['skip','copy','update'].includes(duplicate),'Выберите способ обработки дубликатов.')
  return transaction([...commonStores,'assets'],'readwrite',async tx=>{
    const folderTable=tx.objectStore('folders'), deckTable=tx.objectStore('decks')
    if(target)demand(await deckTable.getKey(target),'Набор больше не существует.')
    if(folder)demand(await folderTable.getKey(folder),'Папка больше не существует.')
    const remap=new Map<string,string>()
    if(!target)for(const item of folders){
      const id=uid()
      await folderTable.put({id,name:item.name,parent:item.parent?remap.get(item.parent)!:folder??null})
      remap.set(item.id,id)
    }
    const touched=new Set<string>()
    const indexes=new Map<string,Map<string,Summary>>(), positions=new Map<string,number>()
    const images=await imageInfo(tx,assetIds)
    const batch=new Map<string,{meta:Summary;faces:Faces}>()
    const total=decks.reduce((n,deck)=>n+deck.cards.length,0)
    progress?.({done:0,total})
    let imported=0,skipped=0,updated=0
    for(const deck of decks){
      const key=target||uid()
      if(!target)await deckTable.put({id:key,name:nameOf(decks.length===1&&options.name?options.name:deck.name),
        folder:deck.folder?remap.get(deck.folder)!:folder??null,description:deck.description,
        opened:0,created:now(),updated:now(),favorite:0})
      let existing=indexes.get(key)
      if(!existing){existing=await duplicateMap(tx,key);indexes.set(key,existing)}
      let position=positions.get(key)??await nextPosition(tx,key)
      for(const row of deck.cards){
        const identity=importKey(row)
        const old=existing.get(identity)
        if(old&&duplicate==='skip'){skipped++;continue}
        const previous=duplicate==='update'?old:undefined
        const id=previous?.id??uid()
        const meta=cardSummary({...row,deck:key},id,previous?.position??position,previous)
        batch.set(id,{meta,faces:facesFrom(id,row,images)})
        if(previous)updated++
        else {imported++;position++}
        if(!old||previous)existing.set(identity,meta)
        if(batch.size>=BATCH){
          await putCards(tx,batch)
          progress?.({done:imported+updated+skipped,total})
        }
      }
      positions.set(key,position);touched.add(key)
    }
    if(batch.size)await putCards(tx,batch)
    progress?.({done:total,total})
    await touchDecks(tx,touched)
    return {imported,skipped,updated}
  })
}

export async function importFile(file:File,options:ImportOptions,progress?:ImportProgress){
  const extension=file.name.split('.').pop()?.toLowerCase()??''
  async function handle(raw:unknown,skipped:number,read?:Read){
    const {folders,decks}=shareData(raw)
    const assets=new Set<string>()
    for(const deck of decks)for(const id of photoIds(deck.cards))assets.add(id)
    demand(read||!assets.size,'Изображения можно переносить в файле .flashcards.')
    if(options.preview)return {
      total:decks.reduce((n,deck)=>n+deck.cards.length,0),decks:decks.length,skipped,
      sample:decks.flatMap(deck=>deck.cards.slice(0,10)).slice(0,10).map(card=>({front:card.front,back:card.back,images:card.frontImages.length+card.backImages.length})),
    }
    if(read)await stageImages(assets,read)
    const result=await applyImport(folders,decks,options,assets,progress)
    return {...result,skipped:result.skipped+skipped}
  }
  if(extension==='flashcards'){
    return readZip(file,async read=>{
      const manifest=await archiveManifest(read)
      if(manifest.type===backupType||manifest.type==='backup'){
        return {backup:true,unsupported:manifest.type==='backup'}
      }
      demand(manifest.type==='share','Тип архива не поддерживается.')
      return handle(manifest,0,read)
    })
  }
  const {data,skipped}=await loadTable(file,extension,options)
  return handle(data,skipped)
}

async function materials(data:Selection&{stars?:boolean}){
  return transaction([...commonStores],'readonly',async tx=>{
    const ids=await scopedDecks(tx,data), selected=ids?new Set(ids):null
    const wanted=data.ids?new Set(data.ids):null
    const groups=new Map<string,PortableCard[]>()
    const rows=(await selectMeta(tx,data)).filter(meta=>!wanted||wanted.has(meta.id))
    for(let start=0;start<rows.length;start+=BATCH){
      for(const row of await Promise.all(rows.slice(start,start+BATCH).map(meta=>joined(tx,meta)))){
        const group=groups.get(row.deck)??[]
        group.push(portable(row,!!data.stars));groups.set(row.deck,group)
      }
    }
    const allFolders=data.folder||!data.decks?await tx.objectStore('folders').getAll():[]
    const subtree=data.folder?descendants(allFolders,data.folder):null
    const selectedFolders=allFolders.filter(item=>!subtree||subtree.has(item.id)).map(f=>({...f,parent:f.id===data.folder?null:f.parent}))
    const knownFolders=new Set(selectedFolders.map(f=>f.id))
    const decks=(await tx.objectStore('decks').getAll()).filter(deck=>!selected||selected.has(deck.id))
      .filter(deck=>groups.has(deck.id)||(!wanted&&!data.query&&!data.filter))
      .sort((a,b)=>a.name.localeCompare(b.name,'ru')).map(deck=>({
        name:deck.name,description:deck.description,folder:deck.folder&&knownFolders.has(deck.folder)?deck.folder:null,cards:groups.get(deck.id)??[],
      }))
    demand(decks.length||selectedFolders.length,'Нет карточек или папок для экспорта.')
    return {folders:selectedFolders,decks}
  })
}

async function snapshot(){
  return transaction([...backupStores],'readonly',async tx=>{
    const [folders,decks,meta,faces,settings,events,sessions]=await Promise.all([
      tx.objectStore('folders').getAll(),tx.objectStore('decks').getAll(),tx.objectStore('cards').getAll(),
      tx.objectStore('faces').getAll(),prefs(tx),tx.objectStore('events').getAll(),tx.objectStore('sessions').getAll(),
    ])
    const lookup=new Map(faces.map(face=>[face.id,face]))
    const cards=meta.map(row=>{
      const face=lookup.get(row.id)
      demand(face,'Стороны карточки недоступны.')
      return {...row,...portable({...row,...face},false)}
    })
    return {folders,decks,cards,settings,events,sessions} as Snapshot
  })
}

export async function exportFile(data:Selection&{backup?:boolean;stars?:boolean}){
  const out=writer()
  let ids:Set<string>, name:string
  if(data.backup){
    const copy=await snapshot()
    await out.json('manifest.json',{format:FORMAT,version:FILE_VERSION,type:backupType})
    await out.json('library.json',copy)
    ids=photoIds(copy.cards);name='FlashStudy-iPad-backup-'+today()+'.flashcards'
  }else{
    const pack=await materials(data)
    await out.json('manifest.json',{format:FORMAT,version:FILE_VERSION,type:'share',...pack})
    ids=new Set<string>()
    for(const deck of pack.decks)for(const id of photoIds(deck.cards))ids.add(id)
    name='FlashStudy-sets-'+today()+'.flashcards'
  }
  const storage=await db()
  for(const id of ids){
    const row=await storage.get('media',id)
    demand(row,'Файл изображения отсутствует. Экспорт прерван.')
    await out.image(id,new Blob([row.data],{type:row.mime}))
  }
  return {file:await out.close(),name}
}

function scopeOf(raw:unknown):Scope{
  const value=record(raw??{})
  const scope:Scope={}
  if(validId(value.folder))scope.folder=value.folder
  if(Array.isArray(value.decks))scope.decks=value.decks.filter(validId)
  if(typeof value.query==='string')scope.query=value.query.slice(0,240)
  if(typeof value.filter==='string')scope.filter=value.filter.slice(0,120)
  return scope
}
function sessionOf(raw:unknown):Session{
  const value=record(raw)
  demand(validAsset(value.id),'Повреждён идентификатор сессии.')
  const progress=record(value.progress)
  demand((validId(progress.current)||progress.current==='')&&list(progress.order).every(validId)&&list(progress.visited).every(validId),
    'Повреждён прогресс обучения.')
  const validDirection=['front','back','random'].includes(str(progress.direction))
  demand(validDirection,'Некорректное направление обучения в копии.')
  const results=Object.fromEntries(Object.entries(record(progress.results)).filter(([id,result])=>validId(id)&&typeof result==='boolean'))
  const random=Object.fromEntries(Object.entries(record(progress.random)).filter(([id,result])=>validId(id)&&typeof result==='boolean'))
  return {
    id:value.id,scope:scopeOf(value.scope),updated:integer(value.updated),
    progress:{current:progress.current,order:progress.order,visited:progress.visited,index:integer(progress.index),
      flipped:!!progress.flipped,done:!!progress.done,shuffled:!!progress.shuffled,direction:progress.direction,results,random,
      retry:Array.isArray(progress.retry)?progress.retry.filter(validId):undefined},
  }
}
function requireUnique(items:{id:string}[]){
  const ids=new Set(items.map(item=>item.id))
  demand(ids.size===items.length,'В копии повторяются идентификаторы.')
  return ids
}
function checkedSnapshot(raw:unknown):Snapshot{
  const data=record(raw)
  const folders=checkedFolders(data.folders)
  const folderIds=new Set(folders.map(f=>f.id))
  const decks=list(data.decks).map(item=>{
    const row=record(item)
    demand(validId(row.id)&&(!row.folder||typeof row.folder==='string'&&folderIds.has(row.folder)),'В копии есть набор с некорректной папкой.')
    return {id:row.id,folder:(row.folder||null) as string|null,name:nameOf(row.name),description:str(row.description).slice(0,20_000),
      favorite:Number(!!row.favorite),created:integer(row.created),updated:integer(row.updated),opened:integer(row.opened)}
  })
  const deckIds=requireUnique(decks)
  const cards=list(data.cards).map(item=>{
    const row=record(item)
    demand(validId(row.id)&&validId(row.deck)&&deckIds.has(row.deck),'В копии есть карточка с отсутствующим набором.')
    const card=draftFrom(row,row.deck)
    const {frontText,backText,...faces}=card
    return {...faces,id:row.id,deck:row.deck,position:integer(row.position),created:integer(row.created),
      seen:integer(row.seen),due:integer(row.due),level:integer(row.level,20),correct:integer(row.correct),wrong:integer(row.wrong),
      starred:Number(!!row.starred),hasImages:!!(card.frontImages.length||card.backImages.length),front_text:frontText??'',back_text:backText??''}
  })
  const keys=requireUnique(cards)
  const events=list(data.events).map(item=>{
    const row=record(item)
    demand(validId(row.id)&&validId(row.card)&&keys.has(row.card)&&typeof row.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(row.day)&&
      (row.result===null||typeof row.result==='boolean'),'В копии повреждена статистика.')
    return {id:row.id,card:row.card,day:row.day,result:row.result,at:integer(row.at),seconds:integer(row.seconds,600)}
  })
  requireUnique(events)
  const sessions=list(data.sessions).map(sessionOf)
  requireUnique(sessions)
  return {folders,decks,cards,events,sessions,settings:safePrefs(record(data.settings) as Partial<Prefs>)}
}

export async function restoreFile(file:File){
  return readZip(file,async read=>{
    const manifest=await archiveManifest(read)
    demand(manifest.type===backupType,'Для восстановления нужна полная копия, созданная на iPad.')
    const copy=checkedSnapshot(parseJson(await (await read('library.json',MAX_TEXT)).text()))
    const ids=photoIds(copy.cards)
    await stageImages(ids,read)
    return transaction([...backupStores,'assets'],'readwrite',async tx=>{
      const images=await imageInfo(tx,ids)
      for(const table of backupStores)if(table!=='prefs')await tx.objectStore(table).clear()
      for(const folder of copy.folders)await tx.objectStore('folders').put(folder)
      for(const deck of copy.decks)await tx.objectStore('decks').put(deck)
      for(let start=0;start<copy.cards.length;start+=BATCH){
        const batch=new Map(copy.cards.slice(start,start+BATCH).map(card=>{
          const {front,back,frontImages,backImages,...meta}=card
          const faces=facesFrom(card.id,{front,back,frontImages,backImages,deck:card.deck},images)
          return [card.id,{meta,faces}]
        }))
        await putCards(tx,batch)
      }
      for(let start=0;start<copy.events.length;start+=BATCH){
        await Promise.all(copy.events.slice(start,start+BATCH).map(event=>tx.objectStore('events').put(event)))
      }
      for(const session of copy.sessions)await tx.objectStore('sessions').put(session)
      await tx.objectStore('prefs').put({id:'settings',value:copy.settings})
      return {ok:true}
    })
  })
}

