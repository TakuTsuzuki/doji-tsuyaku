import type {UiLanguagePreference,Lang} from '../../../shared/types'
type DisplayBridge={getSettings():Promise<{uiLanguage:UiLanguagePreference}>;getUiLanguage():Promise<UiLanguagePreference>;on(channel:string,listener:(...args:unknown[])=>void):()=>void;retryTranslation(id:string,lang:Lang):Promise<unknown>}
declare global{interface Window{cockpit?:DisplayBridge;captionRail?:DisplayBridge;meetingActivity?:DisplayBridge;speakingAssist?:DisplayBridge}}
