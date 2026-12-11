import { defineConfig } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export default defineConfig({
  build:{assetsInlineLimit:0,target:'safari17'},
  plugins:[{
    name:'flashstudy-offline',
    generateBundle(_options,bundle){
      const paths=['/index.html','/mark.svg','/icon-192.png','/icon-512.png','/app.webmanifest']
      paths.push(...Object.keys(bundle).filter(name=>name!=='index.html').map(name=>'/'+name))
      const code=readFileSync('worker.js','utf8')
      const seed=[
        code,
        readFileSync('index.html','utf8'),
        readFileSync('public/app.webmanifest','utf8'),
        ...paths,
      ].join('\n')
      const id=createHash('sha256').update(seed).digest('hex').slice(0,16)
      const source='const SHELL='+JSON.stringify('flashstudy-shell-'+id)+';\nconst ASSETS='+JSON.stringify(paths)+';\n'+code
      this.emitFile({type:'asset',fileName:'sw.js',source})
    },
  }],
})

