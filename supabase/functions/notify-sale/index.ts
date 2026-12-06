// Supabase Edge Function: notify-sale
// Avisa por WhatsApp (Evolution API) a cada venda registrada no PDV:
//   - a LOJA (STORE_WHATSAPP), se configurada;
//   - o CLIENTE, quando a venda é FIADO (pendente) e tem telefone.
// Lê a venda no banco com service role; o PDV só informa o saleId.
//
// Deploy:  supabase functions deploy notify-sale
// Segredos: EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE, STORE_WHATSAPP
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

const PAY_LABEL: Record<string, string> = {
  dinheiro: 'Dinheiro', pix: 'Pix', credito: 'Crédito', debito: 'Débito', fiado: 'Fiado', cartao: 'Cartão',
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

/** Mensagem para a LOJA sobre a venda do PDV. */
function storeMsg(sale: Record<string, unknown>, list: string): string {
  const num = String(sale.number ?? '').padStart(6, '0')
  const pay = PAY_LABEL[String(sale.payment_method)] ?? String(sale.payment_method)
  const pending = String(sale.status) === 'pending'
  const head = pending ? '🧾 *Venda FIADO (pendente)*' : '🧾 *Nova venda no PDV*'
  const buyer = sale.customer_name
    ? `\nComprador: ${sale.customer_name}${sale.customer_phone ? ` (${sale.customer_phone})` : ''}`
    : ''
  return `${head}\nVenda nº ${num}\nOperador: ${sale.operator_email ?? '—'}\n${list}\n*Total:* ${BRL(Number(sale.total))}\nPagamento: ${pay}${pending ? ' — *PENDENTE DE RECEBIMENTO*' : ''}${buyer}`
}

/** Mensagem para o CLIENTE sobre a compra no fiado. */
function fiadoCustomerMsg(sale: Record<string, unknown>, list: string): string {
  const num = String(sale.number ?? '').padStart(6, '0')
  const firstName = sale.customer_name ? String(sale.customer_name).trim().split(/\s+/)[0] : ''
  const hi = firstName ? `Olá ${firstName}! ` : ''
  return `🧾 *Martinica Store*\n${hi}Registramos a sua compra:\nVenda nº ${num}\n${list}\n*Total:* ${BRL(Number(sale.total))}\nNosso PIX é lojamartinicaoficial@gmail.com, assim que fizer o pagamento nos envie o comprovante. Obrigado 🧡`
}

/** Mensagem de COBRANÇA do fiado (lembrete de pagamento), enviada ao cliente. */
function chargeCustomerMsg(sale: Record<string, unknown>, list: string): string {
  const num = String(sale.number ?? '').padStart(6, '0')
  const firstName = sale.customer_name ? String(sale.customer_name).trim().split(/\s+/)[0] : ''
  const hi = firstName ? `Olá ${firstName}! ` : ''
  return `💰 *Martinica Store*\n${hi}Passando para lembrar do seu pagamento pendente (venda nº ${num}):\n${list}\n*Total em aberto:* ${BRL(Number(sale.total))}\nNosso PIX é lojamartinicaoficial@gmail.com, assim que fizer o pagamento nos envie o comprovante. Obrigado 🧡`
}

/** Cobrança CONSOLIDADA: lembra o cliente de várias compras pendentes, com os
 * produtos de cada venda. `itemsBySale` mapeia id da venda → linhas dos itens. */
function consolidatedChargeMsg(
  sales: Array<Record<string, unknown>>,
  itemsBySale: Record<string, string>,
): string {
  const first = sales[0]
  const firstName = first?.customer_name ? String(first.customer_name).trim().split(/\s+/)[0] : ''
  const hi = firstName ? `Olá ${firstName}! ` : ''
  const blocks = sales
    .map((s) => {
      const num = String(s.number ?? '').padStart(6, '0')
      const items = itemsBySale[String(s.id)] ?? ''
      return `*Venda nº ${num}* — ${BRL(Number(s.total))}${items ? `\n${items}` : ''}`
    })
    .join('\n\n')
  const total = sales.reduce((a, s) => a + Number(s.total), 0)
  const n = sales.length
  return `💰 *Martinica Store*\n${hi}Você tem ${n} ${n > 1 ? 'compras' : 'compra'} pendente${n > 1 ? 's' : ''} de pagamento:\n\n${blocks}\n\n*Total em aberto:* ${BRL(total)}\nNosso PIX é lojamartinicaoficial@gmail.com, assim que fizer o pagamento nos envie o comprovante. Obrigado 🧡`
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // Só a equipe registra venda: confere o JWT do chamador.
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: userData } = await supabase.auth.getUser(jwt)
    const uid = userData?.user?.id
    if (!uid) return json({ sent: false, error: 'unauthorized' }, 401)
    const { data: adminRow } = await supabase.from('admins').select('id').eq('id', uid).maybeSingle()
    if (!adminRow) return json({ sent: false, error: 'forbidden' }, 403)

    const { saleId, saleIds, charge } = await req.json()

    // Cobrança CONSOLIDADA: várias vendas fiadas de um mesmo cliente.
    if (charge && Array.isArray(saleIds) && saleIds.length) {
      const { data: sales } = await supabase.from('sales').select('*').in('id', saleIds)
      const pend = (sales ?? [])
        .filter((s) => String(s.payment_method) === 'fiado' && String(s.status) === 'pending')
        .sort((a, b) => Number(a.number) - Number(b.number))
      if (!pend.length) return json({ sent: false, error: 'nao-fiado-pendente' })
      const phone = String(pend.find((s) => s.customer_phone)?.customer_phone ?? '')
      if (!phone) return json({ sent: false, error: 'sem-telefone' })
      // Itens de cada venda, para listar os produtos na cobrança.
      const { data: itemRows } = await supabase
        .from('sale_items')
        .select('sale_id, name, size, quantity')
        .in('sale_id', pend.map((s) => s.id))
      const itemsBySale: Record<string, string> = {}
      for (const s of pend) {
        itemsBySale[String(s.id)] = (itemRows ?? [])
          .filter((i) => String(i.sale_id) === String(s.id))
          .map((i) => `• ${i.quantity}x ${i.name}${i.size ? ` (${i.size})` : ''}`)
          .join('\n')
      }
      try {
        await sendWhatsApp(phone, consolidatedChargeMsg(pend, itemsBySale))
        return json({ sent: true, customerSent: true, count: pend.length })
      } catch (e) {
        const m = (e as Error).message
        return json({ sent: false, error: m === 'evolution-not-configured' ? 'WhatsApp (Evolution API) não configurado.' : m })
      }
    }

    if (!saleId) return json({ sent: false, error: 'saleId é obrigatório.' }, 400)

    const { data: sale } = await supabase.from('sales').select('*').eq('id', saleId).single()
    if (!sale) return json({ sent: false, error: 'venda não encontrada' })
    const { data: itemRows } = await supabase.from('sale_items').select('*').eq('sale_id', saleId)
    const list = (itemRows ?? [])
      .map((i) => `• ${i.quantity}x ${i.name}${i.size ? ` (${i.size})` : ''}`)
      .join('\n')

    // Modo COBRANÇA: só envia o lembrete de pagamento ao cliente (fiado pendente).
    if (charge) {
      if (String(sale.payment_method) !== 'fiado' || String(sale.status) !== 'pending') {
        return json({ sent: false, error: 'nao-fiado-pendente' })
      }
      if (!sale.customer_phone) return json({ sent: false, error: 'sem-telefone' })
      try {
        await sendWhatsApp(String(sale.customer_phone), chargeCustomerMsg(sale, list))
        return json({ sent: true, customerSent: true })
      } catch (e) {
        const m = (e as Error).message
        return json({ sent: false, error: m === 'evolution-not-configured' ? 'WhatsApp (Evolution API) não configurado.' : m })
      }
    }

    let storeSent = false
    let customerSent = false
    let lastError: string | null = null

    // 1) Aviso para a LOJA (se o número estiver configurado).
    const store = Deno.env.get('STORE_WHATSAPP')
    if (store) {
      try {
        await sendWhatsApp(store, storeMsg(sale, list))
        storeSent = true
      } catch (e) {
        const m = (e as Error).message
        if (m !== 'evolution-not-configured') lastError = m
      }
    }

    // 2) Aviso para o CLIENTE quando a venda é FIADO (pendente) e tem telefone.
    const isFiado = String(sale.payment_method) === 'fiado' && String(sale.status) === 'pending'
    if (isFiado && sale.customer_phone) {
      try {
        await sendWhatsApp(String(sale.customer_phone), fiadoCustomerMsg(sale, list))
        customerSent = true
      } catch (e) {
        lastError = (e as Error).message
      }
    }

    return json({ sent: storeSent || customerSent, storeSent, customerSent, error: lastError })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[notify-sale]', message)
    return json({ sent: false, error: message })
  }
})
