import { useEffect, useRef, useState } from 'react'
import { Activity, Archive, BarChart3, CalendarDays, CheckCircle2, Clock3, Download, HardDrive, Import, Keyboard, Monitor, RotateCcw, Share, Star, Upload, type LucideIcon } from 'lucide-react'
import { api, formatDate, Html, Loading, message, Modal, scopeFilter, type Library, type Notice, type Prefs, type Scope } from './lib'
import { storageStatus } from './offline'

type Prepared={file:Blob;name:string}

function FileReady({output,onSaved,notice}:{output:Prepared;onSaved:()=>void;notice:Notice}){
  const [url,setUrl]=useState('')
  const file=useRef(new File([output.file],output.name,{type:'application/zip'})).current
  const canShare=!!navigator.canShare?.({files:[file]})
  useEffect(()=>{
    const url=URL.createObjectURL(output.file)
    setUrl(url)
    return ()=>{setTimeout(()=>URL.revokeObjectURL(url),60_000)}
  },[output])
  async function share(){
    try{await navigator.share({files:[file]});onSaved()}
    catch(error){if(!(error instanceof DOMException&&error.name==='AbortError'))notice('Воспользуйтесь кнопкой «Скачать файл».')}
  }
  return <div className="file-ready"><p><strong>{output.name}</strong></p><p className="muted">На iPad выберите «Сохранить в Файлы» и папку «На iPad».</p>
    <div className="actions wrap">
      {canShare&&<button className="button primary" onClick={()=>void share()}><Share size={18}/> Поделиться / Сохранить</button>}
      {url&&<a className={'button '+(canShare?'':'primary')} href={url} download={output.name} onClick={onSaved}><Download size={18}/> Скачать файл</a>}
    </div>
  </div>
}

type Preview={total:number;decks:number;skipped:number;backup?:boolean;unsupported?:boolean;sample:{front:string;back:string;images:number}[]}
export function ImportDialog({lib,deck,folder,notice,onClose,onDone}:{lib:Library;deck?:string;folder?:string;notice:Notice;onClose:()=>void;onDone:()=>void}){
  const [file,setFile]=useState<File|null>(null),[text,setText]=useState(''),[target,setTarget]=useState(deck??'')
  const [separator,setSeparator]=useState(''),[rowSeparator,setRowSeparator]=useState('\\n'),[custom,setCustom]=useState('')
  const [header,setHeader]=useState(false),[name,setName]=useState(''),[duplicate,setDuplicate]=useState('skip')
  const [preview,setPreview]=useState<Preview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [progress,setProgress]=useState<{done:number;total:number}|null>(null)
  useEffect(()=>{setPreview(null);setError('')},[file,text,target,separator,rowSeparator,custom,header])
  async function submit(test:boolean) {
    setBusy(true);setError('');setProgress(null)
    try{
      const data=new FormData()
      data.append('file',file??new File([text],'clipboard.txt',{type:'text/plain'}))
      const escapes=(value:string)=>value.replaceAll('\\n','\n').replaceAll('\\t','\t')
      data.append('options',JSON.stringify({preview:test,separator:escapes(separator==='custom'?custom:separator),
        rowSeparator:escapes(rowSeparator),header,target:target||null,folder:folder||null,duplicate,name:name.trim()}))
      if(test) setPreview(await api<Preview>('/import',data))
      else {
        const result=await api<{imported:number;updated:number;skipped:number}>('/import',data,undefined,setProgress)
        notice('Добавлено: '+result.imported+' · Обновлено: '+result.updated+' · Пропущено: '+result.skipped)
        onDone();onClose()
      }
    } catch(e){setError(message(e))} finally {setBusy(false);setProgress(null)}
  }
  return <Modal title="Импорт карточек" onClose={()=>{if(!busy)onClose()}} wide>
    <div className="dialog-content form-stack">
      <label className="file-drop"><Upload size={23}/><span><strong>{file?.name??'Выбрать файл'}</strong><small>TXT, CSV, TSV, XLSX, JSON, .flashcards</small></span>
        {/* iOS can disable custom extensions in Files when accept is set. The importer validates the selected file. */}
        <input type="file" aria-label="Файл для импорта" disabled={busy} onChange={e=>setFile(e.currentTarget.files?.[0]??null)}/></label>
      {file?<button className="button ghost self-start" disabled={busy} onClick={()=>setFile(null)}>Вставить текст вместо файла</button>:
        <label>Текст из таблицы или Quizlet<textarea rows={4} value={text} onChange={e=>setText(e.target.value)} placeholder="Вставьте два столбца или строки с терминами и определениями" disabled={busy}/></label>}
      {(!file||/\.(txt|csv|tsv)$/i.test(file.name))&&<div className="form-grid">
        <label>Между термином и определением<select disabled={busy} value={separator} onChange={e=>setSeparator(e.target.value)}>
          <option value="">Автоматически</option><option value={'\\t'}>Табуляция</option><option value=";">Точка с запятой</option><option value=",">Запятая</option><option value="custom">Свой разделитель</option></select></label>
        <label>Между карточками<input disabled={busy} value={rowSeparator} onChange={e=>setRowSeparator(e.target.value)} placeholder="\n — новая строка"/></label>
        {separator==='custom'&&<label>Свой разделитель<input disabled={busy} value={custom} onChange={e=>setCustom(e.target.value)}/></label>}
      </div>}
      {(!file||/\.(txt|csv|tsv|xlsx)$/i.test(file.name))&&<label className="check"><input type="checkbox" checked={header} disabled={busy} onChange={e=>setHeader(e.target.checked)}/> Первая строка содержит заголовки</label>}
      <div className="form-grid">
        <label>Добавить в<select disabled={busy} value={target} onChange={e=>setTarget(e.target.value)}><option value="">Новые наборы</option>{lib.decks.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Если термин уже есть<select disabled={busy} value={duplicate} onChange={e=>setDuplicate(e.target.value)}>
          <option value="skip">Пропустить</option><option value="copy">Создать копию</option><option value="update">Обновить существующую карточку</option></select></label>
        {!target&&<label>Название одного нового набора<input disabled={busy} value={name} onChange={e=>setName(e.target.value)} placeholder="Использовать название из файла" maxLength={240}/></label>}
      </div>
      {preview?.backup?<p>{preview.unsupported?'Это полная резервная копия Windows. Для переноса на iPad экспортируйте наборы через «Поделиться карточками» в версии Windows.':'Это полная резервная копия iPad. Откройте «Настройки → Восстановить из копии».'}</p>:preview&&<section className="import-preview">
        <h3>Предпросмотр · {preview.total} карточек из {preview.decks} наборов</h3>
        {preview.skipped>0&&<p className="muted">Строк с незаполненной стороной: {preview.skipped}</p>}
        {preview.sample.map((c,i)=><div className="preview-row" key={i}><Html html={c.front||'—'}/><Html html={c.back||'—'}/>{c.images>0&&<span className="muted">Изображений: {c.images}</span>}</div>)}
      </section>}
      {error&&<p className="danger-text" role="alert">{error}</p>}
      {progress&&<div className="form-stack">
        <p role="status">Запись карточек · {progress.done} / {progress.total}</p>
        <progress aria-label="Ход импорта" value={progress.done} max={Math.max(1,progress.total)}/>
      </div>}
    </div>
    <footer className="dialog-foot"><button className="button ghost push" disabled={busy} onClick={onClose}>Отмена</button>
      <button className="button" disabled={busy||(!file&&!text.trim())} onClick={()=>void submit(true)}>{busy?'Обработка…':'Предпросмотр'}</button>
      <button className="button primary" disabled={busy||!preview||!!preview.backup} onClick={()=>void submit(false)}>Импортировать</button></footer>
  </Modal>
}

export type ExportConfig={scope:Scope; label:string;ids?:string[]}
export function ExportDialog({config,onClose,notice}:{config:ExportConfig;onClose:()=>void;notice:Notice}){
  const [stars,setStars]=useState(false),[filter,setFilter]=useState(''),[busy,setBusy]=useState(false)
  const [output,setOutput]=useState<Prepared|null>(null),[error,setError]=useState('')
  async function run(){
    setBusy(true);setError('')
    try{setOutput(await api<Prepared>('/export',{...scopeFilter(config.scope,filter),ids:config.ids,stars}))}
    catch(e){setError(message(e))}finally{setBusy(false)}
  }
  return <Modal title="Поделиться карточками" onClose={()=>{if(!busy)onClose()}}>
    <div className="dialog-content form-stack"><p className="muted">{config.label}</p>
      {output?<FileReady output={output} notice={notice} onSaved={()=>{}}/>:<>
      <label>Какие карточки<select value={filter} onChange={e=>setFilter(e.target.value)} disabled={busy}>
        <option value="">Все карточки</option><option value="star">Избранные</option><option value="plain">Неизбранные</option></select></label>
      <label className="check"><input type="checkbox" checked={stars} onChange={e=>setStars(e.target.checked)} disabled={busy}/> Включить звёздочки</label>
      <p className="muted">Файл .flashcards сохранит текст, форматирование, изображения и порядок. Личный прогресс остаётся в вашей библиотеке.</p>
      </>}
      {error&&<p className="danger-text" role="alert">{error}</p>}
    </div>
    <footer className="dialog-foot"><button className="button ghost push" onClick={onClose} disabled={busy}>{output?'Готово':'Отмена'}</button>
      {!output&&<button className="button primary" disabled={busy} onClick={()=>void run()}><Download size={18}/>{busy?'Подготовка…':'Подготовить .flashcards'}</button>}</footer>
  </Modal>
}

type StatsData={total:number;studied:number;stars:number;correct:number;wrong:number;seconds:number;today:number;
  days:{day:string;cards:number;seconds:number;attempts:number;correct:number;wrong:number}[];
  hard:{id:string;front_text:string;back_text:string;name:string;wrong:number;correct:number;deck:string}[]}
const units=(seconds:number)=>seconds<60?Math.round(seconds)+' с':seconds<3600?Math.round(seconds/60)+' мин':Math.floor(seconds/3600)+' ч '+Math.floor(seconds%3600/60)+' мин'
export function Stats({lib,notice,onDeck}:{lib:Library;notice:Notice;onDeck:(id:string)=>void}){
  const [data,setData]=useState<StatsData|null>(null),[tab,setTab]=useState('cards')
  useEffect(()=>{api<StatsData>('/stats').then(setData).catch(e=>notice(message(e)))},[lib])
  if(!data)return <Loading/>
  const percent=data.total?Math.round(data.studied/data.total*100):0
  const metrics:[string,string|number,LucideIcon][]=[['Всего карточек',data.total,Archive],['Изучено',data.studied,CheckCircle2],
    ['Не изучено',data.total-data.studied,BarChart3],['Избранные',data.stars,Star],['Пройдено',percent+'%',Activity],
    ['Знаю',data.correct,CheckCircle2],['Не знаю',data.wrong,RotateCcw],['Время обучения',units(data.seconds),Clock3],['Изучено сегодня',data.today,CalendarDays]]
  const history=Array.from({length:14},(_,i)=>{
    const date=new Date();date.setDate(date.getDate()+i-13)
    const key=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
    const row=data.days.find(d=>d.day===key)
    return {key,label:date.toLocaleDateString('ru-RU',{day:'numeric',month:'numeric'}),value:tab==='seconds'?Math.round((row?.seconds??0)/60):row?.cards??0}
  })
  const max=Math.max(1,...history.map(d=>d.value))
  return <div className="page-content"><div className="page-head"><div><h1>Статистика</h1><p>Общий прогресс и история занятий</p></div></div>
    <div className="stats-grid">{metrics.map(([label,value,Icon])=><div className="metric" key={label}><Icon size={20}/><span>{label}</span><strong>{value}</strong></div>)}</div>
    <section className="panel stats-section"><div className="section-head"><h2>Активность за 14 дней</h2><select aria-label="Показатель графика" value={tab} onChange={e=>setTab(e.target.value)}><option value="cards">Карточки</option><option value="seconds">Минуты</option></select></div>
      <div className="chart" role="list" aria-label="График активности">{history.map(d=><div className="chart-col" role="listitem" key={d.key} aria-label={d.label+': '+d.value} title={d.label+' · '+d.value}>
        <div className="chart-bar" style={{height:Math.max(3,110*d.value/max)+'px'}}/><small>{d.label}</small></div>)}</div>
    </section>
    <section className="panel stats-section"><h2>Прогресс по наборам</h2>{!lib.decks.length&&<p className="muted">Создайте первый набор, чтобы отслеживать прогресс.</p>}
      {lib.decks.map(d=><button className="stat-deck" key={d.id} onClick={()=>onDeck(d.id)}><span>{d.name}</span><progress max={Math.max(d.total,1)} value={d.studied}/><span>{d.studied} / {d.total}</span></button>)}</section>
    <section className="panel stats-section"><h2>Сложные карточки</h2>{!data.hard.length&&<p className="muted">Здесь появятся карточки с ответами «Не знаю».</p>}
      {data.hard.map(c=><button className="stat-deck" key={c.id} onClick={()=>onDeck(c.deck)}><span>{c.front_text||c.back_text||'Карточка с изображением'}<small>{c.name}</small></span><span>«Не знаю»: {c.wrong}</span></button>)}</section>
    <section className="panel stats-section"><h2>История по дням</h2>{!data.days.length?<p className="muted">История пока пуста.</p>:
      <div className="table-scroll"><table><thead><tr>{['Дата','Карточки','Попытки','Знаю','Не знаю','Время'].map(x=><th key={x}>{x}</th>)}</tr></thead>
        <tbody>{data.days.map(d=><tr key={d.day}><td>{d.day.split('-').reverse().join('.')}</td><td>{d.cards}</td><td>{d.attempts}</td><td>{d.correct}</td><td>{d.wrong}</td><td>{units(d.seconds)}</td></tr>)}</tbody></table></div>}</section>
  </div>
}

const keyLabels:Record<string,string>={flip:'Перевернуть карточку',next:'Следующая карточка',prev:'Предыдущая карточка',star:'Поставить / снять звёздочку',wrong:'Не знаю',right:'Знаю',full:'Полноэкранный режим'}
function keyName(code:string){return ({Space:'Пробел',ArrowRight:'→',ArrowLeft:'←',ArrowUp:'↑',ArrowDown:'↓'} as Record<string,string>)[code]??code.replace(/^(Key|Digit)/,'')}

export function Settings({lib,notice,onDone,onImport}:{lib:Library;notice:Notice;onDone:()=>void;onImport:()=>void}){
  const [prefs,setPrefs]=useState(lib.settings),[intervals,setIntervals]=useState(lib.settings.intervals.join(', '))
  const [busy,setBusy]=useState(false),[capture,setCapture]=useState(''),[restore,setRestore]=useState<File|null>(null)
  const [verified,setVerified]=useState(false),[error,setError]=useState('')
  const [localStorage,setLocalStorage]=useState<{persistent:boolean;usage:number;quota:number}|null>(null)
  const [output,setOutput]=useState<Prepared|null>(null)
  const uploadRef=useRef<HTMLInputElement>(null)
  function change<K extends keyof Prefs>(key:K,value:Prefs[K]){setPrefs(n=>({...n,[key]:value}))}
  useEffect(()=>{setPrefs(lib.settings);setIntervals(lib.settings.intervals.join(', '))},[lib.settings])
  useEffect(()=>{void storageStatus().then(setLocalStorage)},[])
  async function run(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn()}catch(e){setError(message(e))}finally{setBusy(false)}}
  async function save(){
    await api('/settings',{...prefs,intervals:intervals.split(/[,;]+/).map(x=>Number(x.trim()))})
    notice('Настройки сохранены.');onDone()
  }
  async function check(file:File){
    const data=new FormData()
    data.append('file',file);data.append('options',JSON.stringify({preview:true}))
    const result=await api<Preview>('/import',data)
    if(result.unsupported){notice('Эта резервная копия создана в Windows. Для импорта на iPad используйте обычный экспорт наборов из Windows.');return}
    if(!result.backup){notice('Это файл с карточками. Используйте обычный импорт.');return}
    setRestore(file);setVerified(true)
  }
  async function restoreNow(){
    if(!restore||!verified)return
    const data=new FormData();data.append('file',restore)
    await api('/restore',data)
    setRestore(null);setVerified(false);notice('Библиотека восстановлена.');onDone()
  }
  function backupSaved(){void api('/backup-done',{}).then(onDone).catch(error=>notice(message(error)))}

  return <div className="page-content settings"><div className="page-head"><div><h1>Настройки</h1><p>Оформление, обучение и локальные данные</p></div>
    <button className="button primary" disabled={busy} onClick={()=>void run(save)}>Сохранить настройки</button></div>
    <section className="panel settings-section"><h2><Monitor size={21}/> Оформление</h2><div className="form-grid">
      <label>Тема<select aria-label="Тема" value={prefs.theme} onChange={e=>change('theme',e.target.value)}><option value="system">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select></label>
      <label>Размер шрифта, пиксели<input type="number" min="13" max="24" value={prefs.font} onChange={e=>change('font',+e.target.value)}/></label>
      <label>Размер карточек<select value={prefs.cardSize} onChange={e=>change('cardSize',e.target.value)}><option value="normal">Обычный</option><option value="large">Большой</option><option value="wide">На всю ширину</option></select></label>
      <label>Длительность анимации, мс<input type="number" min="0" max="1000" value={prefs.animation} onChange={e=>change('animation',+e.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={!prefs.animation} onChange={e=>change('animation',e.target.checked?0:280)}/> Отключить анимацию</label>
    </div></section>
    <section className="panel settings-section"><h2><Activity size={21}/> Обучение</h2><div className="form-grid">
      <label>Первая сторона<select value={prefs.direction} onChange={e=>change('direction',e.target.value)}><option value="front">Термин</option><option value="back">Определение</option><option value="random">Случайная сторона</option></select></label>
      <label>Интервалы повторения в днях<input value={intervals} onChange={e=>setIntervals(e.target.value)} placeholder="1, 3, 7, 14, 30, 60"/></label>
      <label className="check"><input type="checkbox" checked={prefs.shuffle} onChange={e=>change('shuffle',e.target.checked)}/> Перемешивать по умолчанию</label>
    </div></section>
    <section className="panel settings-section"><h2><Keyboard size={21}/> Горячие клавиши</h2>
      <p className="muted">Нажмите на клавишу справа, затем нажмите новую клавишу. Настройка использует положение клавиши на клавиатуре.</p>
      <div className="hotkey-grid">{Object.entries(keyLabels).map(([id,label])=><div className="hotkey-row" key={id}><span>{label}</span>
        <button className={'button keycap '+(capture===id?'selected':'')} onClick={()=>setCapture(id)} onBlur={()=>setCapture('')} onKeyDown={e=>{
          if(capture!==id||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||['ShiftLeft','ShiftRight','AltLeft','AltRight','ControlLeft','ControlRight','MetaLeft','MetaRight'].includes(e.code))return
          e.preventDefault();e.stopPropagation();if(e.code!=='Escape')change('keys',{...prefs.keys,[id]:e.code});setCapture('')
        }}>{capture===id?'Нажмите клавишу…':keyName(prefs.keys[id])}</button></div>)}
        <div className="hotkey-row"><span>Закрыть окно / выйти из полноэкранного режима</span><kbd>Esc</kbd></div>
        <div className="hotkey-row"><span>Вставить изображение</span><kbd>Ctrl / Cmd + V</kbd></div></div>
    </section>
    <section className="panel settings-section"><h2><HardDrive size={21}/> Данные и резервные копии</h2>
      <p className="muted">Карточки, фотографии и история хранятся на этом устройстве. Сохраняйте копии в «Файлы → На iPad».</p>
      {localStorage&&<p className="muted">Использовано {(localStorage.usage/1024**2).toLocaleString('ru-RU',{maximumFractionDigits:1})} МБ. {localStorage.persistent?'Постоянное хранилище включено.':'Хранилище управляется iPadOS.'}</p>}
      {localStorage&&!localStorage.persistent&&<button className="button self-start" disabled={busy} onClick={()=>void run(async()=>{
        const status=await storageStatus(true);setLocalStorage(status)
        if(!status.persistent)notice('Система пока не предоставила постоянное хранилище. Сохраните копию в «Файлы».')
      })}>Запросить постоянное хранилище</button>}
      <div className="form-grid">
        <label>Напоминать о копии каждые N дней<input type="number" min="0" max="365" value={prefs.backupEvery} onChange={e=>change('backupEvery',+e.target.value)}/><small>0 отключает напоминания.</small></label>
        <p className="muted">{lib.lastBackup?'Последний экспорт '+formatDate(lib.lastBackup):'Резервная копия ещё не экспортирована.'}</p>
      </div>
      <div className="actions wrap">
        <button className="button icon-label" disabled={busy} onClick={()=>void run(async()=>setOutput(await api<Prepared>('/export',{backup:true})))}><Download size={18}/> Подготовить полную копию</button>
        <button className="button icon-label" disabled={busy} onClick={()=>uploadRef.current?.click()}><Upload size={18}/> Восстановить из копии</button>
        <button className="button icon-label" disabled={busy} onClick={onImport}><Import size={18}/> Импортировать карточки</button>
      </div>
      <input hidden ref={uploadRef} type="file" onChange={e=>{const file=e.target.files?.[0];if(file)void run(()=>check(file));e.target.value=''}}/>
      {error&&!restore&&<p className="danger-text" role="alert">{error}</p>}
    </section>
    <section className="panel settings-section"><h2>Сброс настроек</h2><button className="button self-start danger-text" disabled={busy} onClick={()=>{if(window.confirm('Вернуть настройки FlashStudy по умолчанию?'))void run(async()=>{await api('/settings',{reset:true});onDone();notice('Настройки сброшены.')})}}>Сбросить настройки</button></section>
    <small className="muted">FlashStudy для iPad {lib.version}</small>
    {output&&<Modal title="Полная резервная копия" onClose={()=>setOutput(null)}>
      <div className="dialog-content"><FileReady output={output} onSaved={backupSaved} notice={notice}/></div>
      <footer className="dialog-foot"><button className="button ghost push" onClick={()=>setOutput(null)}>Готово</button></footer>
    </Modal>}
    {restore&&<Modal title="Восстановить библиотеку?" onClose={()=>{if(!busy)setRestore(null)}}>
      <div className="dialog-content"><p>Копия «{restore.name}» заменит карточки, папки, историю и настройки. Если нужна текущая библиотека, сначала отмените восстановление и сохраните её копию.</p>
        {error&&<p className="danger-text" role="alert">{error}</p>}
      </div>
      <footer className="dialog-foot"><button className="button push" disabled={busy} onClick={()=>setRestore(null)}>Отмена</button><button className="button danger" disabled={busy} onClick={()=>void run(restoreNow)}>{busy?'Проверка и восстановление…':'Восстановить'}</button></footer>
    </Modal>}
  </div>
}

