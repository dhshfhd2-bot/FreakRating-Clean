// window.freakClient — узкое API клиента для страницы мира. Контракт: docs/API.md.
// Preload работает в sandbox: только `electron`, никаких своих модулей.
import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from "electron"

const API_VERSION = 1

// Трафарет ставим ДО скриптов игры: иначе её window-capture слушатель
// вызовет stopImmediatePropagation() и Shift+Y не сработает.
try {
  const src = ipcRenderer.sendSync("fc:stencil-source") as string | null
  console.info("[stencil] preload source", typeof src, src ? src.length : 0)
  if (src) webFrame.executeJavaScript(src + "\n;0").then(
    () => console.info("[stencil] preload injected"),
    (err) => console.warn("[stencil] preload error", err),
  )
} catch (err) { console.warn("[stencil] preload catch", err) }

// Карта: список «Кто где» сверху, объёмная карта снизу.
try {
  const key = "freakland:world-map"
  let cur: Record<string, unknown> = {}
  try { cur = JSON.parse(localStorage.getItem(key) || "{}") } catch { /* пусто */ }
  localStorage.setItem(key, JSON.stringify({ ...cur, view: "iso", tab: "bottom", bottom: 0.55 }))
  const lift = () => {
    const css = document.createElement("style")
    css.id = "fr-map-layout"
    css.textContent = ".tab-with-map.map-bottom{bottom:72px!important}" +
      ".tab-with-map.map-bottom .tab-map{margin-left:auto!important;margin-right:auto!important}"
    document.head.appendChild(css)
  }
  if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", lift, { once: true })
  else lift()
} catch { /* не мешаем игре */ }

type Unsubscribe = () => void

function subscribe<T>(channel: string, cb: (payload: T) => void): Unsubscribe {
  if (typeof cb !== "function") throw new TypeError("callback must be a function")
  const listener = (_e: IpcRendererEvent, payload: T) => {
    try {
      cb(payload)
    } catch (err) {
      console.error("[freakClient]", channel, err)
    }
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

// Событие о восстановлении приходит на did-finish-load — страница могла ещё не
// подписаться. Запоминаем и отдаём при подписке.
let lastRecovery: unknown = null
ipcRenderer.on("fc:crashRecovered", (_e, payload) => {
  lastRecovery = payload
})

function onCrashRecovered(cb: (info: unknown) => void): Unsubscribe {
  const unsubscribe = subscribe("fc:crashRecovered", cb)
  if (lastRecovery) {
    const payload = lastRecovery
    queueMicrotask(() => cb(payload))
  }
  return unsubscribe
}

// Окно свёрнуто или спрятано. Страница могла подписаться позже события — отдаём
// последнее «спрятано» при подписке.
let windowHidden = false
ipcRenderer.on("fc:windowVisibility", (_e, hidden: boolean) => {
  windowHidden = hidden === true
})

function onWindowVisibility(cb: (hidden: boolean) => void): Unsubscribe {
  const unsubscribe = subscribe("fc:windowVisibility", cb)
  if (windowHidden) queueMicrotask(() => cb(true))
  return unsubscribe
}

const info = ipcRenderer.sendSync("fc:info") as { clientVersion: string; platform: string; screenAudio: string }

const api = {
  apiVersion: API_VERSION,
  clientVersion: info.clientVersion,
  platform: info.platform,

  /** Esc даёт странице пользовательскую активацию: после него можно снова захватить мышь. */
  escapeGesture: true,

  /** Рация глобальной клавишей: "down" — нажали, "up" — отпустили. */
  onPtt: (cb: (state: "down" | "up") => void): Unsubscribe => subscribe("fc:ptt", cb),

  /** Мир перезагружен после падения GPU/страницы. */
  onCrashRecovered,

  /** Окно свернули или спрятали (`true`) и вернули (`false`): не рисовать кадры, пока не видно. */
  onWindowVisibility,

  /** Настройки клиента поменялись (игрок что-то переключил в окне настроек). */
  onSettingsChanged: (cb: (settings: unknown) => void): Unsubscribe => subscribe("fc:settingsChanged", cb),

  /** Статус в Discord; null — убрать. */
  setPresence: (presence: unknown): void => ipcRenderer.send("fc:setPresence", presence ?? null),

  getDiagnostics: (): Promise<unknown> => ipcRenderer.invoke("fc:getDiagnostics"),

  getSettings: (): Promise<unknown> => ipcRenderer.invoke("fc:getSettings"),

  /** Сохранить графический бэкенд; применится после relaunch(). */
  setGraphicsBackend: (backend: string): Promise<unknown> => ipcRenderer.invoke("fc:setGraphicsBackend", backend),

  /** Перезапустить клиент (после смены бэкенда). Вернёт мир на тот же адрес. */
  relaunch: (): Promise<void> => ipcRenderer.invoke("fc:relaunch"),

  /** Открыть окно настроек клиента. */
  openSettings: (): Promise<void> => ipcRenderer.invoke("fc:openSettings"),

  /** Нажать клавишу от имени клиента (доверенное событие для модов). */
  pressKey: (keyCode: string): Promise<boolean> => ipcRenderer.invoke("fc:press-key", keyCode),

  /**
   * Показ экрана: getDisplayMedia работает, звук — `screenAudio`:
   * "loopback" — уже в дорожке getDisplayMedia, "virtual-mic" — взять startScreenAudio, "none" — нет.
   */
  screenShare: true,
  screenAudio: info.screenAudio,

  /** Linux: свести звук программ (кроме клиента) в микрофон; его метка для getUserMedia или null. */
  startScreenAudio: (): Promise<{ deviceLabel: string } | null> => ipcRenderer.invoke("fc:startScreenAudio"),

  stopScreenAudio: (): Promise<void> => ipcRenderer.invoke("fc:stopScreenAudio"),
}

contextBridge.exposeInMainWorld("freakClient", Object.freeze(api))

// ---------- встроенный DJ ----------
// Раньше это был userscript для Tampermonkey. В клиенте код DJ лежит в dj/ и отдаётся главным
// процессом; в страницу он попадает через webFrame.executeJavaScript (главный мир, мимо CSP сайта).
// Сеть (семплы, alphaTab) — тоже через главный процесс: у страницы мира CORS закрыт.
// Страницу /world главный процесс определяет сам; на других страницах и при выключенном DJ вернёт null.

const toArrayBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

/** Запуск HUD в главном мире. Всё, что не клонируется (объект HUD), наружу не возвращаем. */
function prefetchMap(): void {
  const run = () => {
    if (!location.pathname.startsWith('/world')) return
    setTimeout(async () => {
      try {
        const html = await fetch(location.href, { cache: "force-cache" }).then((r) => r.text())
        const app = html.match(/assets\/app-[\w-]+\.js/)?.[0]
        if (!app) return
        const js = await fetch(new URL(app, location.origin).href, { cache: "force-cache" }).then((r) => r.text())
        const names = [...new Set(js.match(/assets\/[A-Za-z0-9_-]*(?:Map|map|Diorama|diorama)[A-Za-z0-9_-]*\.js/g) || [])]
        for (const n of names.slice(0, 60)) {
          void fetch(new URL("/" + n, location.origin).href, { cache: "force-cache" }).catch(() => {})
        }
        console.info("[perf] prefetch карты:", names.length, "чанков")
      } catch (_) { /* карта и без этого загрузится */ }
    }, 20000)
  }
  if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", run, { once: true })
  else run()
}

/**
 * Прежняя раскладка в новой версии игры: список сверху, карта под ним.
 * Теперь это родная настройка карты в localStorage — никаких CSS-костылей.
 */
try {
  prefetchMap()
} catch (err) {
  console.error("[FreakRating]", err)
}