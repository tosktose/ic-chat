import { expect, test } from '@playwright/test'
import { mockBackend } from './backend'

test('guia do painel navega até Configurações e destaca a aba ativa', async ({ page }) => {
  await mockBackend(page)
  await page.addInitScript(() => localStorage.setItem('icchat.guide.done', '1'))
  await page.goto('/equipe')
  await page.getByRole('button', { name: 'Ajuda sobre esta tela' }).click()
  const guide = page.getByRole('dialog', { name: 'Guia do IC Chat' })
  await guide.getByRole('button', { name: 'Próximo' }).click()
  await expect(page).toHaveURL(/\/config\?tab=empresa$/)
  await expect(page.locator('[data-guide-settings-tab=empresa]')).toHaveAttribute('aria-current', 'true')
  await expect(page.locator('.tour-spotlight')).toBeVisible()
})

test('PWA oferece instalação e mostra somente a tela offline sem conexão', async ({ page, context }) => {
  await page.goto('/')
  const manifest = await page.request.get('/manifest.webmanifest')
  expect(await manifest.json()).toMatchObject({ name: 'IC Chat', display: 'standalone', start_url: '/dashboard' })
  await expect(page.getByRole('button', { name: 'Instalar versão web' })).toBeAttached()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Você está sem conexão' })).toBeVisible()
  const cachePaths = await page.evaluate(async () => {
    const cache = await caches.open('icchat-offline-v1')
    return (await cache.keys()).map((entry) => new URL(entry.url).pathname)
  })
  expect(cachePaths).toEqual(['/offline.html'])
})

test('instalador Windows redireciona visitante para o login', async ({ page }) => {
  await page.goto('/download')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0)
})

test('convite PWA aparece após cookies e pode ser reaberto', async ({ page }) => {
  await page.goto('/')
  const invitation = page.getByRole('dialog', { name: 'Instalar o IC Chat' })
  await expect(invitation).toHaveCount(0)
  await page.getByRole('button', { name: 'Somente necessários' }).click()
  await expect(invitation).toBeVisible()
  await invitation.getByRole('button', { name: 'Agora não' }).click()
  await page.reload()
  await expect(invitation).toHaveCount(0)
  await page.getByRole('button', { name: 'Instalar versão web' }).click()
  await expect(invitation).toBeVisible()
})
