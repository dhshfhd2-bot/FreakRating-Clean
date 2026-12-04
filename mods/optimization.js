// Мод оптимизации: греем кэш чанков карты, чтобы карта открывалась быстрее.
// Без изменения devicePixelRatio — графика не ломается.
(() => {
  if (!location.pathname.startsWith('/world')) return
  setTimeout(async () => {
    try {
      const html = await fetch(location.href, { cache: 'force-cache' }).then((r) => r.text())
      const app = html.match(/assets\/app-[\w-]+\.js/)?.[0]
      if (!app) return
      const js = await fetch(new URL(app, location.origin).href, { cache: 'force-cache' }).then((r) => r.text())
      const names = [...new Set(js.match(/assets\/[A-Za-z0-9_-]*(?:Map|map|Diorama|diorama)[A-Za-z0-9_-]*\.js/g) || [])]
      for (const n of names.slice(0, 60)) {
        void fetch(new URL('/' + n, location.origin).href, { cache: 'force-cache' }).catch(() => {})
      }
      console.info('[mod:optimization] prefetch:', names.length)
    } catch (_) { /* карта загрузится и без этого */ }
  }, 20000)
})()
