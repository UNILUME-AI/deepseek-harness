// @vitest-environment jsdom
/** Account provider capabilities govern wallet reads in the shipped client composition. */
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountDetails, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSectionInjected } from '../src/client/AccountSection.tsx'

const it = createClientTest({ roster: webApp })
const signedIn: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top_up' },
}
const profile: AccountDetails['profile'] = {
  status: 'ready', value: { id: null, name: 'Account User', contact: 'u***@example.com' },
}
const balance: AccountDetails['balance'] = {
  status: 'ready', value: [{ currency: 'CNY', balance: '12.34' }],
  bonusWallets: [{ currency: 'CNY', balance: '5.00' }],
}
beforeEach(() => { vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test') })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('reads profiles without balance requests when the provider has no wallet', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  const actions = injected as AccountSectionInjected
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: { ...signedIn, capabilities: { wallet: false } } })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile) })
  await c.flush()
  expect(c.mock.remote.account.getBalance).not.toHaveBeenCalled()
  expect(actions.hooks.account.getSnapshot().details?.balance).toBeUndefined()

  await actions.refreshAccount()
  expect(c.mock.remote.account.getProfile).toHaveBeenCalledTimes(2)
  expect(c.mock.remote.account.getBalance).not.toHaveBeenCalled()
}, 60_000)

it('keeps balance requests enabled when capabilities are absent', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  const actions = injected as AccountSectionInjected
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: signedIn })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.balance).toEqual(balance) })
  await c.flush()
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledOnce()

  await actions.refreshAccount()
  expect(c.mock.remote.account.getProfile).toHaveBeenCalledTimes(2)
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledTimes(2)
}, 60_000)

it('clears wallet state when support is removed and resumes wallet reads when support returns', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  const actions = injected as AccountSectionInjected
  const enabled: AccountView = { ...signedIn, capabilities: { wallet: true } }
  const disabled: AccountView = { ...signedIn, capabilities: { wallet: false } }
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: enabled })
  await vi.waitFor(() => {
    expect(actions.hooks.account.getSnapshot().details?.balance).toEqual(balance)
  })

  c.mock.streams.push('account/watch', { type: 'snapshot', state: disabled })
  await vi.waitFor(() => {
    expect(actions.hooks.account.getSnapshot().view).toEqual(disabled)
    expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile)
  })
  expect(actions.hooks.account.getSnapshot().details?.balance).toBeUndefined()
  await actions.refreshAccount()
  expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile)
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledOnce()

  c.mock.streams.push('account/watch', { type: 'snapshot', state: enabled })
  await vi.waitFor(() => {
    expect(actions.hooks.account.getSnapshot().view).toEqual(enabled)
    expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile)
    expect(actions.hooks.account.getSnapshot().details?.balance).toEqual(balance)
  })
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledTimes(2)
}, 60_000)

it('drops pending wallet results after wallet support is removed', async ({ start }) => {
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  const actions = injected as AccountSectionInjected
  const disabled: AccountView = { ...signedIn, capabilities: { wallet: false } }
  c.mock.remote.account.getProfile.mockResolvedValue(ok(profile))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: signedIn })
  await vi.waitFor(() => { expect(actions.hooks.account.getSnapshot().details?.balance).toEqual(balance) })
  await c.flush()

  const pendingBalance = Promise.withResolvers<ReturnType<typeof ok<AccountDetails['balance'] | null>>>()
  c.mock.remote.account.getBalance.mockReturnValueOnce(pendingBalance.promise)
  const refresh = actions.refreshAccount()
  try {
    await vi.waitFor(() => {
      expect(c.mock.remote.account.getBalance).toHaveBeenCalledTimes(2)
    })
    c.mock.streams.push('account/watch', { type: 'snapshot', state: disabled })
    await vi.waitFor(() => {
      expect(actions.hooks.account.getSnapshot().view).toEqual(disabled)
      expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile)
    })
  } finally {
    pendingBalance.resolve(ok(balance))
    await refresh
  }
  await c.flush()
  expect(actions.hooks.account.getSnapshot().view).toEqual(disabled)
  expect(actions.hooks.account.getSnapshot().details?.profile).toEqual(profile)
  expect(actions.hooks.account.getSnapshot().details?.balance).toBeUndefined()
  expect(c.mock.remote.account.getBalance).toHaveBeenCalledTimes(2)
}, 60_000)
