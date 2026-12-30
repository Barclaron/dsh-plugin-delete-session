import assert from 'node:assert/strict'
import { after, test } from 'node:test'

const CLIENT_URL = new URL('../lib/client.js', import.meta.url).href
const MENU_SLOT = 'sidebar.workspaces.session.menu.item'
const OVERLAY_SLOT = 'shell.overlay'
const OVERLAY_CLASS = 'dsh-delete-session-overlay'

// Minimal React runtime with hooks and synchronous re-rendering.
let current = null
let hookIndex = 0

function sameDeps(left, right) {
  if (left === undefined || right === undefined) return false
  return left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
}

const React = {
  useState(initial) {
    const self = current
    const index = hookIndex++
    if (!(index in self.hooks)) self.hooks[index] = typeof initial === 'function' ? initial() : initial
    return [self.hooks[index], (next) => {
      const value = typeof next === 'function' ? next(self.hooks[index]) : next
      if (Object.is(value, self.hooks[index])) return
      self.hooks[index] = value
      self.render()
    }]
  },
  useEffect(effect, deps) {
    const self = current
    const index = hookIndex++
    const slot = self.effects[index]
    if (slot !== undefined && sameDeps(slot.deps, deps)) return
    slot?.cleanup?.()
    const cleanup = effect()
    self.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
  },
}

function mount(Component, props) {
  const self = { hooks: [], effects: [], props }
  self.render = () => {
    current = self
    hookIndex = 0
    self.element = Component(self.props)
    current = null
  }
  self.render()
  return self
}

const Fragment = Symbol('Fragment')
const jsx = (type, props, key) => ({ type, props: props ?? {}, key })
const jsxs = jsx

function findAll(element, predicate, out = []) {
  if (element === null || element === undefined || typeof element !== 'object') return out
  if (Array.isArray(element)) {
    for (const child of element) findAll(child, predicate, out)
    return out
  }
  if (predicate(element)) out.push(element)
  findAll(element.props?.children, predicate, out)
  findAll(element.props?.footer, predicate, out)
  return out
}

function firstComponent(element) {
  return findAll(element, (node) => typeof node.type === 'function')[0]
}

function textOf(element) {
  if (element === null || element === undefined || element === false) return ''
  if (typeof element === 'string' || typeof element === 'number') return String(element)
  if (Array.isArray(element)) return element.map(textOf).filter((part) => part !== '').join(' ')
  return [textOf(element.props?.description), textOf(element.props?.children)]
    .filter((part) => part !== '')
    .join(' ')
}

function buttonIn(dialog, label) {
  return findAll(dialog, (node) => node.props?.children === label && node.props?.onClick !== undefined)[0]
}

let loadCount = 0

async function loadClient({ primitives } = {}) {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (spec) => { captured = spec } } }
  const require = (name) => {
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') return { jsx, jsxs, Fragment }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      if (primitives === undefined) throw new Error('module not found')
      return primitives
    }
    throw new Error(`unexpected require(${name})`)
  }
  loadCount += 1
  await import(`${CLIENT_URL}?v=${loadCount}`)
  assert.equal(captured.id, 'dsh-plugin-delete-session')
  const original = console.warn
  if (primitives === undefined) console.warn = () => {}
  try {
    return captured.factory(require)
  } finally {
    console.warn = original
  }
}

async function installPlugin(options = {}) {
  const client = await loadClient(options)
  const registrations = []
  const slots = {
    register: (spec, Component) => {
      const registration = { spec, Component }
      registrations.push(registration)
      return registration
    },
    inject: (name, generator) => {
      const iterator = generator()
      while (!iterator.next().done) {
        // Iterating the generator performs its registration.
      }
      return { name }
    },
  }
  const sessions = {
    refreshed: 0,
    refresh() {
      this.refreshed += 1
      return Promise.resolve()
    },
  }
  client.apply({
    get: (name) => {
      if (name === 'slots') return slots
      if (name === 'sessions') return sessions
      throw new Error(`unexpected client service: ${name}`)
    },
  })
  return {
    primitives: options.primitives,
    menu: registrations.find((entry) => entry.spec.name === MENU_SLOT),
    overlay: registrations.find((entry) => entry.spec.name === OVERLAY_SLOT),
    sessions,
  }
}

function openDialog(plugin, props) {
  const injected = typeof plugin.overlay.spec.inject === 'function' ? plugin.overlay.spec.inject() : {}
  const overlayInstance = mount(plugin.overlay.Component, injected)
  const menuInstance = mount(plugin.menu.Component, {
    sessionId: props.sessionId,
    displayTitle: props.displayTitle,
    useMenuOpenState: () => [false, props.setMenuOpen ?? (() => {})],
  })
  const activate = menuInstance.element.props.onClick ?? menuInstance.element.props.onSelect
  assert.equal(typeof activate, 'function', 'the row offers one activation handler')
  activate()
  const dialogElement = firstComponent(overlayInstance.element)
  assert.ok(dialogElement, 'the overlay renders a dialog component once a request is pending')
  const dialog = mount(dialogElement.type, dialogElement.props)
  const modal = plugin.primitives?.Modal
  return {
    overlayInstance,
    menuInstance,
    dialog,
    element: modal !== undefined
      ? findAll(dialog.element, (node) => node.type === modal)[0]
      : dialog.element,
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('registers one row entry and one separate shell.overlay entry', async () => {
  const plugin = await installPlugin()
  assert.ok(plugin.menu, 'the Session row entry is registered')
  assert.equal(plugin.menu.spec.id, 'delete-session')
  assert.equal(plugin.menu.spec.order, 500)
  assert.ok(plugin.overlay, 'the confirmation is registered on shell.overlay, not inside the row')
  assert.equal(plugin.overlay.spec.id, 'delete-session-confirm')
  assert.notEqual(plugin.menu.Component, plugin.overlay.Component)
})

test('the row entry renders only a row and never the dialog itself', async () => {
  const plugin = await installPlugin()
  const overlayInstance = mount(plugin.overlay.Component, {})
  const row = mount(plugin.menu.Component, {
    sessionId: 'session-1',
    displayTitle: '被删除的对话',
    useMenuOpenState: () => [false, () => {}],
  }).element

  assert.equal(row.type, 'button', 'without primitives the row degrades to a plain button')
  assert.equal(row.props.role, 'menuitem')
  assert.equal(textOf(row), '删除对话')
  assert.equal(findAll(row, (node) => node.props?.className === OVERLAY_CLASS).length, 0,
    'the row subtree holds no dialog')
  assert.equal(firstComponent(overlayInstance.element), undefined, 'nothing is pending yet')
})

test('selecting the row dismisses the menu and hands the request to the overlay', async () => {
  const plugin = await installPlugin()
  const menuClosed = []
  const { overlayInstance, dialog, element } = openDialog(plugin, {
    sessionId: 'session-1',
    displayTitle: '被删除的对话',
    setMenuOpen: (open) => menuClosed.push(open),
  })

  assert.deepEqual(menuClosed, [false], 'the row dismisses its own menu')
  assert.match(textOf(element), /被删除的对话/)
  assert.match(textOf(element), /无法恢复/)
  assert.ok(buttonIn(element, '取消'))
  assert.ok(buttonIn(element, '删除'))
  assert.equal(overlayInstance.element.props.children[0].key, 'session-1',
    'the dialog is keyed by Session so in-flight state dies per request')
  assert.equal(dialog.props.request.sessionId, 'session-1')
})

test('confirming posts only the Session id, refreshes the Host list, and closes the dialog', async () => {
  const plugin = await installPlugin()
  const calls = []
  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return new Response('{"deleted":true}', { status: 200 })
  }

  const { overlayInstance, element } = openDialog(plugin, {
    sessionId: 'session-9c0c4835',
    displayTitle: '要删的对话',
  })
  buttonIn(element, '删除').props.onClick()
  await settle()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:19387/api/session.delete')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), { sessionId: 'session-9c0c4835' })
  assert.equal(plugin.sessions.refreshed, 1, 'the Host-authoritative Session list is refreshed after deletion')
  assert.equal(firstComponent(overlayInstance.element), undefined, 'the dialog closes')
})

test('resolves the Host route against document.baseURI for a sub-path deployment', async () => {
  const plugin = await installPlugin()
  const calls = []
  globalThis.document = { baseURI: 'https://example.test/dsh/' }
  globalThis.location = { origin: 'https://example.test' }
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return new Response('{"deleted":true}', { status: 200 })
  }
  try {
    const { element } = openDialog(plugin, { sessionId: 'session-subpath', displayTitle: '子路径对话' })
    buttonIn(element, '删除').props.onClick()
    await settle()
    assert.equal(calls[0].url, 'https://example.test/dsh/api/session.delete')
  } finally {
    delete globalThis.document
  }
})

test('does not refresh a live Session list after the attached fallback strategy succeeds', async () => {
  const plugin = await installPlugin()
  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = async () => new Response('{"deleted":true,"strategy":"attached"}', { status: 200 })
  const { overlayInstance, element } = openDialog(plugin, { sessionId: 'session-attached', displayTitle: '驻留对话' })
  buttonIn(element, '删除').props.onClick()
  await settle()
  assert.equal(firstComponent(overlayInstance.element), undefined)
  assert.equal(plugin.sessions.refreshed, 0, 'the live summary is removed by the Host event instead of being reloaded')
})

test('the confirmation announces that the Host stops running work by itself', async () => {
  const plugin = await installPlugin()
  const { element } = openDialog(plugin, { sessionId: 'session-auto', displayTitle: '自动停止的对话' })

  const body = textOf(element)
  assert.match(body, /自动停止的对话/)
  assert.match(body, /无法恢复/)
  assert.match(body, /子代理与侧边对话/)
  assert.match(body, /自动停止/)
  assert.match(body, /不再单独询问/)
})

test('the in-flight button names the automatic stop it is waiting on', async () => {
  const plugin = await installPlugin()
  let release
  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = () => new Promise((resolve) => { release = resolve })

  const { dialog, element } = openDialog(plugin, { sessionId: 'session-slow', displayTitle: '慢的对话' })
  buttonIn(element, '删除').props.onClick()
  await settle()

  assert.ok(buttonIn(dialog.element, '正在停止并删除…'))
  release(new Response('{"deleted":true}', { status: 200 }))
  await settle()
})

test('a Host refusal stays on screen with the Host reason', async () => {
  const plugin = await installPlugin()
  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: '会话仍被其他工作占用，请稍后重试。', code: 'session-release-timeout', retryable: true }),
    { status: 409, headers: { 'content-type': 'application/json' } },
  )

  const { overlayInstance, dialog, element } = openDialog(plugin, {
    sessionId: 'session-live',
    displayTitle: '运行中的对话',
  })
  buttonIn(element, '删除').props.onClick()
  await settle()

  const live = textOf(dialog.element)
  assert.match(live, /会话仍被其他工作占用/)
  assert.ok(firstComponent(overlayInstance.element), 'the dialog stays mounted after a refusal')
})

test('cancelling clears the request without touching the Host', async () => {
  const plugin = await installPlugin()
  let fetches = 0
  globalThis.fetch = async () => { fetches += 1; return new Response('{}', { status: 200 }) }

  const { overlayInstance, element } = openDialog(plugin, {
    sessionId: 'session-2',
    displayTitle: '不删了',
  })
  buttonIn(element, '取消').props.onClick()
  await settle()

  assert.equal(fetches, 0)
  assert.equal(firstComponent(overlayInstance.element), undefined)
})

test('a second request starts from clean dialog state', async () => {
  const plugin = await installPlugin()
  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = async () => new Response('{"deleted":true}', { status: 200 })

  const first = openDialog(plugin, { sessionId: 'session-a', displayTitle: 'A' })
  buttonIn(first.element, '删除').props.onClick()
  await settle()
  assert.equal(firstComponent(first.overlayInstance.element), undefined)

  const second = openDialog(plugin, { sessionId: 'session-b', displayTitle: 'B' })
  assert.match(textOf(second.element), /B/)
  assert.equal(findAll(second.element, (node) => node.props?.role === 'alert').length, 0,
    'the previous request\'s error state does not leak into the next dialog')
})

test('the primitives path renders through the provided controls and shows the success toast', async () => {
  const primitives = {
    MenuItemButton: (props) => ({ type: 'MenuItemButton', props }),
    IconTrashOutlineRegular: (props) => ({ type: 'IconTrash', props }),
    Modal: (props) => ({ type: 'Modal', props }),
    Button: (props) => ({ type: 'Button', props }),
    Toast: (props) => ({ type: 'Toast', props }),
  }
  const plugin = await installPlugin({ primitives })
  const row = mount(plugin.menu.Component, {
    sessionId: 'session-3',
    displayTitle: '标题',
    useMenuOpenState: () => [false, () => {}],
  }).element
  assert.equal(row.type, primitives.MenuItemButton)
  assert.equal(row.props.children, '删除对话')
  assert.equal(row.props.icon.type, primitives.IconTrashOutlineRegular)

  globalThis.location = { origin: 'http://127.0.0.1:19387' }
  globalThis.fetch = async () => new Response('{"deleted":true}', { status: 200 })
  const { overlayInstance, element } = openDialog(plugin, { sessionId: 'session-3', displayTitle: '标题' })
  assert.equal(element.type, primitives.Modal)
  assert.equal(element.props.title, '删除对话')
  const buttons = findAll(element, (node) => node.type === primitives.Button)
  assert.deepEqual(buttons.map((button) => button.props.children), ['取消', '删除'])

  buttonIn(element, '删除').props.onClick()
  await settle()
  const toast = findAll(overlayInstance.element, (node) => node.type === primitives.Toast)[0]
  assert.ok(toast, 'a successful delete shows the Host-themed confirmation toast')
  assert.equal(toast.props.text, '对话已删除')
})

test('a composition without the slots service is inert instead of throwing', async () => {
  const client = await loadClient({ primitives: {} })
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    client.apply({ get: () => undefined })
  } finally {
    console.warn = original
  }
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /slots service is unavailable/)
})

after(() => {
  delete globalThis.window
  delete globalThis.fetch
  delete globalThis.location
  delete globalThis.document
})
