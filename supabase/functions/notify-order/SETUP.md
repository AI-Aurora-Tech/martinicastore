# Notificação de pedido por WhatsApp (Evolution API)

As Edge Functions `notify-order` (pedido recebido) e `notify-status` (mudança
de status do pedido) avisam a **loja** e/ou o **cliente** por WhatsApp usando a
[Evolution API](https://doc.evolution-api.com/) (auto-hospedada).

---

## Parte 1 — Evolution API

1. Suba a **Evolution API** num servidor com **URL pública HTTPS**.
2. Crie uma **instância** e **conecte o WhatsApp** da loja (QR Code:
   WhatsApp → Aparelhos conectados).
3. Anote:
   - **URL base** da API (`EVOLUTION_API_URL`, ex.: `https://evo.sualoja.com`)
   - **API Key** (`EVOLUTION_API_KEY`)
   - **Nome da instância** (`EVOLUTION_INSTANCE`)

> O envio usa `POST {EVOLUTION_API_URL}/message/sendText/{EVOLUTION_INSTANCE}`
> com header `apikey` e corpo `{ "number": "...", "text": "..." }`
> (formato da Evolution API v2).

---

## Parte 2 — Publicar as funções

### Opção A — CLI

```bash
supabase functions deploy notify-order
supabase functions deploy notify-status
supabase secrets set EVOLUTION_API_URL=https://evo.sualoja.com
supabase secrets set EVOLUTION_API_KEY=xxxxxxxx
supabase secrets set EVOLUTION_INSTANCE=martinica
supabase secrets set STORE_WHATSAPP=5511988887777   # número da loja (só dígitos, DDI+DDD)
```

### Opção B — Dashboard (sem CLI)

1. **Edge Functions → Create a function** → crie **`notify-order`** e
   **`notify-status`**, colando o conteúdo de cada `index.ts` → **Deploy**.
2. **Edge Functions → Secrets** → adicione `EVOLUTION_API_URL`,
   `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE` e `STORE_WHATSAPP`.

> `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` já existem automaticamente.
> Os mesmos segredos valem para as duas funções (são do projeto).

---

## Parte 3 — Testar

1. Faça um pedido na loja informando um **WhatsApp** válido no cadastro.
2. A loja (`STORE_WHATSAPP`) recebe o aviso do pedido e o cliente recebe a
   confirmação. Mude o status do pedido em **Gestão → Pedidos** e o cliente
   recebe o aviso do novo status.
3. Logs/erros: **Edge Functions → (função) → Logs**.

## Problemas comuns

| Sintoma | Causa | Solução |
|--------|-------|---------|
| "Failed to send a request to the Edge Function" | função não publicada | faça o deploy de `notify-order` / `notify-status` |
| `WhatsApp (Evolution API) não configurado` | faltam segredos | configure `EVOLUTION_*` (e `STORE_WHATSAPP` para o aviso da loja) |
| `Evolution 4xx/5xx` nos logs | instância desconectada, URL/instância/API key errada | reconecte o QR Code / confira URL, instância e API key |
| Cliente não recebe | pedido sem telefone | o WhatsApp é obrigatório no cadastro; confira o número |

> A compra e a troca de status nunca travam por causa da notificação: tudo é
> gravado mesmo que o WhatsApp falhe, e a tela avisa o motivo.
