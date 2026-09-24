/**
 * Shared profile text builder for AI prompts.
 *
 * Used by scoring, re-scoring, and drafting — all using the same context.
 * Does NOT include email/phone (not needed for AI to evaluate or write).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildProfileText(p: any): string {
  const lines: string[] = [
    `Name: ${p.full_name}`,
    `Title: ${p.title}`,
    `Location: ${p.location}`,
    `Summary: ${p.summary}`,
    ...(p.linkedin_url ? [`LinkedIn: ${p.linkedin_url}`] : []),
    ...(p.github_url   ? [`GitHub:   ${p.github_url}`]   : []),
    '',
    'SKILLS:',
    `Languages: ${p.skills?.languages?.join(', ')}`,
    `Backend: ${p.skills?.backend?.join(', ')}`,
    `Frontend: ${p.skills?.frontend?.join(', ')}`,
    `AI/ML: ${p.skills?.ai_ml?.join(', ')}`,
    `Databases: ${p.skills?.databases?.join(', ')}`,
    `DevOps: ${p.skills?.devops?.join(', ')}`,
    '',
    'EXPERIENCE:',
  ]

  for (const exp of p.experience ?? []) {
    lines.push(
      `${exp.role} at ${exp.company} (${exp.start}–${exp.end ?? 'Present'})${exp.remote ? ' [Remote]' : ''}`
    )
    for (const b of exp.bullets ?? []) lines.push(`  • ${b}`)
  }

  if (p.education?.length) {
    lines.push('', 'EDUCATION:')
    for (const edu of p.education) {
      lines.push(`${edu.degree} in ${edu.field}, ${edu.institution} (${edu.start}–${edu.end ?? 'Present'})`)
    }
  }

  if (p.projects?.length) {
    lines.push('', 'PROJECTS:')
    for (const proj of p.projects) {
      lines.push(`${proj.name}: ${proj.description} [${proj.tech?.join(', ')}]`)
    }
  }

  if (p.languages?.length) {
    lines.push('', 'LANGUAGES:')
    for (const lang of p.languages) {
      lines.push(`${lang.name}: ${lang.level}`)
    }
  }

  return lines.join('\n')
}
