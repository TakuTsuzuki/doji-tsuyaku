// Compatibility boundary for the inherited providers; the server owns the deadline.
import { access } from '../browser/access'
export const assertCanStart = (): void => { access() }
export const assertCanContinue = assertCanStart
export const licenseAbortSignal = (): AbortSignal => access().abort.signal
