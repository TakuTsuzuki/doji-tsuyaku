import OpenAI from 'openai'
import { config } from '../config'
import { licensedFetchForSession } from '../windows/providerAccess'
import { access } from '../browser/access'
export interface Llm {
 client: OpenAI; fastModel: string; qualityModel: string; label: string; local: boolean
 licenseSignal?: AbortSignal
 provider?: 'openai'|'apple'|'commercial-metered'|'codex'|'claude'
}
export function browserLlm(): Llm {
 const current=access()
 return {client:new OpenAI({apiKey:current.key,fetch:licensedFetchForSession(),maxRetries:0,timeout:60_000}),fastModel:config.listen.translator.model,qualityModel:config.llm.qualityModel,label:'OpenAI',local:false,provider:'openai',licenseSignal:current.abort.signal}
}
