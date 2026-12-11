import { openDB, type DBSchema, type IDBPTransaction, type StoreNames } from 'idb'
import type { Card, Deck, Folder, Img, Prefs, Scope } from '../lib'

export const VERSION='1.0.1'
export const DB_NAME='flashstudy-ipad'
export const DEFAULTS:Prefs={
  theme:'system',font:16,cardSize:'large',animation:280,direction:'front',shuffle:false,
  intervals:[1,3,7,14,30,60],backupEvery:7,backupKeep:5,backupFolder:'',
  keys:{flip:'Space',prev:'ArrowLeft',next:'ArrowRight',star:'KeyS',wrong:'Digit1',right:'Digit2',full:'KeyF'},
}

export type DeckData=Omit<Deck,'total'|'stars'|'studied'|'last'>
export type Faces=Pick<Card,'id'|'front'|'back'|'frontImages'|'backImages'>
export type Summary=Omit<Card,'front'|'back'|'frontImages'|'backImages'>&{
  position:number;created:number;due:number;level:number;hasImages:boolean
}
export type Media={id:string;data:ArrayBuffer;mime:string}
export type EventRow={id:string;card:string;at:number;day:string;result:boolean|null;seconds:number}
export type Session={id:string;progress:unknown;scope:Scope;updated:number}
interface Schema extends DBSchema {
  folders:{key:string;value:Folder}
  decks:{key:string;value:DeckData}
  cards:{key:string;value:Summary;indexes:{deck:string;order:[string,number,string]}}
  faces:{key:string;value:Faces}
  assets:{key:string;value:Img}
  media:{key:string;value:Media}
  events:{key:string;value:EventRow;indexes:{card:string}}
  sessions:{key:string;value:Session}
  prefs:{key:string;value:{id:string;value:unknown}}
}

type Mode='readonly'|'readwrite'
export type Tx<M extends Mode=Mode>=IDBPTransaction<Schema,StoreNames<Schema>[],M>

let promise:ReturnType<typeof openDB<Schema>>|undefined
export function db(){
  if(!promise){
    promise=openDB<Schema>(DB_NAME,1,{
      upgrade(database){
        database.createObjectStore('folders',{keyPath:'id'})
        database.createObjectStore('decks',{keyPath:'id'})
        database.createObjectStore('faces',{keyPath:'id'})
        database.createObjectStore('assets',{keyPath:'id'})
        database.createObjectStore('media',{keyPath:'id'})
        database.createObjectStore('sessions',{keyPath:'id'})
        database.createObjectStore('prefs',{keyPath:'id'})
        const cards=database.createObjectStore('cards',{keyPath:'id'})
        cards.createIndex('deck','deck')
        cards.createIndex('order',['deck','position','id'])
        database.createObjectStore('events',{keyPath:'id'}).createIndex('card','card')
      },
      blocking(){void promise?.then(database=>database.close());promise=undefined},
      terminated(){promise=undefined},
      blocked(){console.warn('Закройте предыдущую вкладку FlashStudy, чтобы обновить хранилище.')},
    }).catch(error=>{promise=undefined;throw error})
  }
  return promise
}

export async function transaction<M extends Mode,T>(names:StoreNames<Schema>[], mode:M, fn:(tx:Tx<M>)=>Promise<T>){
  const database=await db()
  const tx=database.transaction(names,mode)
  void tx.done.catch(()=>{})
  try{
    const result=await fn(tx)
    await tx.done
    return result
  }catch(error){
    try{tx.abort()}catch{/* An IndexedDB request may already have aborted the transaction. */}
    if(error instanceof DOMException && error.name==='QuotaExceededError'){
      throw new Error('В хранилище iPad не хватает места. Освободите место и повторите операцию.')
    }
    throw error
  }
}

export const uid=()=>crypto.randomUUID().replaceAll('-','')
export const now=()=>Math.floor(Date.now()/1000)
export function today(date=new Date()){
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(value=>String(value).padStart(2,'0')).join('-')
}
export function demand(ok:unknown, detail:string):asserts ok {
  if(!ok)throw new Error(detail)
}
export function nameOf(raw:unknown){
  const value=typeof raw==='string'?raw.trim():''
  demand(value&&value.length<=240,'Укажите название длиной до 240 символов.')
  return value
}
export function validId(raw:unknown):raw is string{return typeof raw==='string'&&/^[a-f0-9]{32}$/.test(raw)}
export function validAsset(raw:unknown):raw is string{return typeof raw==='string'&&/^[a-f0-9]{64}$/.test(raw)}

export function descendants(folders:Folder[],root:string){
  const children=new Map<string,Folder[]>()
  for(const folder of folders){
    if(!folder.parent)continue
    const list=children.get(folder.parent)??[]
    list.push(folder)
    children.set(folder.parent,list)
  }
  const ids=new Set<string>([root]), queue=[root]
  for(let i=0;i<queue.length;i++){
    for(const child of children.get(queue[i])??[]){
      if(ids.has(child.id))continue
      ids.add(child.id);queue.push(child.id)
    }
  }
  return ids
}

export async function scopedDecks(tx:Tx,scope:Scope){
  if(scope.folder){
    const folders=descendants(await tx.objectStore('folders').getAll(),scope.folder)
    return (await tx.objectStore('decks').getAll()).filter(deck=>deck.folder&&folders.has(deck.folder)).map(deck=>deck.id)
  }
  return scope.decks ? [...new Set(scope.decks)] : undefined
}

export function compareCards(a:Summary,b:Summary){
  return a.deck.localeCompare(b.deck)||a.position-b.position||a.id.localeCompare(b.id)
}
export function matches(card:Summary,scope:Scope){
  const q=(scope.query??'').trim().toLocaleLowerCase('ru')
  if(q && !card.front_text.toLocaleLowerCase('ru').includes(q) && !card.back_text.toLocaleLowerCase('ru').includes(q))return false
  return (scope.filter??'').split(',').every(condition=>{
    switch(condition){
      case 'star':return !!card.starred
      case 'plain':return !card.starred
      case 'seen':return !!card.seen
      case 'unseen':case 'new':return !card.seen
      case 'hard':return card.wrong>0 && card.wrong>=card.correct
      case 'due':return card.due<=now()
      case 'images':return card.hasImages
      case 'noimages':return !card.hasImages
      default:return true
    }
  })
}
export async function selectMeta(tx:Tx,scope:Scope){
  const ids=await scopedDecks(tx,scope)
  const index=tx.objectStore('cards').index('deck')
  const rows=ids ? (await Promise.all(ids.map(id=>index.getAll(id)))).flat() : await tx.objectStore('cards').getAll()
  return rows.filter(card=>matches(card,scope)).sort(compareCards)
}

export async function joined(tx:Tx,meta:Summary):Promise<Card>{
  const faces=await tx.objectStore('faces').get(meta.id)
  demand(faces,'Стороны карточки недоступны.')
  return {...meta,...faces}
}
export function orderRange(deck:string){
  return IDBKeyRange.bound([deck,0,''],[deck,Number.MAX_SAFE_INTEGER,'\uffff'])
}
export async function nextPosition(tx:Tx,deck:string) {
  const cursor=await tx.objectStore('cards').index('order').openCursor(orderRange(deck),'prev')
  return cursor?cursor.value.position+1:0
}

export async function prefs(tx:Tx):Promise<Prefs>{
  const stored=(await tx.objectStore('prefs').get('settings'))?.value
  return {...DEFAULTS,...(stored as Partial<Prefs>|undefined)}
}

export function safePrefs(input:Partial<Prefs>, base=DEFAULTS):Prefs{
  const result={...base}
  if(input.theme!==undefined){demand(['system','light','dark'].includes(input.theme),'Проверьте тему оформления.');result.theme=input.theme}
  if(input.direction!==undefined){demand(['front','back','random'].includes(input.direction),'Проверьте направление обучения.');result.direction=input.direction}
  if(input.cardSize!==undefined){demand(['normal','large','wide'].includes(input.cardSize),'Проверьте размер карточек.');result.cardSize=input.cardSize}
  for(const [key,min,max] of [['font',13,24],['animation',0,1000],['backupEvery',0,365]] as const){
    const value=input[key]
    if(value===undefined)continue
    demand(Number.isInteger(value)&&value>=min&&value<=max,'Значение настройки вне допустимого диапазона.')
    result[key]=value
  }
  if(input.shuffle!==undefined)result.shuffle=!!input.shuffle
  if(input.intervals!==undefined){
    demand(Array.isArray(input.intervals)&&input.intervals.length>=1&&input.intervals.length<=20&&
      input.intervals.every(v=>Number.isInteger(v)&&v>=1&&v<=3650),'Укажите от 1 до 20 интервалов в днях (от 1 до 3650).')
    result.intervals=input.intervals
  }
  if(input.keys!==undefined){
    demand(input.keys && Object.keys(DEFAULTS.keys).every(key=>typeof input.keys?.[key]==='string'&&/^\w{1,40}$/.test(input.keys[key])&&input.keys[key]!=='Escape'),
      'Проверьте назначения горячих клавиш.')
    const keys=Object.fromEntries(Object.keys(DEFAULTS.keys).map(key=>[key,input.keys![key]]))
    demand(new Set(Object.values(keys)).size===Object.keys(keys).length,'Горячие клавиши должны быть уникальными.')
    result.keys=keys
  }
  return result
}

