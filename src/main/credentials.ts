// Browser sessions never share a process-global API credential.
import { access } from './browser/access'
export const getOpenAiApiKey = (): string => access().key
