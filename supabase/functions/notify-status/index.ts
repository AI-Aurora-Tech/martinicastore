// Supabase Edge Function: notify-status
// Avisa o CLIENTE por WHATSAPP (Evolution API) quando o status do pedido muda.
// Lê o pedido no banco com a service role — o painel só informa orderId + status.
//
// Deploy:  supabase functions deploy notify-status
// Segredos (Dashboard → Edge Functions → Secrets, ou `supabase secrets set`):
//   EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE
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

const isPickup = (o: Record<string, unknown>) => String(o.shipping_service ?? '') === 'RETIRADA'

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

/** Mensagem para o cliente conforme o novo status do pedido. */
function statusMessage(o: Record<string, unknown>, status: string): string | null {
  const num = String(o.number ?? '').padStart(6, '0')
  const firstName = o.customer_name ? String(o.customer_name).trim().split(/\s+/)[0] : ''
  const hi = firstName ? `Olá ${firstName}! ` : ''
  const total = BRL(Number(o.total))
  const pickup = isPickup(o)
  const service = String(o.shipping_service ?? '')
  const days = o.shipping_days ? `${o.shipping_days}` : '?'

  switch (status) {
    case 'paid':
      return `✅ *Martinica Store*\n${hi}O pagamento do seu pedido *nº ${num}* foi confirmado (${total}).\n${pickup ? 'Vamos separar e avisamos quando estiver pronto para retirada. 🧡' : 'Já estamos preparando o envio. 🧡'}`
    case 'ready_pickup':
      return `🏬 *Martinica Store*\n${hi}Seu pedido *nº ${num}* está *pronto para retirada* na loja! 🎉\nLeve um documento com foto. Retirada aos Sáb. e Dom., das 8h às 15h.\nTe esperamos! 🧡`
    case 'shipped':
      return `📦 *Martinica Store*\n${hi}Seu pedido *nº ${num}* foi *enviado*${service && service !== 'RETIRADA' ? ` via ${service}` : ''}.\nPrazo estimado: até ${days} dias úteis. 🧡`
    case 'delivered':
      return `🎉 *Martinica Store*\n${hi}Seu pedido *nº ${num}* foi ${pickup ? 'retirado' : 'entregue'}.\nObrigado pela compra! Qualquer dúvida, é só chamar. 🧡`
    case 'canceled':
      return `⚠️ *Martinica Store*\n${hi}Seu pedido *nº ${num}* foi *cancelado*.\nSe tiver qualquer dúvida ou quiser refazer a compra, fale com a gente. 🧡`
    case 'pending':
      return null // Volta para pendente não gera aviso ao cliente.
    default:
      return null
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { orderId, status } = await req.json()
    if (!orderId || !status) {
      return new Response(JSON.stringify({ error: 'orderId e status são obrigatórios.' }), {
        status: 400, headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: order, error: oErr } = await supabase.from('orders').select('*').eq('id', orderId).single()
    if (oErr || !order) throw oErr ?? new Error('Pedido não encontrado.')

    const phone = String(order.customer_phone ?? '')
    if (!phone) {
      return new Response(JSON.stringify({ ok: true, whatsappSent: false, reason: 'sem-telefone' }), {
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    const message = statusMessage(order, String(status))
    if (!message) {
      return new Response(JSON.stringify({ ok: true, whatsappSent: false, reason: 'status-sem-aviso' }), {
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    try {
      await sendWhatsApp(phone, message)
    } catch (e) {
      const msg = (e as Error).message
      const code = msg === 'evolution-not-configured' ? 'WhatsApp (Evolution API) não configurado.' : msg
      return new Response(JSON.stringify({ error: code }), {
        status: 500, headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({ ok: true, whatsappSent: true }), {
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[notify-status]', message)
    return new Response(JSON.stringify({ error: message }), {
      status: 500, headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
})
