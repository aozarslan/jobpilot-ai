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

/**
 * Full Turkish-interaction flow for open-ended questions.
 * 1. Shows question in EN + TR
 * 2. If existingAnswer is provided, shows it with Accept/Turkish/Skip prompt
 * 3. Otherwise: asks for Turkish input, translates EN, shows back-translation
 * 4. Accept: Enter | Edit English: e | Regenerate AI: r | New Turkish: t | Skip: s
 *
 * translateFn: calls /api/apply/translate to translate TR answer → { english, backTranslation }
 * generateFn: calls /api/apply/* to generate a fresh AI English answer (for 'r' option) — may be null
 * existingAnswer: pre-filled value from answer bank (English)
 */
export async function askWithTurkish(
  fieldLabel: string,
  trQuestion: string,
  translateFn: (tr: string) => Promise<{ english: string; backTranslation: string }>,
  generateFn: (() => Promise<string | null>) | null,
  existingAnswer?: string,
): Promise<string | null> {
  process.stdout.write(`\n  Q: ${fieldLabel}\n`)
  process.stdout.write(`  TR: ${trQuestion}\n`)

  // Existing answer from answer bank
  if (existingAnswer) {
    process.stdout.write('  ── Kayıtlı cevap ──────────────────────\n')
    for (const line of existingAnswer.split('\n')) {
      process.stdout.write(`  ${line}\n`)
    }
    process.stdout.write('  ─────────────────────────────────────\n')
    const choice = await ask('  Enter=kullan · t=yeni Türkçe · s=geç:')
    if (choice.trim() === '') return existingAnswer
    if (choice.trim().toLowerCase() === 's') return null
    if (choice.trim().toLowerCase() !== 't') return existingAnswer
    // 't' → fall through to Turkish input flow below
  }

  // Turkish input / translate loop
  while (true) {
    const turkishInput = await ask('  Türkçe cevabın (boş bırakmak için Enter geç):')
    if (turkishInput.trim() === '') return null

    const { english, backTranslation } = await translateFn(turkishInput)

    let currentEnglish = english
    if (!currentEnglish) {
      process.stdout.write('  Çeviri başarısız — düzenleyebilirsin.\n')
      const fallback = await ask('  İngilizce cevabını doğrudan gir (boş bırakırsan geç):')
      if (!fallback.trim()) return null
      currentEnglish = fallback.trim()
    }

    // Show English + back-translation block
    const showBlock = (eng: string, back: string) => {
      process.stdout.write('  ── İngilizce ────────────────────────────\n')
      for (const line of eng.split('\n')) process.stdout.write(`  ${line}\n`)
      if (back) {
        process.stdout.write('  ── Türkçe geri çeviri ───────────────────\n')
        for (const line of back.split('\n')) process.stdout.write(`  ${line}\n`)
      }
      process.stdout.write('  ─────────────────────────────────────────\n')
    }

    showBlock(currentEnglish, backTranslation)

    // Inner accept/edit/regen loop
    while (true) {
      const cmd = await ask('  Enter=kabul · e=düzenle · r=yeniden üret · t=yeni Türkçe · s=geç:')
      const c = cmd.trim().toLowerCase()

      if (c === '') return currentEnglish

      if (c === 'e') {
        const edited = await ask('  İngilizce düzelt:')
        if (edited.trim()) return edited.trim()
        // empty → stay in loop
        continue
      }

      if (c === 'r') {
        if (generateFn) {
          const fresh = await generateFn()
          if (fresh) {
            currentEnglish = fresh
            showBlock(currentEnglish, '')
            continue
          } else {
            process.stdout.write('  Üretim başarısız.\n')
            continue
          }
        } else {
          process.stdout.write('  Yeniden üretim mevcut değil.\n')
          continue
        }
      }

      if (c === 't') break  // back to outer while(true) for new Turkish input

      if (c === 's') return null

      // Any other input → accept
      return currentEnglish
    }
    // Broke out of inner loop → continue outer loop for new Turkish input
  }
}

/**
 * Like askChoice but shows TR translations alongside EN options.
 * trOptions: array of Turkish translations (same length as choices), or null to skip TR display
 * trQuestion: Turkish translation of the question label
 */
export async function askChoiceWithTurkish(
  question: string,
  choices: string[],
  trQuestion: string | null,
  trOptions: string[] | null,
): Promise<string> {
  process.stdout.write('\n' + question + '\n')
  if (trQuestion) {
    process.stdout.write(`  TR: ${trQuestion}\n`)
  }
  choices.forEach((c, i) => {
    process.stdout.write(`  ${i + 1}. ${c}\n`)
    if (trOptions && trOptions[i]) {
      process.stdout.write(`     ${trOptions[i]}\n`)
    }
  })
  const answer = await ask('Numara veya değer girin:')
  const idx = parseInt(answer, 10)
  if (!isNaN(idx) && idx >= 1 && idx <= choices.length) {
    return choices[idx - 1]
  }
  return answer
}
