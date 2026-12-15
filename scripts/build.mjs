import { build as bundle } from 'esbuild'
import { build } from 'vite'
await build()
const {readFile,writeFile}=await import('node:fs/promises')
const audio=await readFile('src/preload/windowsAudio.ts','utf8')
const worklet=audio.match(/const worklet = `([\s\S]*?)`/)[1]
await writeFile('dist/public/audio-worklet.js',worklet)
await bundle({entryPoints:['src/main/browser/server.ts'],outfile:'dist/server.cjs',platform:'node',format:'cjs',bundle:true,packages:'external',tsconfig:'tsconfig.json',define:{'process.env.JIDO_E2E':'"0"'},metafile:true}).then(async result=>{
 const {writeFile}=await import('node:fs/promises');await writeFile('dist/server-metafile.json',JSON.stringify(result.metafile,null,2))
})
