import { expect,test,type BrowserContext,type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function open(page:Page){
  await page.goto('/')
  await expect(page.getByRole('heading',{name:'Ваша библиотека',exact:true})).toBeVisible({timeout:25_000})
  expect(await page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true)
}
async function offline(context:BrowserContext){
  if(process.env.FLASHSTUDY_STOP_INSTALLER){
    const url=process.env.FLASHSTUDY_STOP_INSTALLER
    const response=await fetch(url,{method:'POST',body:new URLSearchParams({code:process.env.FLASHSTUDY_STOP_CODE!})})
    expect(response.ok).toBe(true)
    await response.text()
    await expect.poll(async()=>{try{await fetch(url);return true}catch{return false}}).toBe(false)
  }else await context.setOffline(true)
}
async function deck(page:Page,name:string){
  await page.getByRole('button',{name:'Новый набор',exact:true}).first().click()
  const modal=page.getByRole('dialog',{name:'Новый набор'})
  await modal.getByLabel('Название').fill(name)
  await modal.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
}
async function png(page:Page,color:string){
  const data=await page.evaluate(color=>{
    const canvas=document.createElement('canvas')
    canvas.width=1450;canvas.height=850
    const context=canvas.getContext('2d')!
    context.fillStyle=color;context.fillRect(0,0,1450,850)
    context.fillStyle='#242247';context.font='34px sans-serif';context.fillText('Схема · FlashStudy',30,46)
    return canvas.toDataURL('image/png').split(',')[1]
  },color)
  return Buffer.from(data,'base64')
}
async function newCard(page:Page,front:string,back:string,files?:Buffer[],star=false){
  await page.getByRole('button',{name:'Новая карточка',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'Новая карточка'})
  if(front)await modal.getByRole('textbox',{name:'Термин или вопрос'}).fill(front)
  if(back)await modal.getByRole('textbox',{name:'Определение или ответ'}).fill(back)
  if(files){
    await modal.locator('.side-editor').last().locator('input[type=file]').setInputFiles(files.map((file,i)=>({
      mimeType:'image/png',name:'снимок-'+i+'.png',buffer:file,
    })))
    await expect(modal.getByRole('button',{name:'Увеличить изображение'})).toHaveCount(files.length)
  }
  if(star)await modal.getByRole('button',{name:'Поставить звёздочку'}).click()
  await modal.getByRole('button',{name:'Готово'}).click()
  await expect(modal).not.toBeVisible()
}
async function study(page:Page,mode:string,filter='Все карточки'){
  await page.getByRole('button',{name:'Учить',exact:true}).click()
  const start=page.getByRole('dialog',{name:'Начать обучение'})
  await start.getByLabel('Режим').selectOption(mode)
  await start.getByRole('radio',{name:new RegExp(filter)}).check()
  await start.getByRole('button',{name:'Начать',exact:true}).click()
  await expect(page.locator('.study-face')).toBeVisible()
}
async function swipe(page:Page,dx:number){
  const target=page.locator('.study-card')
  const rect=await target.boundingBox()
  if(!rect)throw new Error('Card unavailable')
  const x=rect.x+rect.width/2,y=rect.y+Math.min(50,rect.height/3)
  await target.dispatchEvent('pointerdown',{pointerId:9,isPrimary:true,pointerType:'touch',clientX:x,clientY:y})
  await target.dispatchEvent('pointerup',{pointerId:9,isPrimary:true,pointerType:'touch',clientX:x+dx,clientY:y+2})
}
async function importDialog(page:Page,filename:string,bytes:Buffer){
  await page.getByRole('button',{name:'Импорт',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'Импорт карточек'})
  expect(await modal.getByLabel('Файл для импорта').getAttribute('accept')).toBeNull()
  await modal.getByLabel('Файл для импорта').setInputFiles({mimeType:'application/octet-stream',name:filename,buffer:bytes})
  await modal.getByRole('button',{name:'Предпросмотр'}).click()
  return modal
}
async function download(page:Page){
  const event=page.waitForEvent('download')
  await page.getByRole('link',{name:'Скачать файл'}).click()
  const file=await event
  return readFile((await file.path())!)
}

test('install, reload offline, keep originals, and grade with touch and keyboard',async({page,context})=>{
  const external:string[]=[]
  const origin=new URL(test.info().project.use.baseURL as string).origin
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.protocol.startsWith('http')&&url.origin!==origin){external.push(url.href);return route.abort()}
    return route.continue()
  })
  await open(page)
  if(process.env.FLASHSTUDY_IPAD_SCREENSHOT)await page.screenshot({path:process.env.FLASHSTUDY_IPAD_SCREENSHOT})
  await offline(context)
  await page.reload()
  await expect(page.getByRole('heading',{name:'Ваша библиотека',exact:true})).toBeVisible()
  await deck(page,'Офлайн-биология')
  const front=await png(page,'#dacfff'), back=await png(page,'#cffaf2')
  await newCard(page,'Нейрон','',[front,back],true)
  await newCard(page,'Синапс','Место контакта')
  await newCard(page,'Аксон','Отросток клетки')
  const image=page.locator('.card-row').first().getByRole('button',{name:'Увеличить изображение'}).first()
  await image.click()
  const viewer=page.getByRole('dialog',{name:/Изображение/})
  const original=viewer.getByRole('img',{name:'Оригинал изображения карточки'})
  await expect.poll(()=>original.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(1450)
  const binary=await original.evaluate(async img=>{
    const bytes=await (await fetch((img as HTMLImageElement).src)).arrayBuffer()
    return Array.from(new Uint8Array(bytes))
  })
  expect(Buffer.from(binary).equals(front)).toBe(true)
  await viewer.getByRole('button',{name:'Увеличить масштаб изображения'}).click()
  await expect(viewer.getByRole('button',{name:'125%'})).toBeVisible()
  await viewer.getByRole('button',{name:'На весь экран'}).click()
  await expect(viewer).toHaveClass(/viewer-expanded/)
  await viewer.getByRole('button',{name:'Закрыть'}).click()
  await study(page,'know')
  await swipe(page,-122)
  await expect(page.locator('.study-face')).toContainText('Нейрон')
  await page.getByRole('button',{name:'Перевернуть',exact:true}).click()
  await expect(page.locator('.study-side-label')).toHaveText('Определение')
  await swipe(page,-122)
  await expect(page.locator('.study-face')).toContainText('Синапс')
  await page.getByRole('button',{name:'Перевернуть',exact:true}).click()
  await swipe(page,120)
  await expect(page.locator('.study-face')).toContainText('Аксон')
  await page.getByRole('button',{name:'Перевернуть',exact:true}).click()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('heading',{name:'Обучение завершено'})).toBeVisible()
  await expect(page.getByText('Знаю: 1 · Не знаю: 2',{exact:true})).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button',{name:/Офлайн-биология/}).first()).toBeVisible()
  await page.getByRole('button',{name:/Офлайн-биология/}).first().click()
  await expect(page.locator('.card-row')).toHaveCount(3)
  await expect.poll(()=>page.locator('.card-row').first().locator('img').first().evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(1000)
  await expect(page.locator('.card-row').first().getByRole('button',{name:'Убрать звёздочку'})).toBeVisible()
  expect(external).toEqual([])
})

test('Windows archive and XLSX import, iPad backup and restore, export to Windows',async({page,context})=>{
  const fixtures=process.env.FLASHSTUDY_IPAD_FIXTURES!
  await open(page)
  await offline(context)
  let modal=await importDialog(page,'Windows.flashcards',await readFile(join(fixtures,'windows.flashcards')))
  await expect(modal.getByRole('heading',{name:/Предпросмотр · 2/})).toBeVisible()
  await modal.getByRole('button',{name:'Импортировать',exact:true}).click()
  await expect(modal).toBeHidden()
  await page.getByRole('button',{name:/Набор Windows/}).first().click()
  await expect(page.locator('.card-row')).toHaveCount(2)
  await expect(page.locator('.card-row').first().locator('b')).toHaveText('Нейрон')
  await expect.poll(()=>page.locator('.card-row').first().locator('img').evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await page.getByLabel('Действия набора',{exact:true}).click()
  await page.getByRole('button',{name:'Экспортировать набор'}).click()
  await page.getByRole('button',{name:'Подготовить .flashcards'}).click()
  const share=await download(page)
  expect(share.subarray(0,2).toString()).toBe('PK')
  if(process.env.FLASHSTUDY_IPAD_OUTPUT){
    const {writeFile}=await import('node:fs/promises')
    await writeFile(process.env.FLASHSTUDY_IPAD_OUTPUT,share)
  }
  await page.getByRole('dialog',{name:'Поделиться карточками'}).getByRole('button',{name:'Готово'}).click()
  modal=await importDialog(page,'Учёба.xlsx',await readFile(join(fixtures,'table.xlsx')))
  await expect(modal.getByRole('heading',{name:/Предпросмотр · 2/})).toBeVisible()
  await expect(modal.getByText('Кедр',{exact:true})).toBeVisible()
  await modal.getByRole('button',{name:'Импортировать',exact:true}).click()
  await expect(modal).toBeHidden()
  await study(page,'flip')
  await page.getByRole('button',{name:/Следующая/}).click()
  await expect(page.locator('.study-meter')).toContainText('2 / 4')
  await page.getByRole('button',{name:'В библиотеку'}).click()
  await page.getByRole('button',{name:'Настройки',exact:true}).click()
  await page.getByRole('button',{name:'Подготовить полную копию'}).click()
  const backup=await download(page)
  await page.getByRole('dialog',{name:'Полная резервная копия'}).getByRole('button',{name:'Готово'}).click()
  await deck(page,'Удалится при восстановлении')
  await page.getByRole('button',{name:'Настройки',exact:true}).click()
  const restoreInput=page.locator('.settings input[type=file]')
  expect(await restoreInput.getAttribute('accept')).toBeNull()
  await restoreInput.setInputFiles({name:'Backup.flashcards',mimeType:'application/octet-stream',buffer:backup})
  const restore=page.getByRole('dialog',{name:'Восстановить библиотеку?'})
  await restore.getByRole('button',{name:'Восстановить',exact:true}).click()
  await expect(restore).toBeHidden()
  await page.getByRole('button',{name:'Библиотека',exact:true}).first().click()
  await expect(page.getByRole('button',{name:/Набор Windows/}).first()).toBeVisible()
  await expect(page.getByRole('button',{name:/Удалится при восстановлении/})).toHaveCount(0)
  await page.getByRole('button',{name:/Набор Windows/}).first().click()
  await expect(page.locator('.card-row')).toHaveCount(4)
  await page.getByRole('button',{name:'Учить',exact:true}).click()
  await page.getByRole('dialog',{name:'Начать обучение'}).getByRole('button',{name:'Начать',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Продолжить обучение?'})).toBeVisible()
})

test('large tab-separated import, search, pagination, and corrupted archive',async({page,context})=>{
  test.setTimeout(305_000)
  await open(page)
  await offline(context)
  const bad=await importDialog(page,'bad.flashcards',Buffer.from('bad zip'))
  await expect(bad.getByRole('alert')).toBeVisible()
  await bad.getByRole('button',{name:'Отмена',exact:true}).click()
  const count=Number(process.env.FLASHSTUDY_STRESS_CARDS||6000)
  const rows=Array.from({length:count},(_,i)=>'Термин '+(i+1)+'\tОтвет '+(i+1)).join('\n')
  const modal=await importDialog(page,'Большой.tsv',Buffer.from(rows))
  await expect(modal.getByRole('heading',{name:new RegExp(count+' карточек')})).toBeVisible()
  await modal.getByRole('button',{name:'Импортировать',exact:true}).click()
  const start=Date.now()
  await expect(modal).toBeHidden({timeout:275_000})
  console.log('Import time for '+count+' cards: '+Math.round((Date.now()-start)/100)/10+' s')
  await page.getByRole('button',{name:/Импортированные карточки/}).first().click()
  await expect(page.locator('.card-row')).toHaveCount(24)
  await page.getByRole('button',{name:'Далее',exact:true}).click()
  await expect(page.locator('.card-row').first()).toContainText('Термин 25')
  await page.getByRole('textbox',{name:'Поиск внутри набора'}).fill('Термин '+(count-1))
  await expect(page.locator('.card-row')).toHaveCount(1)
  await expect(page.locator('.card-row').first()).toContainText('Ответ '+(count-1))
})

