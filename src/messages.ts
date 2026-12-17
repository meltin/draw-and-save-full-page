import type { Rect } from './layout.ts'

export type Format = 'png' | 'pdf'

/** _locales の messages.json のキー。 */
export type ErrorKey = 'errorRestricted' | 'errorTabChanged' | 'errorResized' | 'errorPinchZoom' | 'errorUnknown'

export type Status =
  | { phase: 'idle' }
  | { phase: 'capturing'; progress: number }
  | { phase: 'saving' }
  | { phase: 'done'; files: number }
  | { phase: 'failed'; error: ErrorKey }

/** clip は、内側のスクロール領域を撮るときだけ入る（CSS px）。 */
export type Geometry = { innerWidth: number; devicePixelRatio: number; clip: Rect | null }

/** 1 回の撮影の位置（CSS px）。 */
export type Step = { offset: number; overlayTop: number | null; atEnd: boolean; progress: number }

/** 画面の area（CSS px）を columns × rows のマスに分けた色がほしい。 */
export type MosaicRequest = { area: Rect; innerWidth: number; columns: number; rows: number }

export type BackgroundMessage =
  | { to: 'background'; type: 'start'; format: Format; tab: { id: number; windowId: number; title: string } }
  | { to: 'background'; type: 'stop' }
  | { to: 'background'; type: 'status' }
  | { to: 'background'; type: 'openPopup' }
  | { to: 'background'; type: 'mosaic'; request: MosaicRequest }

export type OffscreenMessage =
  | { to: 'offscreen'; type: 'shot'; dataUrl: string; offset: number; overlayTop: number | null }
  | { to: 'offscreen'; type: 'save'; format: Format; name: string; geometry: Geometry }

export type PopupMessage = { to: 'popup'; status: Status }

export type Message = BackgroundMessage | OffscreenMessage | PopupMessage
