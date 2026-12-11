import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, configure, type FileEntry } from '@zip.js/zip.js'
import wasm from '@zip.js/zip.js/dist/zip-module.wasm?url'
import { demand } from './db'

configure({wasmURI:wasm,useWebWorkers:false})
export const MAX_TEXT=64*1024**2
const MAX_ARCHIVE=100*1024**3

export async function readZip<T>(file:Blob,run:(read:(name:string,limit:number)=>Promise<Blob>, entries:string[])=>Promise<T>){
  demand(file.size>0&&file.size<=MAX_ARCHIVE,'Некорректный размер архива.')
  const zip=new ZipReader(new BlobReader(file))
  const files=new Map<string,FileEntry>()
  let total=0, count=0
  try{
    for await(const entry of zip.getEntriesGenerator()){
      const name=entry.filename.replace(/\/$/,'')
      demand(name&&!/[:\\\u0000]/.test(name)&&!name.split('/').some(part=>!part||part==='.'||part==='..'),
        'Архив содержит небезопасный путь.')
      demand(++count<=500_000,'В архиве слишком много файлов.')
      if(entry.directory)continue
      demand(!entry.encrypted&&!files.has(name),'Архив содержит зашифрованные или повторяющиеся файлы.')
      total+=entry.uncompressedSize
      demand(Number.isSafeInteger(total)&&total<=MAX_ARCHIVE,'Архив превышает допустимый размер.')
      files.set(name,entry)
    }
    const read=async(name:string,limit:number)=>{
      const entry=files.get(name)
      demand(entry,'В архиве отсутствует файл '+name+'.')
      demand(entry.uncompressedSize<=limit,'Размер файла в архиве превышает допустимый.')
      const writer=new BlobWriter()
      let written=0
      const inner=writer.writable.getWriter()
      try{
        await entry.getData(new WritableStream<Uint8Array>({
          async write(chunk){
            written+=chunk.byteLength
            demand(written<=limit,'Размер файла в архиве превышает допустимый.')
            await inner.write(chunk)
          },
          close(){return inner.close()},
          abort(reason){return inner.abort(reason)},
        }),{checkSignature:true})
        const result=await writer.getData()
        demand(result.size===entry.uncompressedSize,'Файл в архиве повреждён.')
        return result
      }finally{inner.releaseLock()}
    }
    return await run(read,[...files.keys()])
  } catch(error) {
    if(error instanceof Error && /^(File format|End of|Central directory|Local file header|Invalid signature|Invalid password|Unexpected end|Invalid uncompressed)/i.test(error.message)){
      throw new Error('Файл ZIP повреждён или имеет неподдерживаемый формат.')
    }
    throw error
  }finally{await zip.close()}
}

export function writer(){
  const zip=new ZipWriter(new BlobWriter('application/zip'))
  return {
    async json(name:string,data:unknown){
      const text=JSON.stringify(data)
      demand(new Blob([text]).size<=MAX_TEXT,'Текст архива превышает 64 МБ. Экспортируйте наборы несколькими файлами.')
      await zip.add(name,new TextReader(text),{level:6})
    },
    async image(id:string,data:Blob){await zip.add('images/'+id,new BlobReader(data),{level:0})},
    close:()=>zip.close(),
  }
}

