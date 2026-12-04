-- Novo status de pedido: "ready_pickup" (Pronto para retirada).
-- Usado nos pedidos cuja forma de entrega é Retirada na loja (shipping_service = 'RETIRADA').
-- Atualiza o CHECK da coluna status para aceitar o novo valor.

alter table public.orders drop constraint if exists orders_status_check;

alter table public.orders
  add constraint orders_status_check
  check (status in ('pending', 'paid', 'shipped', 'delivered', 'canceled', 'ready_pickup'));
