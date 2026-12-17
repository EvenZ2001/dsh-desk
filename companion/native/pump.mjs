// All HWNDs on the JS thread share one message queue. Drain it once, even
// when an input bar and several pinned panels are open at the same time.
const clients = new Set()
let timer
export function registerPump(client) {
  clients.add(client)
  if (!timer) {
    timer = setInterval(() => {
      for (const item of clients) {
        try { item.poll?.() } catch (error) { item.onError?.(error) }
      }
      const first = clients.values().next().value
      try { first?.drain() } catch (error) { first.onError?.(error) }
    }, 8)
    timer.unref?.()
  }
  return () => {
    clients.delete(client)
    if (!clients.size) { clearInterval(timer); timer = null }
  }
}
