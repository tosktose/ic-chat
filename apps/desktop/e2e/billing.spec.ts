import { expect, test } from '@playwright/test'
import { mockBackend } from './backend'

const MP_URL = 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=TESTE-123'

test.describe('Assinatura', () => {
  test('mostra os três planos com o preço certo e o status do teste grátis', async ({ page }) => {
    await mockBackend(page)
    await page.goto('/assinar')
    for (const [name, price] of [['Start', '79'], ['Pro', '149'], ['Business', '299']]) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
      await expect(page.getByText(`R$ ${price}`).first()).toBeVisible()
    }
    await expect(page.getByText(/Teste grátis: \d+ dias? restantes?/).first()).toBeVisible()
  })

  test('assinar chama o servidor com o plano e leva ao link de pagamento', async ({ page }) => {
    await mockBackend(page)
    let body = ''
    await page.route('**/functions/v1/create-checkout', (r) => {
      body = r.request().postData() ?? ''
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ url: MP_URL }) })
    })
    await page.route('https://www.mercadopago.com.br/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Checkout simulado</h1>' }))
    await page.goto('/assinar')
    await page.getByRole('button', { name: 'Assinar Pro' }).click()
    await expect(page).toHaveURL(MP_URL)
    expect(JSON.parse(body)).toEqual({ plan: 'pro' }) // o navegador manda só o plano; o preço é do servidor
  })

  test('sem CPF/CNPJ cadastrado, pede o documento uma vez e segue para a fatura do Asaas', async ({ page }) => {
    await mockBackend(page)
    const bodies: Record<string, unknown>[] = []
    const INVOICE = 'https://sandbox.asaas.com/i/abc123'
    await page.route('**/functions/v1/create-checkout', (r) => {
      const b = r.request().postDataJSON() as Record<string, unknown>
      bodies.push(b)
      const ok = b.cpfCnpj === '52998224725'
      return r.fulfill({
        status: ok ? 200 : 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(ok ? { url: INVOICE } : { error: 'cpf_cnpj_obrigatorio' })
      })
    })
    await page.route('https://sandbox.asaas.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Fatura simulada</h1>' }))
    await page.goto('/assinar')
    await page.getByRole('button', { name: 'Assinar Pro' }).click()
    await expect(page.getByRole('heading', { name: 'CPF ou CNPJ para a cobrança' })).toBeVisible()
    const continuar = page.getByRole('button', { name: 'Continuar para o pagamento' })
    await expect(continuar).toBeDisabled()
    await page.getByRole('textbox', { name: 'CPF ou CNPJ' }).fill('52998224725')
    await expect(page.getByRole('textbox', { name: 'CPF ou CNPJ' })).toHaveValue('529.982.247-25')
    await continuar.click()
    await expect(page).toHaveURL(INVOICE)
    expect(bodies).toEqual([{ plan: 'pro' }, { plan: 'pro', cpfCnpj: '52998224725' }])
  })

  test('com renovação automática ativa, mostra o aviso e permite cancelar', async ({ page }) => {
    await mockBackend(page, { seed: { billing_subscriptions: [{ id: 'sub_1', plan: 'pro', cycle: 'MONTHLY', value: 149, status: 'active', created_at: new Date().toISOString() }] } })
    let action = ''
    await page.route('**/functions/v1/create-checkout', (r) => {
      action = String((r.request().postDataJSON() as { action?: string }).action ?? '')
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ cancelled: 1 }) })
    })
    page.on('dialog', (d) => d.accept())
    await page.goto('/assinar')
    await expect(page.getByText('Renovação automática ativa')).toBeVisible()
    await page.getByRole('button', { name: 'Cancelar renovação' }).click()
    await expect(page.getByText('Renovação automática cancelada.')).toBeVisible()
    expect(action).toBe('cancel_renewal')
    await expect(page.getByText('Renovação automática ativa')).toBeHidden()
  })

  test('pagamento ainda não configurado mostra aviso claro', async ({ page }) => {
    await mockBackend(page)
    await page.route('**/functions/v1/create-checkout', (r) =>
      r.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'pagamento_nao_configurado' }) })
    )
    await page.goto('/assinar')
    await page.getByRole('button', { name: 'Assinar Start' }).click()
    await expect(page.getByText('O pagamento ainda não foi ativado neste ambiente')).toBeVisible()
    await expect(page).toHaveURL(/\/assinar$/)
  })

  test('retorno do pagamento: aprovado, pendente e recusado', async ({ page }) => {
    await mockBackend(page)
    await page.goto('/assinar/retorno?status=approved')
    await expect(page.getByText('Pagamento aprovado!')).toBeVisible()
    await page.goto('/assinar/retorno?collection_status=pending')
    await expect(page.getByText('Pagamento em análise')).toBeVisible()
    await page.goto('/assinar/retorno?status=rejected')
    await expect(page.getByText('Pagamento não concluído')).toBeVisible()
  })

  test('o aviso do topo e o menu levam à tela de assinatura', async ({ page }) => {
    await mockBackend(page)
    await page.goto('/dashboard')
    await page.getByRole('button', { name: /Teste grátis · \d+ dias/ }).click()
    await expect(page).toHaveURL(/\/assinar/)
  })
})
