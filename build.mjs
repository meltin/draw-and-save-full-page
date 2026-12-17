import { cpSync, rmSync } from 'node:fs'
import { build } from 'esbuild'

rmSync('dist', { recursive: true, force: true })
cpSync('static', 'dist', { recursive: true })
await build({
  entryPoints: ['src/background.ts', 'src/draw.ts', 'src/offscreen.ts', 'src/page.ts', 'src/popup.ts'],
  bundle: true,
  // executeScript で入れるファイルは ES module にできないので、すべて IIFE にそろえる
  format: 'iife',
  target: 'chrome127',
  loader: { '.css': 'text', '.svg': 'text' },
  outdir: 'dist',
})
