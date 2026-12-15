import type { Lang, TranscriptSegment } from '../types'
export const LANGUAGES = ['ja','en','zh','de','ko'] as const
export type Mode = 'listen'|'consecutive'|'simul'
export type Command =
 | {type:'start'; id:string; mode:Mode; source:Lang; target:Lang; context:string}
 | {type:'audio'; id:string; pcm:string}
 | {type:'finish'; id:string}
 | {type:'cancel'; id:string}
 | {type:'write'; id:string; text:string; target:Lang; context:string}
 | {type:'minutes'; id:string; segments:TranscriptSegment[]; target:Lang}
export type Event =
 | {type:'ready'|'done'; id:string}
 | {type:'error'; id:string; message:string}
 | {type:'segment'; id:string; segment:TranscriptSegment}
 | {type:'text'; id:string; text:string}
 | {type:'audio'; id:string; pcm:string; rate:24000}
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)
const string=(x:unknown,max:number):x is string=>typeof x==='string'&&x.length<=max
const lang=(x:unknown):x is Lang=>LANGUAGES.includes(x as never)
export function parseCommand(input:unknown):Command {
 if (!object(input)||!string(input.id,80)||!input.id||!/^[a-zA-Z0-9_-]+$/.test(input.id)) throw new Error('invalid-command')
 const x=input
 const id=input.id as string
 if(x.type==='cancel'||x.type==='finish') return {type:x.type,id}
 if(x.type==='audio'&&string(x.pcm,12800)&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(x.pcm)&&x.pcm.length>0) return {type:'audio',id,pcm:x.pcm}
 if(!lang(x.target)) throw new Error('invalid-language')
 if(x.type==='start'&&['listen','consecutive','simul'].includes(String(x.mode))&&lang(x.source)&&x.source!==x.target&&string(x.context,4000)) return x as Command
 if(x.type==='write'&&string(x.text,12000)&&x.text.trim()&&string(x.context,4000)) return x as Command
 if(x.type==='minutes'&&Array.isArray(x.segments)&&x.segments.length<=1000&&x.segments.every(s=>object(s)&&string(s.id,120)&&string(s.text,12000)&&string(s.speaker,40)&&lang(s.lang)&&typeof s.isFinal==='boolean'&&typeof s.startMs==='number'&&Number.isFinite(s.startMs)&&s.startMs>=0)) {
  if(x.segments.reduce((n,s)=>n+s.text.length,0)>120000)throw new Error('minutes-too-large')
  return {type:'minutes',id,target:x.target,segments:x.segments.map(s=>({id:s.id,text:s.text,speaker:s.speaker,lang:s.lang,isFinal:s.isFinal,startMs:s.startMs}))}
 }
 throw new Error('invalid-command')
}
