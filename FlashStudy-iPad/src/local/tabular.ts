import { demand } from './db'
import { MAX_TEXT, readZip } from './zip'

export type ImportOptions={preview?:boolean;separator?:string;rowSeparator?:string;header?:boolean;target?:string|null;folder?:string|null;duplicate?:string;name?:string}
export function htmlText(value:unknown){
  return String(value??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!)).replace(/\r\n?|\n/g,'<br>')
}

function parseSeparated(text:string,sep:string,rowSep:string){
  const rows:string[][]=[]
  let row:string[]=[], cell='', quoted=false
  for(let i=0;i<text.length;){
    const c=text[i]
    if(c==='"'&&(quoted||!cell)){
      if(quoted&&text[i+1]==='"'){cell+='"';i+=2}
      else{quoted=!quoted;i++}
    }else if(!quoted&&text.startsWith(rowSep,i)){
      row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';i+=rowSep.length
    }else if(!quoted&&text.startsWith(sep,i)){
      row.push(cell);cell='';i+=sep.length
    }else{cell+=c;i++}
  }
  demand(!quoted,'Строка таблицы содержит незакрытые кавычки.')
  if(row.length||cell)rows.push([...row,cell.replace(/\r$/,'')])
  return rows
}

function dataXml(text:string){
  const doc=new DOMParser().parseFromString(text,'application/xml')
  demand(!doc.getElementsByTagNameNS('*','parsererror').length,'Таблица XLSX повреждена.')
  return doc
}
function xmlTags(root:Document|Element,tag:string){return [...root.getElementsByTagNameNS('*',tag)]}
function xmlText(root:Element|undefined){return root?xmlTags(root,'t').map(node=>node.textContent??'').join(''):''}

async function spreadsheet(file:File){
  return readZip(file,async(read,entries)=>{
    const xml=async(name:string)=>dataXml(await (await read(name,MAX_TEXT)).text())
    const workbook=await xml('xl/workbook.xml')
    const sheets=xmlTags(workbook,'sheet')
    demand(sheets.length,'В книге Excel нет листов.')
    const index=Number(xmlTags(workbook,'workbookView')[0]?.getAttribute('activeTab')??0)
    const sheet=sheets[index]??sheets[0]
    const id=sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')??sheet.getAttribute('r:id')
    const rels=xmlTags(await xml('xl/_rels/workbook.xml.rels'),'Relationship')
    const target=rels.find(rel=>rel.getAttribute('Id')===id)?.getAttribute('Target')
    demand(target&&/^\/?(?:xl\/)?worksheets\/[^/:\\]+\.xml$/i.test(target),'Не удалось прочитать активный лист Excel.')
    const sheetPath=target.replace(/^\//,'').startsWith('xl/')?target.replace(/^\//,''):'xl/'+target
    const shared=entries.includes('xl/sharedStrings.xml')?xmlTags(await xml('xl/sharedStrings.xml'),'si').map(xmlText):[]
    return xmlTags(await xml(sheetPath),'row').map(row=>{
      const result=['','']
      let j=0
      for(const cell of xmlTags(row,'c')){
        const coordinate=cell.getAttribute('r')
        const column=coordinate?.match(/^[A-Z]+/i)?.[0].toUpperCase()
        const index=column?(column==='A'?0:column==='B'?1:2):j
        j++
        if(index>1)continue
        const value=xmlTags(cell,'v')[0]?.textContent??''
        const type=cell.getAttribute('t')
        result[index]=type==='s'?shared[Number(value)]??'':type==='inlineStr'?xmlText(cell):type==='b'?(value==='1'?'ИСТИНА':'ЛОЖЬ'):value
      }
      return result
    })
  })
}

async function decode(file:File){
  demand(file.size<=MAX_TEXT,'Текстовый файл или таблица превышает 64 МБ.')
  const bytes=new Uint8Array(await file.arrayBuffer())
  const utf16=(bytes[0]===255&&bytes[1]===254)?'utf-16le':(bytes[0]===254&&bytes[1]===255)?'utf-16be':null
  try{return new TextDecoder(utf16??'utf-8',{fatal:true}).decode(bytes)}
  catch{return new TextDecoder('windows-1251').decode(bytes)}
}

export async function loadTable(file:File,extension:string,config:ImportOptions){
  demand(['txt','tsv','csv','xlsx','json'].includes(extension),'Поддерживаются TXT, CSV, TSV, XLSX, JSON и .flashcards.')
  demand(file.size<=MAX_TEXT,'Текстовый файл или таблица превышает 64 МБ.')
  if(extension==='json'){
    try{return {data:JSON.parse(await decode(file)),skipped:0}}
    catch{throw new Error('Файл JSON повреждён или содержит неверный синтаксис.')}
  }
  const rowSep=config.rowSeparator||'\n'
  demand(rowSep.length<=80&&(config.separator?.length??0)<=80,'Разделитель должен содержать не более 80 символов.')
  let rows:string[][]
  if(extension==='xlsx')rows=await spreadsheet(file)
  else {
    const text=await decode(file)
    const candidates=[',',';','\t']
    let sep=config.separator
    if(!sep&&extension==='csv'){
      const header=text.split(rowSep,1)[0].replace(/"(?:[^"]|"")*"/g,'')
      sep=candidates.sort((a,b)=>header.split(b).length-header.split(a).length)[0]
    }
    rows=parseSeparated(text,sep||'\t',rowSep)
  }
  if(config.header)rows=rows.slice(1)
  let skipped=0
  const cards=[]
  for(const [front,back,...rest] of rows){
    if(front?.trim()&&back?.trim())cards.push({front:htmlText(front),back:htmlText(back)})
    else if(front?.trim()||back?.trim()||rest.some(cell=>cell.trim()))skipped++
  }
  demand(cards.length,'Нет строк с заполненными термином и определением. Проверьте разделители.')
  return {data:cards,skipped}
}

