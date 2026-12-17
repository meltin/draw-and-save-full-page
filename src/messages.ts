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

export function describe(status: Status): string {
  switch (status.phase) {
    case 'idle':
      return ''
    case 'capturing':
      return chrome.i18n.getMessage('capturing')
    case 'saving':
      return chrome.i18n.getMessage('saving')
    case 'done':
      return status.files > 1 ? chrome.i18n.getMessage('savedFiles', String(status.files)) : chrome.i18n.getMessage('saved')
    case 'failed':
      return chrome.i18n.getMessage(status.error)
  }
}

/** clip は、内側のスクロール領域を撮るときだけ入る（CSS px）。 */
export type Geometry = { innerWidth: number; devicePixelRatio: number; clip: Rect | null }

/** 1 回の撮影の位置（CSS px）。 */
export type Step = { offset: number; overlayTop: number | null; atEnd: boolean; progress: number }

/** 描いたもののうち、画面に色が付いている所。matrix は path からビューポートへの変換。 */
export type Ink = { path: string; matrix: DOMMatrix2DInit; width: number; isFilled: boolean }
/** スポットライトの外を暗くしている幕。clip（ビューポートの座標）の中だけが見えている。 */
export type Dim = { path: string; matrix: DOMMatrix2DInit; clip: Rect }

/** 画面全体を、左上から 1 辺 cell（CSS px）のマスに分けた色がほしい。inks と dims は、なかったことにして求める。 */
export type MosaicRequest = {
  cell: number
  innerWidth: number
  columns: number
  rows: number
  inks: Ink[]
  dims: Dim[]
}

export type BackgroundMessage =
  | { to: 'background'; type: 'start'; format: Format; tab: { id: number; windowId: number; title: string } }
  | { to: 'background'; type: 'stop' }
  | { to: 'background'; type: 'status' }
  /** ツールバーから、自分のタブを保存する。終わったときに popup が見えていなければ、結果を返す。 */
  | { to: 'background'; type: 'save'; format: Format }
  | { to: 'background'; type: 'mosaic'; request: MosaicRequest }

export type OffscreenMessage =
  | { to: 'offscreen'; type: 'shot'; dataUrl: string; offset: number; overlayTop: number | null }
  | { to: 'offscreen'; type: 'save'; format: Format; name: string; geometry: Geometry }

export type PopupMessage = { to: 'popup'; status: Status }

export type Message = BackgroundMessage | OffscreenMessage | PopupMessage
