// Send the clicked selection, not a live reference to the current menu. The
// helper owns all model requests; even `ask` is just a request to open a card.
export async function showSelectionCard({ action, selection, anchor, settings, current,
  resolve, verify, ocr, hostFetch, origin, resolved }) {
  const custom = settings.custom.find(item => item.id === action)
  if ((!custom && !settings.actions.includes(action)) || !current()) return
  let result = await resolve(selection)
  if (!current()) return
  if (result && selection.kind === 'drag') result = await verify(selection, result)
  if (!current()) return
  if (!result?.text?.trim() && selection.ocrRect && selection.kind === 'drag') result = await ocr(selection)
  if (!current()) return
  resolved(result)
  if (!result?.text?.trim()) return { ok: false, message: '未读到文字，请重新划词' }

  const { x, y } = anchor
  const body = {
    action, text: result.text, context: selection.context ?? '',
    ...(custom ? { customName: custom.name } : {}),
    x, y, unit: 'physical', sourceApp: selection.sourceApp ?? '',
  }
  const response = await hostFetch(origin + '/api/dsh-floating-assistant/show-card', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  })
  if (!response.ok || (await response.json())?.ok !== true) throw new Error('show-card failed: ' + response.status)
  return { ok: true }
}
