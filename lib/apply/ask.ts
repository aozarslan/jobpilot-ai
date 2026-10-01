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
