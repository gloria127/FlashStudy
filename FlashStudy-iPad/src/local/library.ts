import type { Card, Deck, Folder, Prefs, Scope } from '../lib'
import { DEFAULTS, compareCards, db, demand, descendants, joined, nameOf, nextPosition, now, orderRange, prefs,
  safePrefs, scopedDecks, selectMeta, today, transaction, uid, type DeckData, type EventRow, type Summary, type Tx } from './db'
import { clean, draftFrom, facesFor, type Draft } from './media'

const cardTables=['cards','faces','decks','assets'] as const
const selectionTables=['folders','decks','cards'] as const
export type Selection=Scope&{ids?:string[]}

export async function library(){
  return transaction(['folders','decks','cards','prefs'],'readonly',async tx=>{
    const [folders,decks,cards,settings,lastBackup]=await Promise.all([
      tx.objectStore('folders').getAll(),tx.objectStore('decks').getAll(),tx.objectStore('cards').getAll(),prefs(tx),
      tx.objectStore('prefs').get('lastBackup'),
    ])
    const summary=new Map<string,Deck>(decks.map(deck=>[deck.id,{...deck,total:0,stars:0,studied:0,last:0}]))
    for(const card of cards){
      const stats=summary.get(card.deck)
      if(!stats)continue
      stats.total++;stats.stars+=card.starred;stats.studied+=Number(!!card.seen);stats.last=Math.max(stats.last,card.seen)
    }
    return {folders,decks:[...summary.values()],settings,lastBackup:Number(lastBackup?.value??0)}
  })
}

export async function putFolder(data:{id?:string;name:string;parent?:string|null}){
  return transaction(['folders'],'readwrite',async tx=>{
    const store=tx.objectStore('folders')
    const old=data.id?await store.get(data.id):undefined
    demand(!data.id||old,'Папка больше не существует.')
    const parent=old?old.parent:data.parent??null
    if(parent)demand(await store.getKey(parent),'Родительская папка не найдена.')
    const item:Folder={id:old?.id??uid(),parent,name:nameOf(data.name)}
    await store.put(item)
    return {id:item.id}
  })
}

export async function putDeck(data:Partial<DeckData>&{copy?:boolean}){
  return transaction([...cardTables,'folders'],'readwrite',async tx=>{
    const store=tx.objectStore('decks')
    const old=data.id?await store.get(data.id):undefined
    demand(!data.id||old,'Набор больше не существует.')
    const folder=data.folder===undefined?old?.folder??null:data.folder
    if(folder)demand(await tx.objectStore('folders').getKey(folder),'Папка больше не существует.')
    const fresh=!old||data.copy
    const item:DeckData={
      id:fresh?uid():old!.id,folder,name:nameOf(data.name??old?.name),
      description:(data.description??old?.description??'').slice(0,20_000),
      favorite:Number(!!(data.favorite??old?.favorite)),created:fresh?now():old!.created,
      updated:now(),opened:fresh?0:old!.opened,
    }
    await store.put(item)
    if(data.copy&&old){
      const cards=await tx.objectStore('cards').index('order').getAll(orderRange(old.id))
      for(const [position,card] of cards.entries())await copyCard(tx,card,item.id,position)
    }
    return {id:item.id}
  })
}

async function deleteCard(tx:Tx<'readwrite'>,id:string){
  const events=tx.objectStore('events')
  for(const key of await events.index('card').getAllKeys(id))await events.delete(key)
  await Promise.all([tx.objectStore('cards').delete(id),tx.objectStore('faces').delete(id)])
}

export async function remove(data:{kind:string;id:string}){
  return transaction([...selectionTables,'faces','events','sessions'],'readwrite',async tx=>{
    demand(data.kind==='deck'||data.kind==='folder','Неизвестный тип объекта.')
    const folders=data.kind==='folder'?descendants(await tx.objectStore('folders').getAll(),data.id):new Set<string>()
    const decks=data.kind==='deck'?[data.id]:(await tx.objectStore('decks').getAll()).filter(deck=>deck.folder&&folders.has(deck.folder)).map(deck=>deck.id)
    const deckIds=new Set(decks)
    for(const deck of decks){
      for(const card of await tx.objectStore('cards').index('deck').getAllKeys(deck))await deleteCard(tx,card)
      await tx.objectStore('decks').delete(deck)
    }
    for(const folder of folders)await tx.objectStore('folders').delete(folder)
    for(const row of await tx.objectStore('sessions').getAll()){
      if(row.scope.folder&&folders.has(row.scope.folder)||row.scope.decks?.some(id=>deckIds.has(id)))await tx.objectStore('sessions').delete(row.id)
    }
    return {ok:true}
  })
}

export async function openDeck(id:string){
  return transaction(['decks'],'readwrite',async tx=>{
    const decks=tx.objectStore('decks')
    const row=await decks.get(id)
    if(row)await decks.put({...row,opened:now()})
    return {ok:true}
  })
}

export async function listCards(data:Scope&{offset?:number;limit?:number}){
  return transaction([...selectionTables,'faces'],'readonly',async tx=>{
    const offset=Math.max(0,data.offset??0),limit=Math.min(150,Math.max(1,data.limit??24))
    if(data.decks?.length===1&&!data.query&&!data.filter&&!data.folder){
      const index=tx.objectStore('cards').index('order')
      const range=orderRange(data.decks[0])
      const total=await index.count(range)
      const cards:Card[]=[]
      let cursor=await index.openCursor(range)
      if(cursor&&offset)cursor=await cursor.advance(offset)
      while(cursor&&cards.length<limit){
        cards.push(await joined(tx,cursor.value))
        cursor=await cursor.continue()
      }
      return {cards,total}
    }
    const selected=await selectMeta(tx,data)
    return {cards:await Promise.all(selected.slice(offset,offset+limit).map(card=>joined(tx,card))),total:selected.length}
  })
}

export async function getCard(id:string){
  return transaction(['cards','faces'],'readonly',async tx=>{
    const meta=await tx.objectStore('cards').get(id)
    demand(meta,'Карточка больше не существует.')
    return joined(tx,meta)
  })
}

export async function touchDecks(tx:Tx<'readwrite'>, ids:Iterable<string>){
  const store=tx.objectStore('decks')
  for(const id of new Set(ids)){
    const row=await store.get(id)
    if(row)await store.put({...row,updated:now()})
  }
}

export async function storeCard(tx:Tx<'readwrite'>,input:Draft, position?:number){
  const cards=tx.objectStore('cards'),old=input.id?await cards.get(input.id):undefined
  demand(!input.id||old?.deck===input.deck,'Карточка была удалена или перемещена в другой набор.')
  const id=old?.id??uid()
  const faces=await facesFor(tx,id,input)
  const meta=cardSummary(input,id,old?.position??position??await nextPosition(tx,input.deck),old)
  await Promise.all([cards.put(meta),tx.objectStore('faces').put(faces)])
  return {...meta,...faces}
}

export function cardSummary(input:Draft,id:string,position:number,old?:Summary):Summary{
  return {
    id,deck:input.deck,position,
    front_text:input.frontText??clean(input.front).plain,back_text:input.backText??clean(input.back).plain,
    hasImages:!!(input.frontImages.length||input.backImages.length),
    starred:input.starred===undefined?old?.starred??0:Number(input.starred),created:old?.created??now(),
    seen:old?.seen??0,due:old?.due??0,level:old?.level??0,correct:old?.correct??0,wrong:old?.wrong??0,
  }
}

export async function putCard(raw:Record<string,unknown>){
  demand(typeof raw.deck==='string','Укажите набор для карточки.')
  const input=draftFrom(raw,raw.deck)
  return transaction([...cardTables],'readwrite',async tx=>{
    demand(await tx.objectStore('decks').getKey(input.deck),'Набор больше не существует.')
    const result=await storeCard(tx,input)
    await touchDecks(tx,[input.deck])
    return result
  })
}

async function copyCard(tx:Tx<'readwrite'>,card:Summary,target:string,position:number){
  const id=uid()
  const face=await tx.objectStore('faces').get(card.id)
  demand(face,'Стороны карточки недоступны.')
  await Promise.all([
    tx.objectStore('cards').put({...card,id,deck:target,position,created:now(),seen:0,correct:0,wrong:0,level:0,due:0}),
    tx.objectStore('faces').put({...face,id}),
  ])
  return id
}

export async function bulk(data:{action:string;ids?:string[];scope?:Scope;target?:string}){
  return transaction([...selectionTables,'faces','events'],'readwrite',async tx=>{
    const {action,target}=data
    demand(['delete','star','unstar','copy','move','duplicate'].includes(action),'Неизвестное действие.')
    if(action==='copy'||action==='move')demand(target&&await tx.objectStore('decks').getKey(target),'Набор назначения недоступен.')
    const cards=tx.objectStore('cards')
    const rows=data.scope?await selectMeta(tx,data.scope):
      (await Promise.all([...new Set(data.ids??[])].map(id=>cards.get(id)))).filter((row):row is Summary=>!!row).sort(compareCards)
    const touched=new Set<string>(), ids:string[]=[], positions=new Map<string,number>()
    for(const card of rows){
      touched.add(card.deck)
      if(action==='delete')await deleteCard(tx,card.id)
      else if(action==='star'||action==='unstar')await cards.put({...card,starred:Number(action==='star')})
      else {
        const deck=action==='duplicate'?card.deck:target!
        if(action==='move'&&deck===card.deck)continue
        const position=positions.get(deck)??await nextPosition(tx,deck)
        positions.set(deck,position+1);touched.add(deck)
        if(action==='move')await cards.put({...card,deck,position})
        else ids.push(await copyCard(tx,card,deck,position))
      }
    }
    await touchDecks(tx,touched)
    return {ids}
  })
}

export async function reorder(data:{id:string;before?:string;position?:number}){
  return transaction(['decks','cards'],'readwrite',async tx=>{
    const cards=tx.objectStore('cards'), row=await cards.get(data.id)
    demand(row,'Карточка больше не существует.')
    const list=await cards.index('order').getAll(orderRange(row.deck))
    const previous=list.findIndex(card=>card.id===row.id)
    const position=data.position===undefined?list.findIndex(card=>card.id===data.before):data.position-1
    demand(Number.isInteger(position)&&position>=0&&position<list.length,'Укажите существующую позицию карточки.')
    if(previous!==position){
      list.splice(previous,1);list.splice(position,0,row)
      for(const [index,card] of list.entries())if(card.position!==index)await cards.put({...card,position:index})
      await touchDecks(tx,[row.deck])
    }
    return {ok:true}
  })
}

export async function study(data:Scope&{mode?:string}){
  return transaction([...selectionTables],'readonly',async tx=>{
    let rows=await selectMeta(tx,data)
    if(data.mode==='review'){
      const at=now()
      rows=rows.filter(card=>card.due<=at).sort((a,b)=>a.due-b.due||compareCards(a,b))
    }
    return rows.map(({id,starred})=>({id,starred}))
  })
}

type Mark={id:string;result:boolean|null;seconds?:number}
async function applyMark(tx:Tx<'readwrite'>,mark:Mark){
  const cards=tx.objectStore('cards'), card=await cards.get(mark.id)
  demand(card,'Карточка больше не существует.')
  demand(mark.result===null||typeof mark.result==='boolean','Некорректная оценка.')
  const at=now()
  const {intervals}=await prefs(tx)
  const level=mark.result===null?card.level:mark.result?Math.min(card.level+1,intervals.length):0
  const due=mark.result===null?card.due:mark.result?at+intervals[Math.min(card.level,intervals.length-1)]*86400:at+600
  const seconds=Math.max(0,Math.min(600,Number(mark.seconds)||0))
  await cards.put({...card,seen:at,due,level,correct:card.correct+Number(mark.result===true),wrong:card.wrong+Number(mark.result===false)})
  await tx.objectStore('events').put({id:uid(),card:card.id,at,day:today(),result:mark.result,seconds})
}

export async function saveSession(id:string,data:{progress:unknown;scope:Scope;mark?:Mark}){
  return transaction(['cards','events','sessions','prefs'],'readwrite',async tx=>{
    if(data.mark)await applyMark(tx,data.mark)
    await tx.objectStore('sessions').put({id,progress:data.progress,scope:data.scope,updated:now()})
    return {ok:true}
  })
}
export async function readSession(id:string){return (await (await db()).get('sessions',id))?.progress??null}

export async function resetStats(id:string){
  return transaction([...selectionTables,'events','sessions'],'readwrite',async tx=>{
    const cards=tx.objectStore('cards'),events=tx.objectStore('events')
    for(const card of await cards.index('deck').getAll(id)){
      await cards.put({...card,seen:0,due:0,level:0,correct:0,wrong:0})
      for(const key of await events.index('card').getAllKeys(card.id))await events.delete(key)
    }
    for(const row of await tx.objectStore('sessions').getAll()){
      const relevant=await scopedDecks(tx,row.scope)
      if(!relevant||relevant.includes(id))await tx.objectStore('sessions').delete(row.id)
    }
    return {ok:true}
  })
}

export async function statistics(){
  return transaction(['decks','cards','events'],'readonly',async tx=>{
    const [cards,events,decks]=await Promise.all([
      tx.objectStore('cards').getAll(),tx.objectStore('events').getAll(),tx.objectStore('decks').getAll(),
    ])
    const timeline=new Map<string,{day:string;cards:Set<string>;attempts:number;seconds:number;correct:number;wrong:number}>()
    let seconds=0
    for(const item of events){
      const day=timeline.get(item.day)??{day:item.day,cards:new Set<string>(),attempts:0,seconds:0,correct:0,wrong:0}
      day.cards.add(item.card);day.attempts++;day.seconds+=item.seconds;seconds+=item.seconds
      day.correct+=Number(item.result===true);day.wrong+=Number(item.result===false)
      timeline.set(item.day,day)
    }
    const names=new Map(decks.map(deck=>[deck.id,deck.name]))
    const hard=cards.filter(card=>card.wrong>0).sort((a,b)=>b.wrong-a.wrong||a.correct-b.correct).slice(0,30)
      .map(({id,deck,front_text,back_text,correct,wrong})=>({id,deck,front_text,back_text,correct,wrong,name:names.get(deck)??''}))
    return {
      total:cards.length,studied:cards.filter(card=>card.seen>0).length,
      stars:cards.reduce((sum,card)=>sum+card.starred,0),correct:cards.reduce((sum,card)=>sum+card.correct,0),
      wrong:cards.reduce((sum,card)=>sum+card.wrong,0),seconds,today:timeline.get(today())?.cards.size??0,
      days:[...timeline.values()].sort((a,b)=>b.day.localeCompare(a.day)).map(day=>({...day,cards:day.cards.size})),hard,
    }
  })
}

export async function savePrefs(input:Partial<Prefs>&{reset?:boolean}){
  return transaction(['prefs'],'readwrite',async tx=>{
    const result=input.reset?DEFAULTS:safePrefs(input,await prefs(tx))
    await tx.objectStore('prefs').put({id:'settings',value:result})
    return result
  })
}

