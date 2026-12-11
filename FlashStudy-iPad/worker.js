self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache=await caches.open(SHELL)
    await cache.addAll(ASSETS.map(path=>new Request(path,{cache:'reload'})))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names=await caches.keys()
    await Promise.all(names.filter(name=>name.startsWith('flashstudy-shell-')&&name!==SHELL).map(name=>caches.delete(name)))
    await self.clients.claim()
  })())
})

function media(id) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('flashstudy-ipad')
    request.onupgradeneeded=()=>request.transaction.abort()
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const db=request.result
      try{
        const tx=db.transaction('media','readonly')
        const get=tx.objectStore('media').get(id)
        get.onsuccess=()=>resolve(get.result)
        get.onerror=()=>reject(get.error)
        tx.oncomplete=()=>db.close()
        tx.onabort=()=>db.close()
      }catch(error){db.close();reject(error)}
    }
  })
}
async function image(request,url){
  const id=url.pathname.slice('/api/image/'.length)
  if(/^[a-f0-9]{64}$/.test(id)){
    const selected=url.searchParams.has('original')?id:id+':preview'
    const row=await media(selected).catch(()=>null)
    if(row?.data instanceof ArrayBuffer)return new Response(row.data,{headers:{'Content-Type':row.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
  }
  return new Response('Изображение недоступно',{status:404})
}

self.addEventListener('fetch',event=>{
  const request=event.request
  const url=new URL(request.url)
  if(url.origin!==self.location.origin||request.method!=='GET')return
  if(url.pathname.startsWith('/api/image/')){event.respondWith(image(request,url));return}
  if(request.mode==='navigate'){
    event.respondWith((async()=>{
      const cache=await caches.open(SHELL)
      return await cache.match('/index.html') || await fetch(request)
    })())
  }else if(ASSETS.includes(url.pathname)){
    event.respondWith((async()=>{
      const cache=await caches.open(SHELL)
      return await cache.match(url.pathname) || await fetch(request)
    })())
  }
})

