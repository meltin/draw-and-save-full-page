import type { BackgroundMessage, Format, Message, Status } from './messages.ts'

const find = <T extends Element>(selector: string, type: new () => T): T => {
  const element = document.querySelector(selector)
  if (!(element instanceof type)) throw new Error(`${selector} is missing`)
  return element
}

const start = find('#start', HTMLElement)
const stop = find('#stop', HTMLButtonElement)
const progress = find('progress', HTMLProgressElement)
const note = find('#note', HTMLElement)

const text = (key: string, ...values: string[]) => chrome.i18n.getMessage(key, values)
const send = (message: BackgroundMessage) => chrome.runtime.sendMessage<BackgroundMessage, Status>(message)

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
  const busy = status.phase === 'capturing' || status.phase === 'saving'
  start.hidden = busy
  progress.hidden = !busy
  stop.hidden = status.phase !== 'capturing'
  if (!busy) stop.disabled = false
  if (status.phase === 'capturing') progress.value = status.progress
  else progress.removeAttribute('value')
  note.textContent = describe(status)
  note.classList.toggle('failed', status.phase === 'failed')
}

async function capture(format: Format): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (tab?.id === undefined) return
  const { id, windowId, title = '' } = tab
  render(await send({ to: 'background', type: 'start', format, tab: { id, windowId, title } }))
}

for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
  element.textContent = text(element.dataset['i18n'] ?? '')
}
find('#png', HTMLButtonElement).addEventListener('click', () => void capture('png'))
find('#pdf', HTMLButtonElement).addEventListener('click', () => void capture('pdf'))
stop.addEventListener('click', () => {
  stop.disabled = true
  void send({ to: 'background', type: 'stop' })
})
chrome.runtime.onMessage.addListener((message: Message) => {
  if (message.to === 'popup') render(message.status)
})
void send({ to: 'background', type: 'status' }).then(render)
