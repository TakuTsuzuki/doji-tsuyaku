/** S60-8: one binding per action; single-modifier gestures never overlap. */
export const SHORTCUT_ACTIONS = ['meeting', 'speak', 'cancel', 'captions'] as const
export type ShortcutAction = typeof SHORTCUT_ACTIONS[number]
export const MODIFIER_KEYS = ['fn', 'rcmd', 'ropt', 'rctrl'] as const
export type ModifierKey = typeof MODIFIER_KEYS[number]
export const SHORTCUT_MODIFIERS = ['control', 'option', 'shift', 'command'] as const
export type ShortcutModifier = typeof SHORTCUT_MODIFIERS[number]
export type ShortcutBinding =
  | { kind: 'key'; code: string; modifiers: readonly ShortcutModifier[] }
  | { kind: 'modifier'; key: ModifierKey; gesture: 'tap' | 'double-tap' | 'hold' }
  | null
export type ShortcutBindings = Record<ShortcutAction, ShortcutBinding>
export type ShortcutAvailability = 'ready' | 'unavailable' | 'permission-required' | 'disabled'
export interface ShortcutSnapshot {
  bindings: ShortcutBindings
  availability: Record<ShortcutAction, ShortcutAvailability>
  launchAtLogin: boolean
  legacyAssignmentsChanged?: boolean
}
export type ShortcutUpdateResult = { ok: true; snapshot: ShortcutSnapshot } | {
  ok: false
  reason: 'invalid' | 'duplicate' | 'reserved' | 'unavailable' | 'permission-required' | 'save-failed' | 'busy'
  conflict?: ShortcutAction
  snapshot: ShortcutSnapshot
}

// macOS physical virtual key codes. Physical bindings survive input-method changes.
const KEY_CODES: Readonly<Record<string, number>> = {
  KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8, KeyV: 9,
  IntlBackslash: 10, KeyB: 11, KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17,
  Digit1: 18, Digit2: 19, Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Equal: 24, Digit9: 25,
  Digit7: 26, Minus: 27, Digit8: 28, Digit0: 29, BracketRight: 30, KeyO: 31, KeyU: 32,
  BracketLeft: 33, KeyI: 34, KeyP: 35, Enter: 36, KeyL: 37, KeyJ: 38, Quote: 39, KeyK: 40,
  Semicolon: 41, Backslash: 42, Comma: 43, Slash: 44, KeyN: 45, KeyM: 46, Period: 47,
  Tab: 48, Space: 49, Backquote: 50, Backspace: 51, Escape: 53,
  F17: 64, F18: 79, F19: 80, F20: 90,
  NumpadDecimal: 65, NumpadMultiply: 67, NumpadAdd: 69, NumLock: 71, NumpadDivide: 75,
  NumpadEnter: 76, NumpadSubtract: 78, NumpadEqual: 81, Numpad0: 82, Numpad1: 83,
  Numpad2: 84, Numpad3: 85, Numpad4: 86, Numpad5: 87, Numpad6: 88, Numpad7: 89,
  Numpad8: 91, Numpad9: 92, IntlYen: 93, IntlRo: 94, F5: 96, F6: 97, F7: 98, F3: 99,
  F8: 100, F9: 101, F11: 103, F13: 105, F16: 106, F14: 107, F10: 109, F12: 111,
  F15: 113, Insert: 114, Home: 115, PageUp: 116, Delete: 117, F4: 118, End: 119,
  F2: 120, PageDown: 121, F1: 122, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126
}
const SYMBOLS: Record<ShortcutModifier, string> = { control: '⌃', option: '⌥', shift: '⇧', command: '⌘' }
const CARBON_MODIFIERS: Record<ShortcutModifier, number> = { command: 256, shift: 512, option: 2048, control: 4096 }
const KEY_LABELS: Record<string, string> = {
  Space: 'Space', Enter: '↩', Tab: '⇥', Escape: 'Esc', Backspace: '⌫', Delete: '⌦',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Minus: '−', Equal: '=',
  BracketLeft: '[', BracketRight: ']', Quote: "'", Semicolon: ';', Backslash: '\\',
  Comma: ',', Period: '.', Slash: '/', Backquote: '`', IntlYen: '¥', IntlRo: 'ろ', IntlBackslash: '§'
}
export function shortcutLabel(binding: ShortcutBinding): string {
  if (!binding) return ''
  if (binding.kind === 'modifier') return { fn: 'Fn', rcmd: '⌘ R', ropt: '⌥ R', rctrl: '⌃ R' }[binding.key]
  return SHORTCUT_MODIFIERS.filter(modifier => binding.modifiers.includes(modifier)).map(modifier => SYMBOLS[modifier]).join('') +
    (KEY_LABELS[binding.code] ?? binding.code.replace(/^(Key|Digit)/u, ''))
}
export function carbonShortcut(binding: Exclude<ShortcutBinding, { kind: 'modifier' } | null>): { keyCode: number; modifiers: number } {
  return { keyCode: KEY_CODES[binding.code], modifiers: binding.modifiers.reduce((mask, modifier) => mask | CARBON_MODIFIERS[modifier], 0) }
}
export function shortcutIdentity(binding: ShortcutBinding): string {
  if (!binding) return ''
  if (binding.kind === 'modifier') return binding.key
  const { keyCode, modifiers } = carbonShortcut(binding)
  return `${keyCode}:${modifiers}`
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}
export function isShortcutAction(value: unknown): value is ShortcutAction {
  return typeof value === 'string' && SHORTCUT_ACTIONS.includes(value as ShortcutAction)
}
export function decodeShortcut(action: unknown, value: unknown):
  { ok: true; binding: ShortcutBinding } | { ok: false; reason: 'invalid' | 'reserved' } {
  const invalid = { ok: false, reason: 'invalid' } as const
  if (!isShortcutAction(action)) return invalid
  if (value === null) return { ok: true, binding: null }
  if (!isRecord(value)) return invalid
  if (value.kind === 'modifier') {
    if (Object.keys(value).sort().join(',') !== 'gesture,key,kind' ||
      !MODIFIER_KEYS.includes(value.key as ModifierKey) ||
      !['tap', 'double-tap', 'hold'].includes(String(value.gesture)) ||
      (value.gesture === 'hold' && action !== 'speak')) return invalid
    return { ok: true, binding: { kind: 'modifier', key: value.key as ModifierKey, gesture: value.gesture as 'tap' | 'double-tap' | 'hold' } }
  }
  if (value.kind !== 'key' || Object.keys(value).sort().join(',') !== 'code,kind,modifiers' ||
    typeof value.code !== 'string' || !Object.hasOwn(KEY_CODES, value.code) || !Array.isArray(value.modifiers) ||
    value.modifiers.length > 4 || new Set(value.modifiers).size !== value.modifiers.length ||
    value.modifiers.some(modifier => !SHORTCUT_MODIFIERS.includes(modifier))) return invalid
  const inputModifiers = value.modifiers as ShortcutModifier[]
  const modifiers = SHORTCUT_MODIFIERS.filter(modifier => inputModifiers.includes(modifier))
  if (!modifiers.some(modifier => modifier !== 'shift') && !/^F([1-9]|1[0-9]|20)$/u.test(value.code)) return invalid
  // Never seize common editing, app/window management or OS safety shortcuts.
  const reserved = (modifiers.join(',') === 'command' && ['KeyQ', 'KeyW', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyA', 'KeyH', 'KeyM', 'Tab', 'Space'].includes(value.code)) ||
    (modifiers.join(',') === 'option,command' && value.code === 'Escape') ||
    (modifiers.join(',') === 'control,command' && value.code === 'KeyQ')
  if (reserved) return { ok: false, reason: 'reserved' }
  return { ok: true, binding: { kind: 'key', code: value.code, modifiers } }
}
export function shortcutFromKeyboardEvent(event: {
  code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean
}): ShortcutBinding {
  if (event.repeat || event.isComposing) return null
  const modifiers: ShortcutModifier[] = []
  if (event.ctrlKey) modifiers.push('control')
  if (event.altKey) modifiers.push('option')
  if (event.shiftKey) modifiers.push('shift')
  if (event.metaKey) modifiers.push('command')
  const binding = { kind: 'key', code: event.code, modifiers } as const
  // Retain reserved candidates so the recorder can explain why they cannot be saved.
  const result = decodeShortcut('speak', binding)
  return result.ok || result.reason === 'reserved' ? binding : null
}
export function migrateShortcuts(settings: { shortcuts?: unknown; pttKey?: unknown; hotkeySetup?: unknown }): ShortcutBindings {
  const disabled: ShortcutBindings = { meeting: null, speak: null, cancel: null, captions: null }
  if (isRecord(settings.shortcuts)) {
    const bindings = { ...disabled }
    const used = new Set<string>()
    for (const action of SHORTCUT_ACTIONS) {
      const result = decodeShortcut(action, settings.shortcuts[action])
      if (!result.ok || !result.binding || used.has(shortcutIdentity(result.binding))) continue
      bindings[action] = result.binding
      used.add(shortcutIdentity(result.binding))
    }
    return bindings
  }
  if (settings.hotkeySetup === 'restored') return disabled
  return {
    ...disabled,
    speak: MODIFIER_KEYS.includes(settings.pttKey as ModifierKey)
      ? { kind: 'modifier', key: settings.pttKey as ModifierKey, gesture: 'double-tap' }
      : { kind: 'key', code: 'Space', modifiers: ['option'] },
    captions: { kind: 'key', code: 'Space', modifiers: ['control', 'option'] }
  }
}
