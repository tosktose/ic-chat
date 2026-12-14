// Cliente mínimo da API v3 do Asaas, usado pelo create-checkout e pelo asaas-webhook.
//
// A chave define o ambiente sozinha: chaves de sandbox começam com "$aact_hmlg_" e as de
// produção com "$aact_prod_". Assim não há como apontar a chave de um ambiente para a URL do outro.

export type AsaasEnv = 'sandbox' | 'production'

export interface Asaas {
  env: AsaasEnv
  request<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T }>
}

export function asaasEnv(apiKey: string): AsaasEnv {
  return apiKey.startsWith('$aact_hmlg_') ? 'sandbox' : 'production'
}

export function asaasClient(apiKey: string): Asaas {
  const env = asaasEnv(apiKey)
  const base = env === 'sandbox' ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3'
  return {
    env,
    async request(method, path, body) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          access_token: apiKey,
          'User-Agent': 'icchat',
          'content-type': 'application/json',
          accept: 'application/json'
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      const text = await res.text()
      let data: unknown = {}
      try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text.slice(0, 400) } }
      return { ok: res.ok, status: res.status, data: data as never }
    }
  }
}

/** Primeira mensagem de erro que o Asaas devolveu, para log. */
export function asaasError(data: unknown): string {
  const errors = (data as { errors?: { code?: string; description?: string }[] })?.errors
  if (Array.isArray(errors) && errors.length) return errors.map((e) => `${e.code ?? ''} ${e.description ?? ''}`.trim()).join('; ')
  return JSON.stringify(data).slice(0, 300)
}

/** Ciclo de cobrança do Asaas para a duração do plano em dias. null = não tem ciclo equivalente. */
export function cycleForDays(days: number): string | null {
  const map: Record<number, string> = {
    7: 'WEEKLY', 14: 'BIWEEKLY', 15: 'BIWEEKLY', 30: 'MONTHLY', 31: 'MONTHLY', 60: 'BIMONTHLY',
    90: 'QUARTERLY', 180: 'SEMIANNUALLY', 365: 'YEARLY', 366: 'YEARLY'
  }
  return map[days] ?? null
}

/** Data de hoje no fuso de São Paulo, no formato que o Asaas espera (AAAA-MM-DD). */
export function todaySaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/** Só dígitos; aceita CPF (11) ou CNPJ (14) com dígitos verificadores válidos. */
export function cleanCpfCnpj(raw: unknown): string | null {
  const d = String(raw ?? '').replace(/\D/g, '')
  if (d.length === 11) return validCpf(d) ? d : null
  if (d.length === 14) return validCnpj(d) ? d : null
  return null
}

function validCpf(d: string): boolean {
  if (/^(\d)\1{10}$/.test(d)) return false
  const calc = (len: number) => {
    let sum = 0
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i)
    const r = (sum * 10) % 11
    return r === 10 ? 0 : r
  }
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10])
}

function validCnpj(d: string): boolean {
  if (/^(\d)\1{13}$/.test(d)) return false
  const calc = (len: number) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    let sum = 0
    for (let i = 0; i < len; i++) sum += Number(d[i]) * weights[i]
    const r = sum % 11
    return r < 2 ? 0 : 11 - r
  }
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13])
}

/** Comparação de texto em tempo constante (para o token do webhook). */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return diff === 0
}
