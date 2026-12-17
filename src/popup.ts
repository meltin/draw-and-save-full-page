import doneIcon from 'lucide-static/icons/circle-check.svg'
import pdfIcon from 'lucide-static/icons/file-text.svg'
import pngIcon from 'lucide-static/icons/image.svg'
import penIcon from 'lucide-static/icons/pencil.svg'
import failedIcon from 'lucide-static/icons/triangle-alert.svg'
import { createIcon } from './icon.ts'
import type { BackgroundMessage, Format, Message, Status } from './messages.ts'

const find = <T extends Element>(selector: string, type: new () => T): T => {
  const element = document.querySelector(selector)
  if (!(element instanceof type)) throw new Error(`${selector} is missing`)
  return element
}

const start = find('#start', HTMLElement)
const draw = find('#draw', HTMLButtonElement)
const png = find('#png', HTMLButtonElement)
const pdf = find('#pdf', HTMLButtonElement)
const busy = find('#busy', HTMLElement)
const progress = find('progress', HTMLProgressElement)
const stop = find('#stop', HTMLButtonElement)
const note = find('#note', HTMLElement)

const text = (key: string, ...values: string[]) => chrome.i18n.getMessage(key, values)
const send = (message: BackgroundMessage) => chrome.runtime.sendMessage<BackgroundMessage, Status>(message)
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]

function describe(status: Status): string {
  switch (status.phase) {
    case 'idle':
      return ''
    case 'capturing':
      return text('capturing')
    case 'saving':
      return text('saving')
    case 'done':
      return status.files > 1 ? text('savedFiles', String(status.files)) : text('saved')
    case 'failed':
      return text(status.error)
  }
}

function render(status: Status): void {
  const isBusy = status.phase === 'capturing' || status.phase === 'saving'
  start.hidden = isBusy
  busy.hidden = !isBusy
  stop.hidden = status.phase !== 'capturing'
  if (!isBusy) stop.disabled = false
  if (status.phase === 'capturing') progress.value = status.progress
  else progress.removeAttribute('value')
  note.className = status.phase
  note.textContent = describe(status)
  if (status.phase === 'done') note.prepend(createIcon(doneIcon))
  if (status.phase === 'failed') note.prepend(createIcon(failedIcon))
}

async function startDrawing(): Promise<void> {
  const tabId = (await activeTab())?.id
  if (tabId === undefined) return
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['draw.js'] })
    await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.drawing?.open() })
    window.close()
  } catch {
    render({ phase: 'failed', error: 'errorRestricted' })
  }
}

async function capture(format: Format): Promise<void> {
  const tab = await activeTab()
  if (tab?.id === undefined) return
  const { id, windowId, title = '' } = tab
  render(await send({ to: 'background', type: 'start', format, tab: { id, windowId, title } }))
}

for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
  element.textContent = text(element.dataset['i18n'] ?? '')
}
draw.prepend(createIcon(penIcon))
png.prepend(createIcon(pngIcon))
pdf.prepend(createIcon(pdfIcon))
draw.addEventListener('click', () => void startDrawing())
png.addEventListener('click', () => void capture('png'))
pdf.addEventListener('click', () => void capture('pdf'))
stop.addEventListener('click', () => {
  stop.disabled = true
  void send({ to: 'background', type: 'stop' })
})
chrome.runtime.onMessage.addListener((message: Message) => {
  if (message.to === 'popup') render(message.status)
})
void send({ to: 'background', type: 'status' }).then(render)
void chrome.commands.getAll().then((commands) => {
  const key = find('kbd', HTMLElement)
  key.textContent = commands.find(({ name }) => name === 'toggle-drawing')?.shortcut ?? ''
  key.hidden = key.textContent === ''
})
