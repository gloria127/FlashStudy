import { db, demand, transaction, validAsset, type Faces, type Tx } from './db'
import type { Img } from '../lib'

const tags=new Set(['b','strong','i','em','u','s','p','div','br','ul','ol','li','span','font','sup','sub','mark'])
const blocks=new Set(['br','p','div','li','ul','ol'])
const discard=new Set(['script','style','iframe','object','embed','template','svg','math','noscript'])
export function clean(raw:unknown){
  demand(typeof raw==='string'&&raw.length<=200_000,'Текст стороны должен быть короче 200 000 символов.')
  const source=document.createElement('template')
  source.innerHTML=raw
  const result=document.createElement('div')
  const text:string[]=[]
  function append(nodes:NodeListOf<ChildNode>,dest:HTMLElement,level:number){
    demand(level<150,'Слишком много уровней вложенного форматирования.')
    for(const node of nodes){
      if(node instanceof Text){
        dest.append(document.createTextNode(node.data));text.push(node.data);continue
      }
      if(!(node instanceof HTMLElement)||discard.has(node.localName))continue
      const tag=node.localName
      if(!tags.has(tag)){append(node.childNodes,dest,level+1);continue}
      const item=document.createElement(tag)
      if(blocks.has(tag))text.push(' ')
      const color=node.style.color||((tag==='font')?node.getAttribute('color')||'':'')
      if(color && CSS.supports('color',color) && !/var\(|url\(/i.test(color))item.style.color=color
      const background=node.style.backgroundColor
      if(background && CSS.supports('background-color',background) && !/var\(|url\(/i.test(background))item.style.backgroundColor=background
      append(node.childNodes,item,level+1)
      dest.append(item)
      if(blocks.has(tag))text.push(' ')
    }
  }
  append(source.content.childNodes,result,0)
  const plain=text.join('').replace(/\u200b/g,'').replace(/\s+/g,' ').trim()
  return {html:plain?result.innerHTML:'',plain}
}

export function checkedImages(raw:unknown):string[]{
  demand(Array.isArray(raw)&&raw.length<=100&&raw.every(validAsset),'Некорректный список изображений. Лимит — 100 на сторону.')
  return raw as string[]
}

export type Draft={id?:string;deck:string;front:string;back:string;frontImages:string[];backImages:string[];starred?:boolean;frontText?:string;backText?:string}
export function draftFrom(raw:Record<string,unknown>, deck:string):Draft{
  const front=clean(raw.front??'')
  const back=clean(raw.back??'')
  const frontImages=checkedImages(raw.frontImages??[])
  const backImages=checkedImages(raw.backImages??[])
  demand((front.plain||frontImages.length)&&(back.plain||backImages.length),'Добавьте текст или изображение на обе стороны карточки.')
  return {id:typeof raw.id==='string'?raw.id:undefined,deck,front:front.html,back:back.html,frontImages,backImages,
    frontText:front.plain,backText:back.plain,
    starred:raw.starred===undefined?undefined:!!raw.starred}
}

export async function facesFor(tx:Tx,id:string,input:Draft):Promise<Faces>{
  const assets=tx.objectStore('assets')
  async function side(ids:string[]){
    return Promise.all(ids.map(async id=>{
      const asset=await assets.get(id)
      demand(asset,'Файл изображения недоступен.')
      return {id,width:asset.width,height:asset.height}
    }))
  }
  return {id,front:input.front,back:input.back,frontImages:await side(input.frontImages),backImages:await side(input.backImages)}
}

export function facesFrom(id:string,input:Draft,images:Map<string,Img>):Faces{
  function get(key:string){
    const meta=images.get(key)
    demand(meta,'Файл изображения недоступен.')
    return meta
  }
  return {id,front:input.front,back:input.back,frontImages:input.frontImages.map(get),backImages:input.backImages.map(get)}
}

async function mimeFor(blob:Blob){
  const bytes=new Uint8Array(await blob.slice(0,12).arrayBuffer())
  if(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71&&bytes[4]===13&&bytes[5]===10&&bytes[6]===26&&bytes[7]===10)return 'image/png'
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg'
  const signature=String.fromCharCode(...bytes)
  if(signature.startsWith('RIFF')&&signature.slice(8)==='WEBP')return 'image/webp'
  throw new Error('Выберите изображение PNG, JPEG, JPG или WebP.')
}

async function thumbnails(original:Blob){
  const url=URL.createObjectURL(original)
  try{
    const img=new Image()
    const loaded=new Promise<void>((resolve,reject)=>{
      img.onload=()=>resolve()
      img.onerror=()=>reject(new Error('Изображение повреждено или не поддерживается.'))
    })
    img.src=url
    await loaded
    const width=img.naturalWidth,height=img.naturalHeight
    demand(width&&height&&width*height<=64_000_000,'Размер изображения ограничен 64 мегапикселями.')
    const canvas=document.createElement('canvas'), scale=Math.min(1,1000/Math.max(width,height))
    canvas.width=Math.max(1,Math.round(width*scale))
    canvas.height=Math.max(1,Math.round(height*scale))
    const context=canvas.getContext('2d')
    demand(context,'Нет памяти для подготовки миниатюры.')
    context.drawImage(img,0,0,canvas.width,canvas.height)
    const preview=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.86))
    return {width,height,preview:preview??original}
  }finally{URL.revokeObjectURL(url)}
}

export async function putImage(blob:Blob,expected?:string):Promise<Img>{
  demand(blob instanceof Blob&&blob.size>0&&blob.size<=40*1024**2,'Размер одного изображения ограничен 40 МБ.')
  const mime=await mimeFor(blob)
  const raw=await blob.arrayBuffer()
  const hash=await crypto.subtle.digest('SHA-256',raw)
  const id=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
  demand(!expected||id===expected,'Изображение в архиве повреждено.')
  const storage=await db()
  const old=await storage.get('assets',id)
  if(old)return {id,width:old.width,height:old.height}
  const original=blob.slice(0,blob.size,mime)
  const {width,height,preview}=await thumbnails(original)
  const previewBytes=await preview.arrayBuffer()
  const asset={id,width,height}
  await transaction(['assets','media'],'readwrite',async tx=>{
    await tx.objectStore('media').put({id,data:raw,mime})
    await tx.objectStore('media').put({id:id+':preview',data:previewBytes,mime:preview.type})
    await tx.objectStore('assets').put(asset)
  })
  return asset
}

