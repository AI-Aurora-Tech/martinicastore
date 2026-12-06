import { useEffect, useMemo, useState } from 'react'
import { BRL } from '../data/products'
import {
  listTransactions,
  updateOrderStatus,
  updateSalePhone,
  type OrderStatus,
  type Transaction,
} from '../services/management'
import { notifyOrderStatus } from '../services/notify'
import { chargeFiado, chargeFiadoMany } from '../services/sales'
import { pdfKpis, pdfSection, pdfTable, printReport } from '../services/exportPdf'
import { useCatalog } from '../context/CatalogContext'

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Pago',
  ready_pickup: 'Pronto para retirada',
  shipped: 'Enviado',
  delivered: 'Entregue',
  canceled: 'Cancelado',
  concluida: 'Concluída',
}

// Lista usada no filtro (todos os status possíveis).
const STATUS_FLOW: OrderStatus[] = ['pending', 'paid', 'ready_pickup', 'shipped', 'delivered', 'canceled']
// Fluxo por forma de entrega: retirada na loja usa "Pronto para retirada";
// envio pelos Correios usa "Enviado".
const DELIVERY_FLOW: OrderStatus[] = ['pending', 'paid', 'shipped', 'delivered', 'canceled']
const PICKUP_FLOW: OrderStatus[] = ['pending', 'paid', 'ready_pickup', 'delivered', 'canceled']
const isPickup = (t: Transaction) => t.shippingService === 'RETIRADA'
const flowFor = (t: Transaction): OrderStatus[] => (isPickup(t) ? PICKUP_FLOW : DELIVERY_FLOW)

const PAYMENT_LABEL: Record<string, string> = {
  dinheiro: 'Dinheiro', cartao: 'Cartão', credito: 'Crédito', debito: 'Débito',
  fiado: 'Fiado', pix: 'Pix', boleto: 'Boleto',
}

function when(iso: string) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('pt-BR')
}

export function Orders() {
  const { restoreStockLocal } = useCatalog()
  const [txs, setTxs] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<'todos' | 'Loja' | 'PDV'>('todos')
  const [status, setStatus] = useState<'todos' | OrderStatus>('todos')
  const [nameQuery, setNameQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [showFiados, setShowFiados] = useState(false)
  const [selSales, setSelSales] = useState<Set<string>>(new Set())

  function load() {
    setLoading(true)
    setError(null)
    listTransactions()
      .then((r) => setTxs(r.txs))
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar pedidos.'))
      .finally(() => setLoading(false))
  }
  useEffect(() => load(), [])

  const filtered = useMemo(() => {
    const q = nameQuery.trim().toLowerCase()
    return txs.filter(
      (t) =>
        (kind === 'todos' || t.kind === kind) &&
        (status === 'todos' || t.status === status) &&
        (q === '' ||
          t.who.toLowerCase().includes(q) ||
          (t.email ?? '').toLowerCase().includes(q) ||
          (t.phone ?? '').toLowerCase().includes(q) ||
          String(t.number).padStart(6, '0').includes(q)),
    )
  }, [txs, kind, status, nameQuery])

  const stats = useMemo(() => {
    const loja = txs.filter((t) => t.kind === 'Loja')
    return {
      total: txs.length,
      pendentes: loja.filter((t) => t.status === 'pending').length,
      fiado: txs.filter((t) => t.kind === 'PDV' && t.payment === 'fiado' && t.status === 'pending').length,
      pdv: txs.filter((t) => t.kind === 'PDV').length,
    }
  }, [txs])

  // Fiados do PDV ainda pendentes, agrupados por comprador (telefone ou nome).
  // Respeita a busca por nome/telefone/nº: filtre por um cliente e veja só as
  // pendências dele para selecionar e cobrar de uma vez.
  const fiadoGroups = useMemo(() => {
    const q = nameQuery.trim().toLowerCase()
    const pend = txs.filter(
      (t) =>
        t.kind === 'PDV' &&
        t.payment === 'fiado' &&
        t.status === 'pending' &&
        (q === '' ||
          t.who.toLowerCase().includes(q) ||
          (t.phone ?? '').toLowerCase().includes(q) ||
          String(t.number).padStart(6, '0').includes(q)),
    )
    const map = new Map<string, { key: string; name: string; phone?: string; sales: Transaction[]; total: number }>()
    for (const t of pend) {
      const digits = (t.phone ?? '').replace(/\D/g, '')
      const key = digits || `name:${t.who.trim().toLowerCase()}`
      const g = map.get(key) ?? { key, name: t.who, phone: t.phone, sales: [], total: 0 }
      if (!g.phone && t.phone) g.phone = t.phone
      g.sales.push(t)
      g.total += t.total
      map.set(key, g)
    }
    return [...map.values()].sort((a, b) => b.total - a.total)
  }, [txs, nameQuery])

  // Por padrão, todas as vendas fiadas pendentes vêm marcadas para cobrança.
  useEffect(() => {
    setSelSales(
      new Set(
        txs
          .filter((t) => t.kind === 'PDV' && t.payment === 'fiado' && t.status === 'pending')
          .map((t) => t.id),
      ),
    )
  }, [txs])

  function exportPdf() {
    const rows = filtered.map((t) => [
      t.kind,
      String(t.number).padStart(6, '0'),
      when(t.when),
      t.who,
      PAYMENT_LABEL[t.payment] ?? t.payment,
      STATUS_LABEL[t.status] ?? t.status,
      BRL.format(t.total),
    ])
    const totalGeral = filtered.reduce((s, t) => s + t.total, 0)
    const body =
      pdfSection(undefined, pdfKpis([
        { label: 'Transações', value: String(stats.total) },
        { label: 'Pedidos pendentes', value: String(stats.pendentes) },
        { label: 'Fiados a receber', value: String(stats.fiado) },
        { label: 'Vendas no PDV', value: String(stats.pdv) },
      ])) +
      pdfTable(
        ['Tipo', 'Nº', 'Data', 'Cliente', 'Pagamento', 'Status', 'Total'],
        rows,
        ['c', 'l', 'l', 'l', 'l', 'c', 'r'],
      ) +
      `<p style="text-align:right;font-weight:700;margin-top:4px">Total: ${BRL.format(totalGeral)}</p>`
    const parts = [
      kind === 'todos' ? 'Todos' : kind,
      status === 'todos' ? 'todos os status' : STATUS_LABEL[status] ?? status,
    ]
    printReport('Pedidos e vendas', body, parts.join(' · '))
  }

  async function changeStatus(tx: Transaction, next: OrderStatus) {
    const prevStatus = tx.status
    const wasCanceled = tx.status === 'canceled'
    setTxs((prev) => prev.map((t) => (t.id === tx.id ? { ...t, status: next } : t)))
    const { error: err } = await updateOrderStatus(tx, next)
    if (err) {
      setError(err)
      setTxs((prev) => prev.map((t) => (t.id === tx.id ? { ...t, status: tx.status } : t)))
      return
    }
    // Cancelou → devolve o estoque (no Supabase o trigger faz no banco; aqui
    // mantemos o catálogo em memória em sincronia).
    if (next === 'canceled' && !wasCanceled) {
      restoreStockLocal(
        tx.items
          .filter((i) => i.productId)
          .map((i) => ({ id: i.productId as string, quantity: i.quantity, size: i.size ?? undefined })),
      )
    }
    // Avisa o cliente por WhatsApp sobre a mudança de status (pedido da loja
    // com telefone). Best-effort: não trava nem desfaz a atualização.
    if (tx.kind === 'Loja' && tx.phone && next !== prevStatus) {
      notifyOrderStatus(tx.id, next).then(({ sent, error: nErr }) => {
        if (sent) setStatusMsg(`📲 Cliente avisado no WhatsApp: "${STATUS_LABEL[next] ?? next}".`)
        else if (nErr) setStatusMsg(`Status atualizado, mas o aviso por WhatsApp não foi enviado: ${nErr}`)
      })
    }
  }

  /** Adiciona/edita o telefone do cliente numa venda fiada (para poder cobrar). */
  async function editPhone(t: Transaction) {
    const input = window.prompt('Telefone / WhatsApp do cliente (com DDD):', t.phone ?? '')
    if (input == null) return
    const phone = input.trim()
    const { error: err } = await updateSalePhone(t, phone)
    if (err) {
      setStatusMsg(`Não consegui salvar o telefone: ${err}`)
      return
    }
    setTxs((prev) => prev.map((x) => (x.id === t.id ? { ...x, phone: phone || undefined } : x)))
    setStatusMsg(phone ? 'Telefone salvo — agora você pode cobrar pelo WhatsApp.' : 'Telefone removido.')
  }

  function toggleSel(id: string) {
    setSelSales((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  /** Cobra, num único WhatsApp, as vendas fiadas selecionadas de um cliente. */
  async function chargeGroup(g: { name: string; phone?: string; sales: Transaction[] }) {
    const ids = g.sales.filter((s) => selSales.has(s.id)).map((s) => s.id)
    if (ids.length === 0) {
      setStatusMsg('Selecione ao menos uma venda para cobrar.')
      return
    }
    if (!g.phone) {
      setStatusMsg(`"${g.name}" está sem telefone. Abra uma venda dele e use "Adicionar telefone" para poder cobrar.`)
      return
    }
    setStatusMsg(null)
    const { sent, error: err, count } = await chargeFiadoMany(ids)
    if (sent) {
      setStatusMsg(`💰 Cobrança de ${count} ${count > 1 ? 'vendas' : 'venda'} enviada para "${g.name}" no WhatsApp.`)
      return
    }
    const map: Record<string, string> = {
      demo: 'Modo demo: sem backend para enviar o WhatsApp.',
      'sem-telefone': 'Esta venda não tem telefone do cliente.',
      'nao-fiado-pendente': 'Nenhum fiado pendente nas vendas selecionadas.',
    }
    setStatusMsg(`Não consegui enviar a cobrança: ${map[err ?? ''] ?? err ?? 'motivo desconhecido'}.`)
  }

  /** Envia uma cobrança do fiado ao cliente pelo WhatsApp (lembrete). */
  async function chargeFiadoWa(t: Transaction) {
    setStatusMsg(null)
    const { sent, error: err } = await chargeFiado(t.id)
    if (sent) {
      setStatusMsg(`💰 Cobrança enviada para "${t.who}" no WhatsApp.`)
      return
    }
    const map: Record<string, string> = {
      demo: 'Modo demo: sem backend para enviar o WhatsApp.',
      'sem-telefone': 'Esta venda não tem telefone do cliente.',
      'nao-fiado-pendente': 'A cobrança só vale para um fiado ainda pendente.',
    }
    setStatusMsg(`Não consegui enviar a cobrança: ${map[err ?? ''] ?? err ?? 'motivo desconhecido'}.`)
  }

  if (loading) return <div className="reports__loading">Carregando pedidos…</div>
  if (error) {
    return (
      <div className="admin__banner admin__banner--error">
        ⚠️ {error} <button onClick={load}>tentar de novo</button>
      </div>
    )
  }

  return (
    <div className="orders">
      {statusMsg && (
        <div className="admin__banner" role="status">
          {statusMsg} <button onClick={() => setStatusMsg(null)} aria-label="Fechar">✕</button>
        </div>
      )}
      <section className="admin__stats">
        <div className="admin__stat"><strong>{stats.total}</strong><span>transações</span></div>
        <div className="admin__stat admin__stat--warn"><strong>{stats.pendentes}</strong><span>pedidos pendentes</span></div>
        <div className="admin__stat admin__stat--danger"><strong>{stats.fiado}</strong><span>fiados a receber</span></div>
        <div className="admin__stat"><strong>{stats.pdv}</strong><span>vendas no PDV</span></div>
      </section>

      <div className="admin__toolbar">
        <input
          type="search"
          className="admin__search"
          placeholder="Buscar por nome, e-mail, telefone ou nº…"
          value={nameQuery}
          onChange={(e) => setNameQuery(e.target.value)}
        />
        <div className="orders__filters">
          {(['todos', 'Loja', 'PDV'] as const).map((k) => (
            <button key={k} className={`chip ${kind === k ? 'chip--active' : ''}`} onClick={() => setKind(k)}>
              {k === 'todos' ? 'Todos' : k === 'Loja' ? '🛍️ Loja' : '🧾 PDV'}
            </button>
          ))}
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value as 'todos' | OrderStatus)}>
          <option value="todos">Todos os status</option>
          {STATUS_FLOW.map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
        <button className="reports__refresh" onClick={exportPdf} disabled={filtered.length === 0} style={{ marginLeft: 'auto' }}>⤓ Exportar PDF</button>
        <button className="reports__refresh" onClick={load}>↻ Atualizar</button>
      </div>

      {fiadoGroups.length > 0 && (() => {
        const fiadosOpen = showFiados || nameQuery.trim() !== ''
        return (
        <section className="orders__fiados">
          <button className="orders__fiados-toggle" onClick={() => setShowFiados((v) => !v)}>
            {fiadosOpen ? '▾' : '▸'} 🤝 Fiados pendentes por cliente ({fiadoGroups.length})
            {nameQuery.trim() !== '' && <span className="orders__fiados-hint"> · filtrando por "{nameQuery.trim()}"</span>}
          </button>
          {fiadosOpen && (
            <div className="orders__fiados-list">
              {fiadoGroups.map((g) => {
                const selCount = g.sales.filter((s) => selSales.has(s.id)).length
                return (
                  <div key={g.key} className="orders__fiado-group">
                    <div className="orders__fiado-group-head">
                      <strong>{g.name}</strong>
                      <span>{g.phone ? `📱 ${g.phone}` : '— sem telefone'}</span>
                      <strong>{BRL.format(g.total)}</strong>
                    </div>
                    <ul className="orders__fiado-group-sales">
                      {g.sales.map((s) => (
                        <li key={s.id}>
                          <label>
                            <input type="checkbox" checked={selSales.has(s.id)} onChange={() => toggleSel(s.id)} />
                            Venda nº {String(s.number).padStart(6, '0')} · {when(s.when)}
                          </label>
                          <span>{BRL.format(s.total)}</span>
                        </li>
                      ))}
                    </ul>
                    <button
                      className="btn btn--primary"
                      disabled={!g.phone || selCount === 0}
                      onClick={() => chargeGroup(g)}
                      title={g.phone ? 'Enviar uma cobrança com as vendas selecionadas' : 'Cliente sem telefone — adicione em uma venda'}
                    >
                      💰 Cobrar {selCount > 0 ? `${selCount} ` : ''}no WhatsApp
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </section>
        )
      })()}

      {filtered.length === 0 ? (
        <div className="reports__empty"><span>🧾</span><p>Nenhum pedido/venda por aqui ainda.</p></div>
      ) : (
        <div className="orders__list">
          {filtered.map((t) => {
            const isOpen = open === t.id
            const itemsCount = t.items.reduce((s, i) => s + i.quantity, 0)
            return (
              <div key={t.id} className="orders__card">
                <button className="orders__row" onClick={() => setOpen(isOpen ? null : t.id)}>
                  <span className={`orders__tag orders__tag--${t.kind === 'PDV' ? 'pdv' : 'loja'}`}>{t.kind}</span>
                  <span className="orders__num">nº {String(t.number).padStart(6, '0')}</span>
                  <span className="orders__who">
                    <strong>{t.who}</strong>
                    <small>{when(t.when)} · {itemsCount} {itemsCount === 1 ? 'item' : 'itens'}</small>
                  </span>
                  <span className={`orders__status orders__status--${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>
                  <strong className="orders__total">{BRL.format(t.total)}</strong>
                  <span className="orders__chevron">{isOpen ? '▲' : '▼'}</span>
                </button>

                {isOpen && (
                  <div className="orders__detail">
                    <div className="orders__detail-grid">
                      <div>
                        <h4>Itens</h4>
                        <ul className="orders__items">
                          {t.items.map((i, idx) => (
                            <li key={idx}>
                              <span>{i.quantity}x {i.name}{i.size ? ` (${i.size})` : ''}</span>
                              <span>{BRL.format(i.unitPrice * i.quantity)}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="orders__totrow"><span>Subtotal</span><span>{BRL.format(t.subtotal)}</span></div>
                        {t.kind === 'Loja' && (
                          <div className="orders__totrow">
                            <span>Frete {t.shippingService ? `(${t.shippingService})` : ''}</span>
                            <span>{t.shipping > 0 ? BRL.format(t.shipping) : 'Grátis'}</span>
                          </div>
                        )}
                        <div className="orders__totrow orders__totrow--grand"><span>Total</span><span>{BRL.format(t.total)}</span></div>
                      </div>
                      <div>
                        <h4>{t.kind === 'Loja' ? 'Cliente & entrega' : 'Venda no PDV'}</h4>
                        <p className="orders__meta">
                          <strong>{t.who}</strong>
                          {t.email && <><br />{t.email}</>}
                        </p>
                        {t.kind === 'PDV' && t.operator && t.operator !== t.who && (
                          <p className="orders__meta">Operador: {t.operator}</p>
                        )}
                        {t.phone && (
                          <p className="orders__meta">Telefone: {t.phone}</p>
                        )}
                        <p className="orders__meta">Pagamento: {PAYMENT_LABEL[t.payment] ?? t.payment}</p>
                        {t.kind === 'PDV' && t.payment === 'fiado' && (
                          t.status === 'pending' ? (
                            <div className="orders__fiado">
                              <span className="orders__status orders__status--pending">Pendente de pagamento</span>
                              <button
                                className="btn btn--primary orders__receive"
                                onClick={() => {
                                  if (confirm(`Confirmar o recebimento do fiado de "${t.who}"?`)) changeStatus(t, 'paid')
                                }}
                              >
                                ✓ Marcar como recebido
                              </button>
                              {t.phone ? (
                                <>
                                  <button
                                    className="btn btn--ghost orders__charge"
                                    onClick={() => chargeFiadoWa(t)}
                                    title="Enviar um lembrete de pagamento ao cliente pelo WhatsApp"
                                  >
                                    💰 Cobrar no WhatsApp
                                  </button>
                                  <button
                                    className="btn btn--ghost orders__phone-edit"
                                    onClick={() => editPhone(t)}
                                    title="Alterar o telefone do cliente"
                                  >
                                    ✎ telefone
                                  </button>
                                </>
                              ) : (
                                <button
                                  className="btn btn--ghost orders__phone-add"
                                  onClick={() => editPhone(t)}
                                  title="Informar o telefone do cliente para poder cobrar pelo WhatsApp"
                                >
                                  📱 Adicionar telefone p/ cobrar
                                </button>
                              )}
                            </div>
                          ) : (
                            <p className="orders__meta">✓ Fiado recebido.</p>
                          )
                        )}
                        {t.kind === 'PDV' && (
                          t.status === 'canceled' ? (
                            <p className="orders__meta">✖ Venda cancelada — estoque devolvido e valor fora do relatório.</p>
                          ) : (
                            <button
                              className="btn btn--ghost orders__cancelsale"
                              onClick={() => {
                                if (confirm(`Cancelar a venda nº ${String(t.number).padStart(6, '0')} de "${t.who}"?\n\nO estoque volta e o valor sai do relatório financeiro. A venda continua no histórico, marcada como cancelada.`)) changeStatus(t, 'canceled')
                              }}
                            >
                              ✖ Cancelar venda
                            </button>
                          )
                        )}
                        {t.kind === 'Loja' && (
                          <>
                            <p className="orders__meta">
                              Entrega: {isPickup(t) ? 'Retirada na loja' : (t.shippingService ?? '—')}
                              {!isPickup(t) && t.shippingDays ? ` · até ${t.shippingDays} dias úteis` : ''}
                            </p>
                            <p className="orders__meta">
                              📍 {isPickup(t) ? 'Retirada na loja' : (t.address ?? 'Endereço não informado')}
                            </p>
                            <label className="orders__statuschg">
                              <span>Status do pedido</span>
                              <select
                                value={flowFor(t).includes(t.status as OrderStatus) ? t.status : 'pending'}
                                onChange={(e) => changeStatus(t, e.target.value as OrderStatus)}
                              >
                                {flowFor(t).map((s) => (
                                  <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                                ))}
                              </select>
                            </label>
                            {t.phone && (
                              <p className="orders__meta orders__meta--hint">
                                📲 A cada mudança de status, o cliente é avisado no WhatsApp.
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
