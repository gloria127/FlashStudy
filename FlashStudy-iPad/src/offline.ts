export function installed(){
  return matchMedia('(display-mode: standalone)').matches || (navigator as Navigator&{standalone?:boolean}).standalone===true
}

export async function prepareOffline(){
  if(!window.isSecureContext||!('serviceWorker' in navigator)){
    throw new Error('Откройте защищённый адрес FlashStudy из установщика.')
  }
  const sw=navigator.serviceWorker
  if(sw.controller){
    void sw.register('/sw.js',{updateViaCache:'none'}).catch(()=>{})
    return
  }
  await sw.register('/sw.js',{updateViaCache:'none'})
  if(sw.controller)return
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{
      sw.removeEventListener('controllerchange',ready)
      reject(new Error('Не удалось сохранить приложение для офлайн-работы. Проверьте подключение к установщику и перезагрузите страницу.'))
    },18_000)
    function ready(){
      clearTimeout(timer)
      sw.removeEventListener('controllerchange',ready)
      resolve()
    }
    sw.addEventListener('controllerchange',ready)
    if(sw.controller)ready()
  })
}

export async function storageStatus(ask=false){
  const storage=navigator.storage
  if(!storage)return {persistent:false,usage:0,quota:0}
  let persistent=await storage.persisted?.().catch(()=>false)??false
  if(ask&&!persistent)persistent=await storage.persist?.().catch(()=>false)??false
  const estimate=await storage.estimate?.().catch(()=>null)
  return {persistent,usage:estimate?.usage??0,quota:estimate?.quota??0}
}

