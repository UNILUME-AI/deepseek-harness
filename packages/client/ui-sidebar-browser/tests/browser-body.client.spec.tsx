// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PaneId, TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { createBrowserControllers, type BrowserControllerState, type BrowserInjected } from '../src/client/browser/BrowserController.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import type { BrowserBodyProps } from '../src/client/view/BrowserBody.tsx'
import { BrowserBody } from '../src/client/view/BrowserBody.tsx'
import { WEB_BROWSER_SANDBOX } from '../src/client/view/IframePresentation.ts'
import { createIframePage } from '../src/client/pages.ts'
import { zh } from '../src/client/locales.ts'
import { browserAddressCheckpoint, type BrowserTabState } from '../src/client/browser/BrowserPersistence.ts'
import type { BrowserPageFactory, BrowserPageOptions } from '../src/client/browser/BrowserPage.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'
import type { BrowserCredentials, CredentialId } from '../src/types.ts'

const SESSION = 'session' as SessionId
const TAB = 'tab' as TabId
const messages: Readonly<Record<string, string>> = zh
const lifetimes = new Set<AbortController>()
const controllers: BrowserInjected[] = []
let mountSequence = 0

function hookOf<T>(store: { subscribe(listener: () => void): () => void; getSnapshot(): T }) {
  return function useSelector<S>(select: (state: T) => S): S {
    return select(useSyncExternalStore(
      listener => store.subscribe(listener),
      () => store.getSnapshot(),
    ))
  }
}

const absentState = {
  subscribe: (_listener: () => void): (() => void) => () => {},
  getSnapshot: (): BrowserControllerState | undefined => undefined,
}

const alwaysVisible = {
  subscribe: (_listener: () => void): (() => void) => () => {},
  getSnapshot: (): boolean => true,
}

function mountBrowser(navigation?: { readonly url?: string },
  options: {
    initial?: BrowserTabState
    createPage?: BrowserPageFactory
    refreshShortcut?: ReturnType<BrowserBodyProps['useTabInfo']>['tab']['refreshShortcut']
    visible?: { subscribe(listener: () => void): () => void; getSnapshot(): boolean }
    credentials?: BrowserCredentials
    clearAllSites?: () => Promise<void>
  } = {}) {
  const store = createBrowserStore().create(`browser-body-test-${String(++mountSequence)}`)
  if (options.initial !== undefined) store.actions.replace(TAB, options.initial)
  const lifetime = new AbortController()
  lifetimes.add(lifetime)
  const injected = createBrowserControllers(store.actions, options.createPage ?? createIframePage, () => true, options.clearAllSites)
  controllers.push(injected)
  const visibleSource = options.visible ?? alwaysVisible
  const { keyedHooks, ...commands } = injected
  const tabActions = { bindCommands: vi.fn<ReturnType<BrowserBodyProps['useTabInfo']>['tab']['actions']['bindCommands']>(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() }
  const props: Pick<BrowserBodyProps, 'sessionId' | 'useTabInfo' | 'useStore' | 'actions' | 't' | 'useBrowserState'>
    & Omit<BrowserInjected, 'keyedHooks'> = {
      sessionId: SESSION,
      useTabInfo: () => ({
        sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane' as PaneId, isFloating: false },
        tab: {
          id: TAB, kind: 'browser', title: 'Browser', contentId: 'sidebar://browser/1',
          visible: useSyncExternalStore(visibleSource.subscribe, visibleSource.getSnapshot),
          navigation: { address: 'sidebar://browser/1', params: navigation, revision: 0 },
          signal: lifetime.signal,
          actions: tabActions, refreshShortcut: options.refreshShortcut,
        },
      }),
      useStore: hookOf(store),
      actions: store.actions,
      t: (key, params) => {
        const template = messages[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))
      },
      ...commands,
      ...(options.credentials === undefined ? {} : { getCredentials: () => options.credentials }),
      useBrowserState: (key: string) => {
        const state = keyedHooks.browserState(key) ?? absentState
        return useSyncExternalStore(state.subscribe, state.getSnapshot)
      },
    }
  const renderBody = () => render(<BrowserBody {...props as BrowserBodyProps} />)
  return {
    view: renderBody(), remount: renderBody, store, lifetime, injected, tabActions,
  }
}

afterEach(async () => {
  cleanup()
  await Promise.all(controllers.splice(0).map(controller => controller.dispose()))
  for (const lifetime of lifetimes) lifetime.abort()
  lifetimes.clear()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('BrowserBody', () => {
  it('reports its guest as the active browser page only while the tab is visible', async () => {
    const visible = createSnapshotStore(true)
    const reportActive = vi.fn()
    const reportInactive = vi.fn()
    const credentials: BrowserCredentials = {
      list: vi.fn(async () => []),
      add: vi.fn(async () => '00000000-0000-4000-8000-000000000001' as CredentialId),
      remove: vi.fn(async () => {}),
      fill: vi.fn(async () => ({ filled: [], notFound: [] })),
      reportActive,
      reportInactive,
    }
    mountBrowser(undefined, { visible, credentials })
    await waitFor(() => { expect(reportActive).toHaveBeenCalledTimes(1) })
    // Hiding the tab (switching the pane or collapsing the sidebar) withdraws activation.
    act(() => { visible.set(false) })
    expect(reportActive).toHaveBeenCalledTimes(1)
    expect(reportInactive).toHaveBeenCalledTimes(1)
    act(() => { visible.set(true) })
    await waitFor(() => { expect(reportActive).toHaveBeenCalledTimes(2) })
    expect(reportInactive).toHaveBeenCalledTimes(1)
  })

  it('reports a tab inactive when it mounts hidden', () => {
    const visible = createSnapshotStore(false)
    const reportActive = vi.fn()
    const reportInactive = vi.fn()
    const credentials: BrowserCredentials = {
      list: vi.fn(async () => []),
      add: vi.fn(async () => '00000000-0000-4000-8000-000000000001' as CredentialId),
      remove: vi.fn(async () => {}),
      fill: vi.fn(async () => ({ filled: [], notFound: [] })),
      reportActive,
      reportInactive,
    }
    mountBrowser(undefined, { visible, credentials })
    expect(reportActive).not.toHaveBeenCalled()
    expect(reportInactive).toHaveBeenCalledTimes(1)
  })

  it('displays the effective browser refresh accelerator', () => {
    const mounted = mountBrowser(undefined, { refreshShortcut: { id: 'page.refresh' as never,
      label: 'Refresh', aliases: [], binding: null, keys: ['Ctrl', 'R'], aria: 'Control+R',
      modified: true, conflicts: [], issue: null } })
    expect(mounted.view.getByRole('button', { name: zh.reload }).getAttribute('aria-keyshortcuts')).toBe('Control+R')
  })
  it('shows the saved title and URL without loading until Restore is clicked', async () => {
    const target = { kind: 'https' as const, url: 'https://saved.example/page', title: 'Saved title' }
    const mounted = mountBrowser(undefined, { initial: browserAddressCheckpoint(target, 1) })
    expect(mounted.view.getByText(target.title)).toBeDefined()
    expect(mounted.view.getByText(target.url)).toBeDefined()
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh['restore.action'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.src).toBe(target.url) })
    expect(mounted.view.queryByText(target.title)).toBeNull()
  })

  it('renders native error details and routes provider open requests through the source tab', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), error: { code: -105, description: 'DNS failure' } })
    const providers: BrowserPageOptions[] = []
    const mounted = mountBrowser(undefined, { createPage: (options) => {
      providers.push(options)
      return {
        presentation: { mount: () => () => {} },
        frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
          loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
      }
    } })
    expect(mounted.view.getByRole('status').textContent).toContain('DNS failure')
    expect(mounted.view.getByRole('status').textContent).toContain('-105')
    act(() => { state.set({ ...state.getSnapshot(), error: { code: -105, description: undefined } }) })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['load.failed'])
    act(() => { providers[0]!.openRequested('https://new.example/') })
    expect(mounted.tabActions.openTab).toHaveBeenCalledExactlyOnceWith('browser', {
      params: { url: 'https://new.example/' }, revealIfOpened: false,
    })
  })

  it('routes address input to the controller and renders parser failures', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'javascript:alert(1)')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    fireEvent.change(input, { target: { value: 'file:///work/index.html' } })
    fireEvent.submit(input.closest('form')!)
    expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol'])
  })

  it('renders HTTPS in the fixed sandbox and follows controller history', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    let frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(frame.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)
    expect(frame.getAttribute('allow')).toBeNull()
    // jsdom does not reflect the iframe referrerPolicy property to its attribute.
    expect(frame.referrerPolicy).toBe('no-referrer')
    const disableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.disable'] })
    const protectedMark = disableSandbox.querySelector('svg path:last-child')?.getAttribute('d')
    fireEvent.click(disableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['sandbox.warning'])
    const enableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.enable'] })
    expect(enableSandbox.querySelector('svg path:last-child')?.getAttribute('d')).not.toBe(protectedMark)
    fireEvent.click(enableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }).querySelector('svg path:last-child')?.getAttribute('d')).toBe(protectedMark)

    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.back }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/one') })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(mounted.store.getSnapshot().byTab[TAB]?.index).toBe(0)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.forward }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    expect(input).toHaveProperty('value', 'https://example.com/two')

    const beforeReload = mounted.store.getSnapshot().byTab[TAB]!.request!.revision
    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 1)
    fireEvent.submit(input.closest('form')!)
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 2)
    act(() => { mounted.tabActions.bindCommands.mock.calls.at(-1)![0].refresh!() })
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 3)
  })

  it('marks later frame loads unknown and limits unsafe toolbar actions', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    const frame = mounted.view.container.querySelector('iframe')!
    const revision = mounted.store.getSnapshot().byTab[TAB]!.request!.revision

    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'known', revision })
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', false)
    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'unknown', revision })
    expect(mounted.view.getByText(zh['address.changed'])).toBeDefined()
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.forward })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.external })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(open).not.toHaveBeenCalled()

    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'loading', revision: revision + 1 })
  })

  it('shows a best-effort iframe error notice until the next controlled load', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    const failedFrame = mounted.view.container.querySelector('iframe')!

    fireEvent.error(failedFrame)
    expect(mounted.injected.keyedHooks.browserState(TAB)?.getSnapshot().frame.error).toBeDefined()
    await waitFor(() => { expect(mounted.view.getByText(zh['load.failed'])).toBeDefined() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    await waitFor(() => { expect(mounted.view.queryByText(zh['load.failed'])).toBeNull() })
    fireEvent.error(failedFrame)
    expect(mounted.view.queryByText(zh['load.failed'])).toBeNull()
  })

  it('loads loopback under the default sandbox and keeps it across sandbox changes', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'http://localhost:5173/' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/') })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)

    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.enable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/')
  })

  it('opens known Web targets externally and consumes an initial typed navigation', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox') as HTMLInputElement
    await waitFor(() => { expect(input.value).toBe('https://initial.example/path') })
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(open).toHaveBeenCalledWith('https://initial.example/path', '_blank', 'noopener,noreferrer')
  })

  it('keeps a rejected initial URL in the address input for editing', async () => {
    const mounted = mountBrowser({ url: 'file:/work/index.html' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'file:/work/index.html')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
  })

  it('reloads the latest controlled URL instead of replaying the initial URL after remount', async () => {
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://initial.example/path') })
    fireEvent.change(input, { target: { value: 'https://latest.example/path' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })

    mounted.view.unmount()
    const remounted = mounted.remount()
    await waitFor(() => { expect(remounted.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })
    expect(remounted.getByRole('textbox')).toHaveProperty('value', 'https://latest.example/path')
    expect(mounted.store.getSnapshot().byTab[TAB]?.entries.at(-1)?.url).toBe('https://latest.example/path')
  })

})

it('does not show credential controls in the Web iframe provider', () => {
  const { view } = mountBrowser({ url: 'https://example.com/' })
  expect(view.queryByRole('button', { name: zh['credentials.open'] })).toBeNull()
})

it('shows credential controls when supplied by the desktop page provider', () => {
  const { view } = mountBrowser(undefined, { createPage: options => ({ ...createIframePage(options), credentials: {
    list: vi.fn(async () => []), add: vi.fn(), remove: vi.fn(), fill: vi.fn(), reportActive: vi.fn(), reportInactive: vi.fn(),
  } }) })
  expect(view.getByRole('button', { name: zh['credentials.open'] })).toBeDefined()
})

it('hides the sign-in clearing menu without the desktop clearing bridge', async () => {
  const mounted = mountBrowser()
  const input = mounted.view.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'https://example.com/one' } })
  fireEvent.submit(input.closest('form')!)
  await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
  expect(mounted.view.queryByRole('button', { name: zh['clear.menu'] })).toBeNull()
})

/** A live page whose stored data belongs to `site`, which may differ from the page it shows. */
function sitePage(clear: () => Promise<void>) {
  const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), address: 'observed', site: 'https://first.example',
    target: { kind: 'https', url: 'https://login.example/oauth', title: 'Login' } })
  const reload = vi.fn(() => { state.set({ ...state.getSnapshot(), error: undefined }) })
  const createPage: BrowserPageFactory = () => ({
    presentation: { mount: () => () => {} },
    frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
      loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload, dispose: async () => {}, siteData: { clear } },
  })
  return { state, createPage, reload }
}

function siteRowName(site: string): string { return zh['clear.site'].replace('{site}', site) }

it('clears the partition site of the live page, names it, and dismisses the notice', async () => {
  const clear = vi.fn(async () => {})
  const clearAllSites = vi.fn(async () => {})
  const { createPage } = sitePage(clear)
  const mounted = mountBrowser(undefined, { createPage, clearAllSites })
  fireEvent.click(mounted.view.getByRole('button', { name: zh['clear.menu'] }))
  // The row names the site owning the partition, not the page currently shown.
  const siteRow = await waitFor(() => mounted.view.getByRole('menuitem', { name: siteRowName('https://first.example') }))
  expect(siteRow).toHaveProperty('disabled', false)
  vi.useFakeTimers()
  try {
    fireEvent.click(siteRow)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(clear).toHaveBeenCalledExactlyOnceWith()
    expect(clearAllSites).not.toHaveBeenCalled()
    expect(mounted.view.getByRole('status').textContent).toBe(zh['clear.done.site'].replace('{site}', 'https://first.example'))
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(mounted.view.queryByRole('status')).toBeNull()
  } finally { vi.useRealTimers() }
})

it('reports a single-site clearing failure without widening it to every site', async () => {
  const clearAllSites = vi.fn(async () => {})
  const { createPage } = sitePage(vi.fn(async () => { throw new Error('Guest not available') }))
  const mounted = mountBrowser(undefined, { createPage, clearAllSites })
  fireEvent.click(mounted.view.getByRole('button', { name: zh['clear.menu'] }))
  fireEvent.click(await waitFor(() => mounted.view.getByRole('menuitem', { name: siteRowName('https://first.example') })))
  await waitFor(() => { expect(mounted.view.getByRole('status').textContent).toBe(zh['clear.failed']) })
  expect(clearAllSites).not.toHaveBeenCalled()
})

it('rejects single-site clearing for a page without a site data control', async () => {
  const mounted = mountBrowser(undefined, { clearAllSites: vi.fn(async () => {}) })
  await expect(mounted.injected.clearSite!(TAB)).rejects.toThrow('no site data control')
})

it('rejects single-site clearing for a tab without a controller', async () => {
  const mounted = mountBrowser(undefined, { clearAllSites: vi.fn(async () => {}) })
  await expect(mounted.injected.clearSite!('missing' as TabId)).rejects.toThrow('Browser tab is not open')
})

it('clears every site, recovers closed pages, and keeps the single-site row disabled without a live page', async () => {
  const { state, createPage, reload } = sitePage(vi.fn(async () => {}))
  const clearAllSites = vi.fn(async () => {
    // Main closed the live guest, which the provider reports as a load failure.
    state.set({ ...state.getSnapshot(), site: undefined, error: { code: undefined, description: undefined } })
  })
  const mounted = mountBrowser(undefined, { createPage, clearAllSites })
  act(() => { state.set({ ...state.getSnapshot(), site: undefined }) })
  fireEvent.click(mounted.view.getByRole('button', { name: zh['clear.menu'] }))
  const siteRow = await waitFor(() => mounted.view.getByRole('menuitem', { name: zh['clear.site.none'] }))
  expect(siteRow).toHaveProperty('disabled', true)
  fireEvent.click(mounted.view.getByRole('menuitem', { name: zh['clear.all'] }))
  await waitFor(() => { expect(clearAllSites).toHaveBeenCalledExactlyOnceWith() })
  await waitFor(() => { expect(mounted.view.getByRole('status').textContent).toBe(zh['clear.done.all']) })
  expect(reload).toHaveBeenCalledOnce()
})
