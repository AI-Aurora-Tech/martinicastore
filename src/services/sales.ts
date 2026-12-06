import { isSupabaseConfigured, supabase } from '../lib/supabase'
import type { Operator } from './auth'
import { appendSale } from './localStore'

export interface SaleItemInput {
  productId: string
  name: string
  unitPrice: number
  unitCost: number
  quantity: number
  /** Variação vendida (para abater o estoque da variação certa). */
  size?: string
}

export type SalePayment = 'dinheiro' | 'pix' | 'credito' | 'debito' | 'fiado'

export interface SaleInput {
  operator: Operator
  subtotal: number
  discount: number
  total: number
  payment: SalePayment
  received: number
  change: number
  installments: number
  /** 'paid' (padrão) ou 'pending' (fiado — pendente de recebimento). */
  status?: 'paid' | 'pending'
  /** Comprador (obrigatório no fiado). */
  customerName?: string
  customerPhone?: string
  items: SaleItemInput[]
}

export interface SaleResult {
  number: number | null
  id: string | null
  error: string | null
}

/**
 * Registra uma venda do PDV. No modo Supabase grava em `sales` + `sale_items`
 * e retorna o número sequencial gerado pelo banco. No modo demo, registra a
 * venda localmente (para os relatórios) e gera o número.
 */
export async function createSale(input: SaleInput): Promise<SaleResult> {
  if (!isSupabaseConfigured || !supabase) {
    const number = appendSale({
      createdAt: new Date().toISOString(),
      subtotal: input.subtotal,
      discount: input.discount,
      total: input.total,
      payment: input.payment,
      operatorEmail: input.operator.email,
      status: input.status ?? 'paid',
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      items: input.items.map((i) => ({
        productId: i.productId,
        name: i.name,
        unitPrice: i.unitPrice,
        unitCost: i.unitCost,
        quantity: i.quantity,
      })),
    })
    return { number, id: null, error: null }
  }

  try {
    const { data, error } = await supabase
      .from('sales')
      .insert({
        operator_id: input.operator.id,
        operator_email: input.operator.email,
        subtotal: input.subtotal,
        discount: input.discount,
        total: input.total,
        payment_method: input.payment,
        received: input.received,
        change: input.change,
        installments: input.installments,
        status: input.status ?? 'paid',
        customer_name: input.customerName ?? null,
        customer_phone: input.customerPhone ?? null,
      })
      .select('id, number')
      .single()

    if (error || !data) throw error ?? new Error('Falha ao criar venda.')

    const items = input.items.map((i) => ({
      sale_id: data.id,
      product_id: i.productId,
      name: i.name,
      size: i.size ?? null,
      unit_price: i.unitPrice,
      unit_cost: i.unitCost,
      quantity: i.quantity,
      line_total: i.unitPrice * i.quantity,
    }))
    const { error: itemsError } = await supabase.from('sale_items').insert(items)
    if (itemsError) throw itemsError

    return { number: data.number as number, id: data.id as string, error: null }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao registrar venda.'
    console.error('[sales] erro ao gravar venda:', err)
    return { number: null, id: null, error: message }
  }
}

/**
 * Avisa a LOJA (WhatsApp) sobre uma venda do PDV, via Edge Function notify-sale.
 * Best-effort: nunca quebra o fluxo do caixa. No modo demo, não faz nada.
 */
export async function notifySale(saleId: string | null): Promise<void> {
  if (!isSupabaseConfigured || !supabase || !saleId) return
  try {
    await supabase.functions.invoke('notify-sale', { body: { saleId } })
  } catch (err) {
    console.warn('[sales] aviso de venda por WhatsApp falhou:', err)
  }
}

/**
 * Envia uma COBRANÇA do fiado ao cliente pelo WhatsApp (lembrete de pagamento),
 * via Edge Function notify-sale (modo charge). Retorna o resultado para a tela.
 */
export async function chargeFiado(saleId: string | null): Promise<{ sent: boolean; error: string | null }> {
  if (!isSupabaseConfigured || !supabase || !saleId) return { sent: false, error: 'demo' }
  try {
    const { data, error } = await supabase.functions.invoke('notify-sale', {
      body: { saleId, charge: true },
    })
    if (error) {
      let detail = error.message
      const ctx = (error as { context?: unknown }).context
      if (ctx && typeof (ctx as Response).json === 'function') {
        try {
          const body = await (ctx as Response).json()
          if (body?.error) detail = body.error
        } catch {
          /* corpo não-JSON */
        }
      }
      return { sent: false, error: detail }
    }
    const d = data as { sent?: boolean; error?: string } | null
    return { sent: Boolean(d?.sent), error: d?.sent ? null : (d?.error ?? 'falha ao enviar') }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao enviar a cobrança.'
    return { sent: false, error: message }
  }
}

/**
 * Cobrança consolidada: envia ao cliente um único WhatsApp com várias vendas
 * fiadas pendentes. Retorna { sent, error, count }.
 */
export async function chargeFiadoMany(
  saleIds: string[],
): Promise<{ sent: boolean; error: string | null; count: number }> {
  if (!isSupabaseConfigured || !supabase || saleIds.length === 0) {
    return { sent: false, error: 'demo', count: 0 }
  }
  try {
    const { data, error } = await supabase.functions.invoke('notify-sale', {
      body: { saleIds, charge: true },
    })
    if (error) {
      let detail = error.message
      const ctx = (error as { context?: unknown }).context
      if (ctx && typeof (ctx as Response).json === 'function') {
        try {
          const body = await (ctx as Response).json()
          if (body?.error) detail = body.error
        } catch {
          /* corpo não-JSON */
        }
      }
      return { sent: false, error: detail, count: 0 }
    }
    const d = data as { sent?: boolean; error?: string; count?: number } | null
    return {
      sent: Boolean(d?.sent),
      error: d?.sent ? null : (d?.error ?? 'falha ao enviar'),
      count: Number(d?.count ?? 0),
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao enviar a cobrança.'
    return { sent: false, error: message, count: 0 }
  }
}
