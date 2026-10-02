/**
 * Terminal prompt helpers for the Apply Assistant.
 * Uses Node.js readline — no external dependencies.
 */
import * as readline from 'readline'

function createRl(): readline.Interface {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  })
}

export function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createRl()
    process.stdout.write(question + ' ')
    rl.once('line', (answer) => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

export async function askChoice(question: string, choices: string[]): Promise<string> {
  process.stdout.write('\n' + question + '\n')
  choices.forEach((c, i) => {
    process.stdout.write(`  ${i + 1}. ${c}\n`)
  })
  const answer = await ask('Enter number or type value:')
  const idx = parseInt(answer, 10)
  if (!isNaN(idx) && idx >= 1 && idx <= choices.length) {
    return choices[idx - 1]
  }
  return answer
}

export async function askConfirm(question: string): Promise<boolean> {
  const answer = await ask(question + ' (y/n):')
  return answer.toLowerCase().startsWith('y')
}

export async function askReviewAction(): Promise<'submitted' | 'skip' | 'quit'> {
  while (true) {
    const answer = await ask('Your choice [s/k/q]:')
    const lower = answer.toLowerCase().trim()
    if (lower === 's') return 'submitted'
    if (lower === 'k') return 'skip'
    if (lower === 'q') return 'quit'
    process.stdout.write('  Please enter s, k, or q.\n')
  }
}

/**
 * Show a Claude-generated answer and let the user accept, edit inline, or skip.
 * Returns the final answer string, or null to skip.
 *
 * UX:
 *   [generated text preview]
 *   Press Enter to accept · type your edit · "s" to skip:
 */
export async function askGeneratedAnswer(fieldLabel: string, generated: string): Promise<string | null> {
  process.stdout.write(`\n  Generated answer for "${fieldLabel}":\n`)
  process.stdout.write('  ' + '─'.repeat(54) + '\n')
  const preview = generated.length > 500 ? generated.slice(0, 500) + '…' : generated
  for (const line of preview.split('\n')) {
    process.stdout.write(`  ${line}\n`)
  }
  process.stdout.write('  ' + '─'.repeat(54) + '\n')
  const input = await ask('  Press Enter to accept · type your edit · "s" to skip:')
  if (input.toLowerCase().trim() === 's') return null
  if (input.trim() === '') return generated
  return input.trim()
}
