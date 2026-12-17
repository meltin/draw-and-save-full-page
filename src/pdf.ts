export type PdfImage = { width: number; height: number; data: Blob }

const POINTS_PER_CSS_PIXEL = 0.75

/**
 * RGBA の行を、PNG の Up フィルタ（真上の行との差）をかけた RGB にする。
 * PDF の FlateDecode + Predictor 15 でそのまま読め、劣化しない。
 */
export function filterRows(rgba: Uint8ClampedArray, width: number, previous: Uint8Array): Uint8Array<ArrayBuffer> {
  const stride = width * 3
  const rows = rgba.length / (width * 4)
  const out = new Uint8Array(rows * (stride + 1))
  for (let row = 0; row < rows; row++) {
    const target = row * (stride + 1)
    out[target] = 2
    for (let x = 0; x < width; x++) {
      const pixel = (row * width + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        const index = x * 3 + channel
        const value = rgba[pixel + channel] ?? 0
        out[target + 1 + index] = value - (previous[index] ?? 0)
        previous[index] = value
      }
    }
  }
  return out
}

/** canvas の中身を、PDF に入れる圧縮済みの RGB にする。 */
export async function encodePdfImage(context: OffscreenCanvasRenderingContext2D): Promise<PdfImage> {
  const { width, height } = context.canvas
  const bandHeight = 256
  const compressor = new CompressionStream('deflate')
  const compressed = new Response(compressor.readable).blob()
  const writer = compressor.writable.getWriter()
  const previous = new Uint8Array(width * 3)
  for (let top = 0; top < height; top += bandHeight) {
    const band = context.getImageData(0, top, width, Math.min(bandHeight, height - top))
    await writer.write(filterRows(band.data, width, previous))
  }
  await writer.close()
  return { width, height, data: await compressed }
}

const pageNumber = (index: number) => 3 + index * 3

/** 1 枚の画像を 1 ページにした PDF を作る。 */
export function buildPdf(images: readonly PdfImage[], scale: number): Blob {
  const points = (pixels: number) => ((pixels / scale) * POINTS_PER_CSS_PIXEL).toFixed(3)
  const objects: BlobPart[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    [
      `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, index) => `${pageNumber(index)} 0 R`).join(' ')}] >>`,
    ],
    ...images.flatMap(({ width, height, data }, index): BlobPart[][] => {
      const page = pageNumber(index)
      const content = `q ${points(width)} 0 0 ${points(height)} 0 0 cm /I Do Q`
      return [
        [
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(width)} ${points(height)}]` +
            ` /Resources << /XObject << /I ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`,
        ],
        [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
        [
          `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB` +
            ` /BitsPerComponent 8 /Filter /FlateDecode` +
            ` /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${width} >>` +
            ` /Length ${data.size} >>\nstream\n`,
          data,
          '\nendstream',
        ],
      ]
    }),
  ]

  const header = new Blob(['%PDF-1.4\n%\u00e2\u00e3\n'])
  const bodies = objects.map((parts, index) => new Blob([`${index + 1} 0 obj\n`, ...parts, '\nendobj\n']))
  const offsets = bodies.map((_, index) =>
    bodies.slice(0, index).reduce((sum, body) => sum + body.size, header.size),
  )
  const xrefStart = bodies.reduce((sum, body) => sum + body.size, header.size)
  const xref = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  const count = bodies.length + 1
  return new Blob(
    [
      header,
      ...bodies,
      `xref\n0 ${count}\n0000000000 65535 f \n${xref}`,
      `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
    ],
    { type: 'application/pdf' },
  )
}
