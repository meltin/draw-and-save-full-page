// ここの座標はすべて、撮った画像のピクセル（デバイスピクセル）。

export type Size = { width: number; height: number }
export type Rect = Size & { x: number; y: number }

/** 1 回の撮影。offset はそれまでに進んだ量、overlayTop は下端の固定要素が始まる行。 */
export type Frame = { offset: number; overlayTop: number | null }

/** frames[frame] の source を、出力の (source.x, y) に等倍で置く。 */
export type Draw = { frame: number; source: Rect; y: number }

/** スクロール領域の横で、最初の画面より下に余る部分。 */
export type Filler = Rect

export type Plan = Size & { draws: Draw[]; fillers: Filler[] }

/**
 * canvas は 1 辺 65535px、面積 2^28px を超えると、エラーを出さずに白紙になる（Chromium 160 で実測）。
 * 機種による差を見込んで、どちらも半分で区切る。
 */
const MAX_TILE_HEIGHT = 32_767
const MAX_TILE_AREA = 2 ** 27

/** PDF の 1 辺は 14400pt まで。1 CSS px = 0.75pt。 */
const MAX_PDF_PAGE_CSS_HEIGHT = 14_400 / 0.75

export function imageScale(imageWidth: number, innerWidth: number, devicePixelRatio: number): number {
  const measured = imageWidth / innerWidth
  // innerWidth は整数に丸められているので、ふだんは devicePixelRatio のほうが正確。
  // DevTools のデバイス表示のように大きく食い違うときだけ、実際の画像に合わせる。
  return Math.abs(measured / devicePixelRatio - 1) < 0.01 ? devicePixelRatio : measured
}

/**
 * 撮った画像のつなぎ方を決める。clip はスクロールで中身が動く範囲で、ページ全体が動くなら画像全体。
 * clip の上と横は最初の 1 枚から、下は最後の 1 枚から取る。
 */
export function planLayout(image: Size, clip: Rect, frames: readonly Frame[]): Plan {
  const clipBottom = clip.y + clip.height
  const lastIndex = frames.length - 1
  const lastOffset = frames[lastIndex]?.offset ?? 0

  const draws = frames.map((frame, index): Draw => {
    if (index === 0) return { frame: 0, source: { x: 0, y: 0, width: image.width, height: clipBottom }, y: 0 }
    // 重なりは先に撮ったほうを残す。1 枚目にしか出していない固定ヘッダーを消さないため。
    const previousBottom = clipBottom + (frames[index - 1]?.offset ?? 0)
    const newRows = previousBottom - frame.offset
    const overlay = index === lastIndex && frame.overlayTop !== null ? frame.overlayTop : newRows
    const top = Math.min(Math.max(Math.min(newRows, overlay), clip.y), clipBottom)
    return {
      frame: index,
      source: { x: clip.x, y: top, width: clip.width, height: clipBottom - top },
      y: top + frame.offset,
    }
  })
  const footer: Draw = {
    frame: lastIndex,
    source: { x: 0, y: clipBottom, width: image.width, height: image.height - clipBottom },
    y: clipBottom + lastOffset,
  }
  const right = clip.x + clip.width
  const fillers: Filler[] = [
    { x: 0, y: clipBottom, width: clip.x, height: lastOffset },
    { x: right, y: clipBottom, width: image.width - right, height: lastOffset },
  ]
  return {
    width: image.width,
    height: image.height + lastOffset,
    draws: [...draws, footer].filter(({ source }) => source.height > 0),
    fillers: fillers.filter(({ width, height }) => width > 0 && height > 0),
  }
}

export type Tile = { top: number; height: number }

/** 縮小せずに済む大きさへ、縦に分ける。 */
export function splitTiles({ width, height }: Size, maxHeight = Infinity): Tile[] {
  const tileHeight = Math.floor(Math.min(MAX_TILE_HEIGHT, MAX_TILE_AREA / width, maxHeight))
  return Array.from({ length: Math.ceil(height / tileHeight) }, (_, index) => {
    const top = index * tileHeight
    return { top, height: Math.min(tileHeight, height - top) }
  })
}

export function maxPdfPageHeight(scale: number): number {
  return MAX_PDF_PAGE_CSS_HEIGHT * scale
}
