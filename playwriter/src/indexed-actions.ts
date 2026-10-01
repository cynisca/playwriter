import crypto from 'node:crypto'
import type { Page } from '@xmorse/playwright-core'
import type { Protocol } from 'devtools-protocol'
import { getAriaSnapshot, type AriaSnapshotNode } from './aria-snapshot.js'
import { getCDPSessionForPage } from './cdp-session.js'

export type IndexedActionKind = 'click' | 'fill'

export type IndexedActionOperation = { kind: 'click' } | { kind: 'fill'; value: string }

export interface IndexedAction {
  ref: string
  role: string
  name: string
  operations: IndexedActionKind[]
}

export interface IndexedActionSnapshot {
  generation: string
  url: string
  actions: IndexedAction[]
}

interface StoredIndexedAction extends IndexedAction {
  backendNodeId: Protocol.DOM.BackendNodeId
  locator: string
}

interface StoredIndexedActionSnapshot {
  generation: string
  url: string
  actions: Map<string, StoredIndexedAction>
}

const ROLE_OPERATIONS: Readonly<Record<string, readonly IndexedActionKind[]>> = {
  button: ['click'],
  link: ['click'],
  checkbox: ['click'],
  radio: ['click'],
  switch: ['click'],
  tab: ['click'],
  menuitem: ['click'],
  menuitemcheckbox: ['click'],
  menuitemradio: ['click'],
  option: ['click'],
  treeitem: ['click'],
  gridcell: ['click'],
  textbox: ['fill', 'click'],
  searchbox: ['fill', 'click'],
  spinbutton: ['fill', 'click'],
  combobox: ['fill', 'click'],
}

function flattenTree(nodes: AriaSnapshotNode[]): AriaSnapshotNode[] {
  return nodes.flatMap((node) => {
    return [node, ...flattenTree(node.children)]
  })
}

function readAxString(value: Protocol.Accessibility.AXValue | undefined): string {
  return typeof value?.value === 'string' ? value.value.trim() : ''
}

function createGeneration(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 8)
}

export function createIndexedActionController(): {
  observe(options: { page: Page }): Promise<IndexedActionSnapshot>
  act(options: { page: Page; ref: string; operation: IndexedActionOperation }): Promise<{
    ref: string
    kind: IndexedActionKind
    url: string
  }>
} {
  const latestByPage = new WeakMap<Page, StoredIndexedActionSnapshot>()

  return {
    async observe({ page }) {
      const snapshot = await getAriaSnapshot({ page, interactiveOnly: true })
      const nodesByRef = new Map(
        flattenTree(snapshot.tree)
          .filter(
            (
              node,
            ): node is AriaSnapshotNode & {
              ref: string
              locator: string
              backendNodeId: Protocol.DOM.BackendNodeId
            } => {
              return !!node.ref && !!node.locator && node.backendNodeId !== undefined
            },
          )
          .map((node) => {
            return [node.ref, node] as const
          }),
      )
      const generation = createGeneration()
      const actions = snapshot.refs.flatMap((entry): StoredIndexedAction[] => {
        const node = nodesByRef.get(entry.ref)
        const operations = ROLE_OPERATIONS[entry.role]
        if (!node || !operations || operations.length === 0 || entry.backendNodeId === undefined) {
          return []
        }
        return [
          {
            ref: `${generation}:${entry.shortRef}`,
            role: entry.role,
            name: entry.name,
            operations: [...operations],
            backendNodeId: entry.backendNodeId,
            locator: node.locator,
          },
        ]
      })
      const stored: StoredIndexedActionSnapshot = {
        generation,
        url: page.url(),
        actions: new Map(
          actions.map((action) => {
            return [action.ref, action]
          }),
        ),
      }
      latestByPage.set(page, stored)
      return {
        generation,
        url: stored.url,
        actions: actions.map(({ backendNodeId: _backendNodeId, locator: _locator, ...action }) => {
          return action
        }),
      }
    },

    async act({ page, ref, operation }) {
      const snapshot = latestByPage.get(page)
      if (!snapshot) {
        throw new Error('No indexed action snapshot exists for this page. Run getActionSnapshot({ page }) first.')
      }
      if (!ref.startsWith(`${snapshot.generation}:`)) {
        throw new Error(`Indexed action ref ${ref} is stale. Observe the action table again.`)
      }
      if (page.url() !== snapshot.url) {
        throw new Error(`Indexed action ref ${ref} is stale because the page URL changed.`)
      }
      const action = snapshot.actions.get(ref)
      if (!action) {
        throw new Error(`Indexed action ref ${ref} was not present in the latest action table.`)
      }
      if (!action.operations.includes(operation.kind)) {
        throw new Error(`Indexed action ref ${ref} does not support ${operation.kind}.`)
      }

      const cdp = await getCDPSessionForPage({ page })
      const { nodes } = (await cdp.send('Accessibility.getPartialAXTree', {
        backendNodeId: action.backendNodeId,
        fetchRelatives: false,
      })) as Protocol.Accessibility.GetPartialAXTreeResponse
      const current = nodes.find((node) => {
        return node.backendDOMNodeId === action.backendNodeId
      })
      const currentRole = readAxString(current?.role)
      const currentName = readAxString(current?.name)
      if (!current || currentRole !== action.role || currentName !== action.name) {
        throw new Error(`Indexed action ref ${ref} is stale because the observed element changed.`)
      }

      const locator = page.locator(action.locator)
      const count = await locator.count()
      if (count !== 1) {
        throw new Error(`Indexed action ref ${ref} resolved to ${count} elements instead of exactly one.`)
      }
      if (operation.kind === 'fill') {
        await locator.fill(operation.value)
      }
      if (operation.kind === 'click') {
        await locator.click()
      }
      return { ref, kind: operation.kind, url: page.url() }
    },
  }
}
