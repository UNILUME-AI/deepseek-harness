/** Chat-owned approval detail resolving a correlated Tool call's command or structured arguments. */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ChatNode } from '../contract/chat-nodes.ts'
import { ApprovalArgs } from './ApprovalArgs.tsx'

interface ApprovalToolCall {
  readonly callId: string
  readonly name: string
  readonly argsRaw: string
}

/**
 * Parse a correlated Tool call's raw arguments as a non-empty JSON object.
 * @param call - Tool call arguments, when a correlated call exists.
 * @returns the argument record, or undefined for absent, malformed, non-object, or empty arguments.
 */
function parsedArgsOf(call: ApprovalToolCall | undefined): Record<string, unknown> | undefined {
  if (call === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(call.argsRaw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const args = parsed as Record<string, unknown>
  return Object.keys(args).length === 0 ? undefined : args
}

/**
 * Extract the command line from a correlated Tool call: a shell `command`, or the text `terminal_send` types into a terminal.
 * @param call - Tool call name and arguments, when a correlated call exists.
 * @returns command text, or undefined for absent, empty, malformed, or unrelated arguments.
 */
export function commandOf(call: ApprovalToolCall | undefined): string | undefined {
  const args = parsedArgsOf(call)
  const command = call?.name === 'terminal_send' ? args?.text : args?.command
  return typeof command === 'string' && command.length > 0 ? command : undefined
}

/** Composed props of the approval-detail entry: correlated call identity plus the Chat translate seat. */
type ApprovalDetailProps = PropsRuntime<'conversation.approval.detail'> & PropsLocale<'chat'>

/**
 * Render the command or structured arguments of the Chat Tool node correlated with an approval.
 * @param props - Approval identity, Session-standard Chat selector hook, and Chat translate seat.
 * @returns command text, structured argument detail, or null when the call carries neither.
 */
export function ApprovalCommand({ callId, useChat, t }: ApprovalDetailProps) {
  const call = useChat((snapshot): ApprovalToolCall | undefined => {
    for (const node of snapshot.nodes.values()) {
      const root = node.kind === 'tool-call' ? (node as ChatNode<'tool-call'>).data.root : undefined
      if (root !== undefined && root.callId === callId && !('kind' in root) && root.phase === 'start') return root
    }
    return undefined
  })
  const command = commandOf(call)
  if (command !== undefined) return command
  const args = parsedArgsOf(call)
  return args === undefined ? null : <ApprovalArgs args={args} t={t} />
}
