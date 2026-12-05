// Supabase Edge Function: notify-order
// Notifica o pedido por WHATSAPP (Evolution API). Lê o pedido no banco com a
// service role — o cliente só informa o orderId. Avisa a LOJA e o CLIENTE.
//
// Deploy:  supabase functions deploy notify-order
// Segredos (Dashboard → Edge Functions → Secrets, ou `supabase secrets set`):
//   EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE
//   STORE_WHATSAPP   (número da loja p/ receber aviso de cada pedido)
// (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem no ambiente da função.)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const BRL = (n: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(n) || 0)

const onlyDigits = (s: string) => (s || '').replace(/\D/g, '')

/** Normaliza o telefone para o WhatsApp: garante o DDI 55 em números BR
 * (DDD + número, 10 ou 11 dígitos). Mantém JIDs e números já internacionais. */
function waNumber(phone: string): string {
  const raw = (phone || '').trim()
  if (/@(g\.us|s\.whatsapp\.net)$/i.test(raw)) return raw
  const d = onlyDigits(raw)
  if (!d) return ''
  if (raw.startsWith('+')) return d
  if (d.length === 10 || d.length === 11) return `55${d}`
  return d
}

function orderAddress(o: Record<string, unknown>): string {
  return [
    o.ship_street, o.ship_number, o.ship_complement, o.ship_neighborhood,
    o.ship_city && `${o.ship_city} - ${o.ship_uf ?? ''}`, o.ship_cep,
  ].filter(Boolean).join(', ')
}

async function sendWhatsApp(phone: string, message: string) {
  const base = (Deno.env.get('EVOLUTION_API_URL') || '').replace(/\/+$/, '')
  const apikey = Deno.env.get('EVOLUTION_API_KEY')
  const instance = Deno.env.get('EVOLUTION_INSTANCE')
  const to = waNumber(phone)
  if (!base || !apikey || !instance || !to) throw new Error('evolution-not-configured')
  const res = await fetch(`${base}/message/sendText/${instance}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey },
    body: JSON.stringify({ number: to, text: message }),
  })
  if (!res.ok) throw new Error(`Evolution ${res.status}: ${await res.text()}`)
}

const isPickup = (o: Record<string, unknown>) => String(o.shipping_service ?? '') === 'RETIRADA'

function forStore(o: Record<string, unknown>, items: Array<Record<string, unknown>>): string {
  const num = String(o.number ?? '').padStart(6, '0')
  const list = items.map((i) => `• ${i.quantity}x ${i.name}`).join('\n')
  const entrega = isPickup(o) ? 'Retirada na loja' : String(o.shipping_service ?? '—')
  const local = isPickup(o) ? 'Retirada na loja' : (orderAddress(o) || '—')
  return `🛒 *Novo pedido nº ${num}*\nCliente: ${o.customer_name ?? '—'}\nWhatsApp: ${o.customer_phone ?? '—'}\n${list}\n*Total:* ${BRL(Number(o.total))}\nEntrega: ${entrega}\n📍 ${local}`
}
function forCustomer(o: Record<string, unknown>): string {
  const num = String(o.number ?? '').padStart(6, '0')
  const firstName = o.customer_name ? String(o.customer_name).trim().split(/\s+/)[0] : ''
  const greet = firstName ? `Olá ${firstName}, recebemos` : 'Recebemos'
  const entrega = isPickup(o)
    ? 'Retirada na loja (Sáb. e Dom., das 8h às 15h)'
    : `${o.shipping_service ?? '—'} (até ${o.shipping_days ?? '?'} dias úteis)`
  return `✅ *Martinica Store*\n${greet} seu pedido *nº ${num}*!\nTotal: ${BRL(Number(o.total))}\nEntrega: ${entrega}.\nObrigado pela compra! 🧡`
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { orderId } = await req.json()
    if (!orderId) {
      return new Response(JSON.stringify({ error: 'orderId é obrigatório.' }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } })
    }
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: order, error: oErr } = await supabase.from('orders').select('*').eq('id', orderId).single()
    if (oErr || !order) throw oErr ?? new Error('Pedido não encontrado.')
    const { data: items } = await supabase.from('order_items').select('*').eq('order_id', orderId)
    const list = items ?? []

    let whatsappSent = false
    let lastError: string | null = null

    const storeWa = Deno.env.get('STORE_WHATSAPP')
    try {
      if (storeWa) { await sendWhatsApp(storeWa, forStore(order, list)); whatsappSent = true }
    } catch (e) {
      if (String((e as Error).message) !== 'evolution-not-configured') lastError = (e as Error).message
    }
    if (order.customer_phone) {
      try { await sendWhatsApp(String(order.customer_phone), forCustomer(order)); whatsappSent = true }
      catch (e) { lastError = (e as Error).message }
    }

    if (!whatsappSent) {
      return new Response(
        JSON.stringify({ error: lastError ?? 'WhatsApp (Evolution API) não configurado.' }),
        { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ ok: true, whatsappSent }), { headers: { ...cors, 'Content-Type': 'application/json' } })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[notify-order]', message)
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } })
  }
})
