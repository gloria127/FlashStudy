import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const token=String(Date.now()).slice(-8)
const deck='Биология '+token

async function newDeck(page:Page,name:string){
  await page.getByRole('button',{name:'Новый набор',exact:true}).first().click()
  const modal=page.getByRole('dialog',{name:'Новый набор'})
  await modal.getByLabel('Название').fill(name)
  await modal.getByLabel('Описание').fill('Карточки из учебника')
  await modal.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
}

async function newCard(page:Page,front:string,back:string,starred=false){
  await page.getByRole('button',{name:'Новая карточка',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'Новая карточка'})
  await modal.getByRole('textbox',{name:'Термин или вопрос'}).fill(front)
  await modal.getByRole('textbox',{name:'Определение или ответ'}).fill(back)
  if(starred)await modal.getByRole('button',{name:'Поставить звёздочку'}).click()
  await modal.getByRole('button',{name:'Готово'}).click()
  await expect(modal).not.toBeVisible()
}

async function pastePng(page:Page,color:string){
  await page.evaluate(async color=>{
    const canvas=document.createElement('canvas')
    canvas.width=760;canvas.height=380
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle=color;ctx.fillRect(0,0,760,380)
    ctx.fillStyle='#192644';ctx.font='20px sans-serif';ctx.fillText('FlashStudy — скриншот учебника',30,50)
    const png=await new Promise<Blob>(resolve=>canvas.toBlob(blob=>resolve(blob!), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({'image/png':png})])
  },color)
  await page.keyboard.press('Control+v')
}
async function study(page:Page, filter:string, mode:string){
  await page.getByRole('button',{name:'Учить',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'Начать обучение'})
  await modal.getByLabel('Режим').selectOption(mode)
  await modal.getByRole('radio',{name:new RegExp(filter)}).check()
  await modal.getByRole('button',{name:'Начать',exact:true}).click()
}
async function blurred(page:Page){
  await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur()})
}

test('Windows browser workflow, clipboard, images, study, archive and local-only resources',async({page,context})=>{
  const external:string[]=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.protocol.startsWith('http')&&url.hostname!=='127.0.0.1'){external.push(url.href);return route.abort()}
    return route.continue()
  })
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('/')
  await expect(page.getByRole('heading',{name:'Ваша библиотека'})).toBeVisible()
  if(process.env.FLASHSTUDY_SHOT)await page.screenshot({path:process.env.FLASHSTUDY_SHOT,fullPage:true})
  await newDeck(page,deck)
  await newCard(page,'Нейрон','Клетка нервной системы',true)
  await newCard(page,'Синапс','Место контакта')
  await page.getByRole('button',{name:'Новая карточка',exact:true}).click()
  const editor=page.getByRole('dialog',{name:'Новая карточка'})
  const front=editor.getByRole('textbox',{name:'Термин или вопрос'})
  const back=editor.getByRole('textbox',{name:'Определение или ответ'})
  await front.focus();await pastePng(page,'#edf1ff')
  await expect(editor.getByRole('button',{name:'Увеличить изображение'})).toHaveCount(1)
  await back.focus();await pastePng(page,'#ccffec')
  await expect(editor.getByRole('button',{name:'Увеличить изображение'})).toHaveCount(2)
  await back.focus();await pastePng(page,'#fff6bb')
  await expect(editor.getByRole('button',{name:'Увеличить изображение'})).toHaveCount(3)
  await back.press('KeyS')
  await expect(editor.getByRole('button',{name:'Поставить звёздочку'})).toBeVisible()
  await back.press('Backspace')
  await editor.getByRole('button',{name:'Обрезать или повернуть'}).last().click()
  const crop=page.getByRole('dialog',{name:'Обрезка и поворот'})
  await crop.getByRole('button',{name:'Повернуть вправо'}).click()
  await crop.getByRole('spinbutton',{name:'Справа'}).fill('85')
  await crop.getByRole('button',{name:'Применить'}).click()
  await expect(crop).not.toBeVisible()
  await expect(editor.getByRole('status')).toHaveText('Сохранено')
  await editor.getByRole('button',{name:'Готово'}).click()
  await expect(page.locator('.card-row')).toHaveCount(3)
  await expect(page.locator('.card-row').last().locator('.rich')).toHaveCount(0)

  const image=page.locator('.card-row').last().getByRole('button',{name:'Увеличить изображение'}).last()
  await image.click()
  const viewer=page.getByRole('dialog',{name:/Изображение/})
  await expect(viewer.locator('img')).toBeVisible()
  await viewer.getByRole('button',{name:'Увеличить масштаб изображения'}).click()
  await expect(viewer.getByRole('button',{name:'125%'})).toBeVisible()
  await viewer.locator('.viewer-stage').hover();await page.mouse.wheel(0,-110)
  await expect(viewer.getByRole('button',{name:'148%'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).not.toBeVisible()

  await study(page,'Избранные','flip')
  await expect(page.locator('.study-face')).toContainText('Нейрон')
  await blurred(page);await page.keyboard.press('KeyS')
  await expect(page.locator('.study-tools').getByRole('button',{name:'Поставить звёздочку'})).toBeVisible()
  await expect(page.locator('.study-face')).toContainText('Нейрон')
  await page.keyboard.press('Space')
  await expect(page.locator('.study-face')).toContainText('Клетка нервной системы')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('heading',{name:'Обучение завершено'})).toBeVisible()
  await page.getByRole('button',{name:'В библиотеку'}).click()

  await study(page,'Неизбранные','know')
  await expect(page.locator('.study-face')).toContainText('Нейрон')
  await blurred(page);await page.keyboard.press('Space')
  await page.keyboard.press('Digit1')
  await expect(page.locator('.study-face')).toContainText('Синапс')
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.study-face')).toContainText('Нейрон')
  await page.getByRole('button',{name:'Перевернуть',exact:true}).click()
  await page.getByRole('button',{name:'В библиотеку'}).click()
  await study(page,'Неизбранные','know')
  await expect(page.getByRole('heading',{name:'Продолжить обучение?'})).toBeVisible()
  await page.getByRole('button',{name:'Продолжить',exact:true}).click()
  await expect(page.locator('.study-face')).toContainText('Клетка нервной системы')
  await page.getByRole('button',{name:'В библиотеку'}).click()
  await study(page,'Все карточки','flip')
  await page.getByRole('button',{name:'Перемешать карточки'}).click()
  await expect(page.getByRole('button',{name:'Восстановить порядок'})).toBeVisible()
  await page.getByRole('button',{name:'Восстановить порядок'}).click()
  await page.getByRole('button',{name:'В библиотеку'}).click()

  await page.getByLabel('Действия набора',{exact:true}).click()
  await page.getByRole('button',{name:'Экспортировать набор'}).click()
  const pending=page.waitForEvent('download')
  await page.getByRole('button',{name:'Скачать .flashcards'}).click()
  const archive=await pending
  const path=await archive.path()
  expect((await readFile(path!)).subarray(0,2).toString()).toBe('PK')
  await page.getByRole('button',{name:'Импорт',exact:true}).click()
  const importer=page.getByRole('dialog',{name:'Импорт карточек'})
  await importer.getByLabel('Файл для импорта').setInputFiles({name:'set.flashcards',mimeType:'application/zip',buffer:await readFile(path!)})
  await importer.getByRole('button',{name:'Предпросмотр'}).click()
  await expect(importer.getByText('Предпросмотр · 3 карточек из 1 наборов')).toBeVisible()
  await importer.getByRole('button',{name:'Импортировать',exact:true}).click()
  await expect(importer).not.toBeVisible()
  await page.getByRole('button',{name:'Статистика',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Активность за 14 дней'})).toBeVisible()
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('folders and responsive navigation',async({page})=>{
  await page.setViewportSize({width:540,height:830})
  await page.goto('/')
  await page.getByRole('button',{name:'Создать папку',exact:true}).click()
  await page.getByLabel('Название').fill('Университет '+token)
  await page.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Университет '+token})).toBeVisible()
  await page.getByRole('button',{name:'Вложенная папка'}).click()
  await page.getByLabel('Название').fill('Семестр')
  await page.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Семестр',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Открыть меню'}).click()
  await page.getByRole('button',{name:'Настройки',exact:true}).click()
  await page.getByLabel('Тема',{exact:true}).selectOption('dark')
  await page.getByRole('button',{name:'Сохранить настройки'}).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(540)
})


test('file input, file drop, card ordering and configurable study controls',async({page})=>{
  await page.goto('/')
  await newDeck(page,'Практикум '+token)
  await newCard(page,'Первая','Первый ответ')
  await newCard(page,'Вторая','Второй ответ')
  const rows=page.locator('.card-row')
  await rows.first().getByRole('button',{name:'Перетащить карточку'}).dragTo(rows.nth(1))
  await expect(rows.first()).toContainText('Вторая')
  await page.getByRole('button',{name:'Новая карточка',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'Новая карточка'})
  const front=modal.getByRole('textbox',{name:'Термин или вопрос'})
  const back=modal.getByRole('textbox',{name:'Определение или ответ'})
  const data=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=70;canvas.height=41
    canvas.getContext('2d')!.fillRect(5,5,50,21)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await front.fill('Схема')
  await modal.locator('.side-editor').first().locator('input[type=file]').setInputFiles({name:'image.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')})
  const transfer=await page.evaluateHandle(data=>{
    const bytes=Uint8Array.from(atob(data),letter=>letter.charCodeAt(0))
    const files=new DataTransfer()
    files.items.add(new File([bytes],'drop.png',{type:'image/png'}))
    return files
  },data)
  await back.dispatchEvent('drop',{dataTransfer:transfer})
  await expect(modal.getByRole('button',{name:'Увеличить изображение'})).toHaveCount(2)
  await modal.getByRole('button',{name:'Готово'}).click()
  await expect(rows).toHaveCount(3)

  await page.getByRole('button',{name:'Настройки',exact:true}).click()
  const key=page.locator('.hotkey-row').filter({hasText:'Перевернуть карточку'}).getByRole('button')
  await key.click()
  await page.keyboard.press('KeyG')
  await page.getByRole('button',{name:'Сохранить настройки'}).click()
  await expect(key).toHaveText('G')
  await page.getByRole('button',{name:'Недавние',exact:true}).click()
  await page.getByRole('button',{name:/Практикум/}).first().click()
  await study(page,'Все карточки','know')
  await expect(page.locator('.study-face')).toContainText('Вторая')
  await blurred(page);await page.keyboard.press('KeyG')
  await expect(page.locator('.study-face')).toContainText('Второй ответ')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.study-face')).toContainText('Первая')
  await page.keyboard.press('KeyF')
  await expect.poll(()=>page.evaluate(()=>!!document.fullscreenElement)).toBe(true)
  await page.getByRole('button',{name:'Полноэкранный режим'}).click()
  await expect.poll(()=>page.evaluate(()=>!!document.fullscreenElement)).toBe(false)
})


