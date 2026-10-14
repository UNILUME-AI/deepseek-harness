/**
 * Internal Landlock and Seatbelt profile builders for the local sandbox
 * provider; `@deepseek-ai/dsh-util-bwrap` builds the bwrap profile.
 *
 * @module @deepseek-ai/dsh-sandbox-local/profiles
 */

import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-system/landlock-run'
import { dirname } from 'node:path'
import { workspaceWritableRoots, writableRoots } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', ...workspaceWritableRoots(policy))
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * workspace-owned writable roots (workspace plus explicit extra directories)
 * come from the shared {@link writableRoots} helper (canonical, deduplicated)
 * so the Seatbelt grant and the in-process fs fence
 * (`@deepseek-ai/dsh-fs-sandbox`) can never drift apart; the helper adds the
 * documented Seatbelt temp areas. Beyond the denied
 * files themselves, every ancestor directory (up to `/`) is denied writes:
 * renaming a parent inside a writable root would otherwise move the file out
 * from under its literal read denial. The directory literals match only the
 * directories themselves, so creating, rewriting, and deleting other entries
 * in them stays permitted.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @param denied - canonical filenames whose reads and mutations must be denied, including rename.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy, denied: readonly string[] = []): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
  }
  if (denied.length > 0) {
    const files = denied.map(path => `(literal ${sbplString(path)})`).join(' ')
    forms.push(`(deny file-read* ${files})`, `(deny file-write* ${files})`)
    const parents = new Set<string>()
    for (const path of denied) {
      let dir = dirname(path)
      while (!parents.has(dir)) {
        parents.add(dir)
        dir = dirname(dir)
      }
    }
    const directories = [...parents].map(dir => `(literal ${sbplString(dir)})`).join(' ')
    forms.push(`(deny file-write* ${directories})`)
  }
  return ['-p', forms.join(' ')]
}
