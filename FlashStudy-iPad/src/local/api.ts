import type { Scope } from '../lib'
import { demand, now, db, VERSION } from './db'
import { bulk, getCard, library, listCards, openDeck, putCard, putDeck, putFolder, readSession, remove, reorder, resetStats,
  savePrefs, saveSession, statistics, study } from './library'
import { exportFile, importFile, restoreFile, type ImportProgress } from './exchange'
import { putImage } from './media'

function upload(body?:object){
  demand(body instanceof FormData,'Выберите файл.')
  const file=body.get('file')
  demand(file instanceof File,'Выберите файл.')
  return {file,options:JSON.parse(String(body.get('options')??'{}'))}
}
async function run(path:string,body?:object,method?:string,progress?:ImportProgress):Promise<unknown>{
  const data=body??{}
  switch(path){
    case '/library': return {...await library(),version:VERSION}
    case '/folder':return putFolder(data as Parameters<typeof putFolder>[0])
    case '/deck':return putDeck(data)
    case '/remove':return remove(data as Parameters<typeof remove>[0])
    case '/open':return openDeck((data as {id:string}).id)
    case '/cards':return listCards(data)
    case '/card':return putCard(data as Record<string,unknown>)
    case '/bulk':return bulk(data as Parameters<typeof bulk>[0])
    case '/order':return reorder(data as Parameters<typeof reorder>[0])
    case '/image':return putImage(upload(body).file)
    case '/study':return study(data as Scope)
    case '/stats':return statistics()
    case '/stats/reset':return resetStats((data as {id:string}).id)
    case '/settings':return savePrefs(data)
    case '/import':{const {file,options}=upload(body);return importFile(file,options,progress)}
    case '/export':return exportFile(data)
    case '/restore':return restoreFile(upload(body).file)
    case '/backup-done':return (await db()).put('prefs',{id:'lastBackup',value:now()})
    default:{
      if(path.startsWith('/card/'))return getCard(path.slice(6))
      if(path.startsWith('/session/')){
        const key=path.slice(9)
        return method==='PUT'?saveSession(key,data as Parameters<typeof saveSession>[1]):readSession(key)
      }
      throw new Error('Операция недоступна.')
    }
  }
}

export async function localApi<T=unknown>(path:string,body?:object,method?:string,progress?:ImportProgress):Promise<T>{
  return await run(path,body,method,progress) as T
}

