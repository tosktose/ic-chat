import { expect, test } from '@playwright/test'
import { dismissCookies, trackPageErrors } from './helpers'

test.describe('Landing page', () => {
  test('carrega sem erros, com logo visível e título correto', async ({ page }) => {
    const errs = trackPageErrors(page)
    await page.goto('/')
    await expect(page).toHaveTitle(/IC Chat/)
    const logo = page.locator('header img[alt="IC Chat"]')
    await expect(logo).toBeVisible()
    // Regressão: a logo ficava branca/ilegível. Tem que ser a imagem real, carregada.
    expect(await logo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('não perca nenhuma venda')
    errs.expectNone()
  })

  test('rola com a roda do mouse (regressão: página travada)', async ({ page }) => {
    await page.goto('/')
    await dismissCookies(page)
    const main = page.locator('main').first()
    expect(await main.evaluate((m) => m.scrollHeight > m.clientHeight)).toBe(true)
    await page.mouse.move(600, 400)
    await page.mouse.wheel(0, 1500)
    await expect.poll(() => main.evaluate((m) => m.scrollTop)).toBeGreaterThan(500)
  })

  test('links do menu levam às seções', async ({ page }) => {
    await page.goto('/')
    await dismissCookies(page)
    await page.locator('header nav').getByRole('link', { name: 'Planos' }).click()
    await expect(page.locator('#planos')).toBeInViewport()
  })

  test('mostra os três planos e o botão de teste leva ao cadastro', async ({ page }) => {
    await page.goto('/')
    await dismissCookies(page)
    for (const p of ['Start', 'Pro', 'Business']) await expect(page.getByRole('heading', { name: p, exact: true })).toBeAttached()
    await page.getByRole('link', { name: /Experimentar grátis/ }).click()
    await expect(page).toHaveURL(/\/cadastro/)
  })

  test('FAQ abre e fecha', async ({ page }) => {
    await page.goto('/')
    await dismissCookies(page)
    const q = page.locator('details').first()
    await q.scrollIntoViewIfNeeded()
    await q.locator('summary').click()
    await expect(q).toHaveAttribute('open', '')
  })

  test('seção de download existe (aviso ou link)', async ({ page }) => {
    await page.goto('/')
    await dismissCookies(page)
    await expect(page.locator('#baixar')).toContainText(/Windows/)
  })

  test('mascote responde dúvidas e conduz o tour da página', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    await dismissCookies(page)

    const launcher = page.getByRole('button', { name: 'Abrir assistente do IC Chat' })
    const sprite = launcher.locator('span')
    await expect(sprite).toHaveCSS('animation-name', 'none')
    const imageUrl = await sprite.evaluate((element) => getComputedStyle(element).backgroundImage.slice(5, -2))
    expect((await page.request.get(imageUrl)).ok()).toBe(true)

    await launcher.click()
    const assistant = page.getByRole('dialog', { name: /do IC Chat/ })
    await assistant.getByRole('button', { name: 'Como funciona o teste grátis de 7 dias?' }).click()
    await expect(assistant).toContainText('Não pedimos cartão de crédito')
    await assistant.getByRole('button', { name: 'Voltar às perguntas' }).click()
    await assistant.getByRole('button', { name: 'Iniciar tour guiado' }).click()
    await expect(assistant).toContainText('Etapa 1 de 3')
    await expect(page.locator('#funcionalidades')).toBeInViewport()
    await assistant.getByRole('button', { name: 'Próxima etapa' }).click()
    await expect(assistant).toContainText('Etapa 2 de 3')
    await assistant.getByRole('button', { name: 'Próxima etapa' }).click()
    await expect(page.locator('#planos')).toBeInViewport()
    await expect(assistant.getByRole('link', { name: 'Começar teste grátis' })).toHaveAttribute('href', '/cadastro')
    await page.keyboard.press('Escape')
    await expect(assistant).toHaveCount(0)
    await expect(launcher).toBeFocused()
  })
})
