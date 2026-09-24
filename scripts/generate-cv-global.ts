/**
 * Generates the global ATS-friendly CV as a single-column PDF with pdfkit.
 * Stores it in cv_versions as variant='global', approved=false (pending your review).
 * Also saves a local copy to /tmp/Ali_Ozarslan_CV_Global.pdf for preview.
 *
 * Run: tsx --env-file=.env.local scripts/generate-cv-global.ts
 */
import PDFDocument from 'pdfkit'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { cv_versions } from '../lib/db/schema'
import { eq, desc } from 'drizzle-orm'
import * as fs from 'fs'
import * as path from 'path'

const FONTS_DIR = path.join(process.cwd(), 'fonts')
const FONT_REGULAR = path.join(FONTS_DIR, 'NotoSans-Regular.ttf')
const FONT_BOLD    = path.join(FONTS_DIR, 'NotoSans-Bold.ttf')

// ── Profile data ──────────────────────────────────────────────────────────────
const PROFILE = {
  name: 'Ali Özarslan',
  title: 'Software Engineer | AI & Machine Learning',
  email: 'you@example.com',
  phone: '+90 555 000 00 00',
  location: 'Istanbul, Türkiye',
  linkedin: 'linkedin.com/in/ali-ozarslan',
  github: 'github.com/aozarslan',
  summary:
    'Full-stack engineer building AI-powered products with TypeScript/Next.js and Python. Production experience across Laravel/AWS platforms, ML models for logistics clients, and database administration in banking. B.Sc. in Software Engineering from Bahçeşehir University; currently pursuing an M.Sc. in Artificial Intelligence.',
  skills: {
    Languages:       'TypeScript, Python, JavaScript, SQL, PHP, C#',
    Backend:         'Node.js, Laravel, ASP.NET Core, REST APIs',
    Frontend:        'Next.js, React, HTML, CSS, Tailwind',
    'AI / ML':       'Machine Learning, NLP, XGBoost, Scikit-learn, Pandas, NumPy',
    Databases:       'PostgreSQL, MySQL, MongoDB, Oracle',
    'Tools & DevOps':'Git, Docker, AWS, Linux, Nginx',
  },
  experience: [
    {
      role: 'Full-Stack Developer',
      company: 'Gravis',
      period: 'Jan 2025 – Jun 2026',
      location: 'Remote',
      bullets: [
        'Developed and maintained a survey/task platform using Laravel, PHP, MySQL and AWS on Linux/Ubuntu.',
        'Implemented role-based authentication and user management (admin, user, reviewer, surveyor).',
        'Built features like GCoin reward system, "Watch Ads to Earn" and Premium Spin.',
        'Optimized database queries, server-side workflows, API endpoints and Blade templates.',
      ],
    },
    {
      role: 'Freelance Software Consultant',
      company: 'Xinerji Software',
      period: 'Apr 2024 – Dec 2025',
      location: 'Remote',
      bullets: [
        'Developed data science solutions for logistics companies using Python.',
        'Implemented ML models (XGBoost) for order prediction, churn analysis and anomaly detection; performed data preprocessing, feature engineering and model evaluation.',
        'Collaborated with clients to understand business needs and deliver tailored solutions.',
      ],
    },
    {
      role: 'Database Administrator Intern',
      company: 'Halkbank',
      period: 'Jun 2024 – Jun 2025',
      location: 'Istanbul, Türkiye',
      bullets: [
        'Worked with Oracle, PostgreSQL and MongoDB environments.',
        'Developed SQL scripts and automated database maintenance tasks.',
        'Managed performance, backup, recovery and permission settings; supported system stability on Oracle Linux using PuTTY.',
      ],
    },
    {
      role: 'Backend Software Engineering Intern',
      company: 'Heybee Virtual Store',
      period: 'Jun 2022 – Dec 2022',
      location: 'Istanbul, Türkiye',
      bullets: [
        'Built backend functionality and APIs for a virtual-store product during its initial development phase.',
      ],
    },
    {
      role: 'Back-End Developer Intern',
      company: 'Bugg Group (Bugg Pluss)',
      period: 'Jun 2021 – Dec 2021',
      location: 'Istanbul, Türkiye',
      bullets: [
        'Developed ASP.NET Core backend for e-commerce, including custom sales plugins and third-party integrations.',
        'Optimized database queries and supported transaction accuracy.',
      ],
    },
  ],
  projects: [
    {
      name: 'Elite Istanbul',
      tech: 'Next.js, Supabase, Tailwind, i18n',
      description: 'Multi-language real estate platform with map integration, AI translation and admin panel.',
      url: 'eliteistanbultr.com',
    },
    {
      name: 'Reply2Earn',
      tech: 'Laravel, Vue.js, OpenAI API',
      description: 'AI customer support platform for e-commerce sellers via WhatsApp & Instagram.',
      url: 'reply2earn.com',
    },
    {
      name: 'ClipForge',
      tech: 'AI / Video Processing • Content Automation',
      description: 'Analyzes long-form videos, identifies high-potential segments, generates short clips and captions.',
      url: null,
    },
    {
      name: 'Draft War',
      tech: 'Next.js, Supabase, Tailwind',
      description: 'Real-time multiplayer drafting game with auth, team creation and credit system.',
      url: 'draft-war.vercel.app',
    },
  ],
  education: [
    { degree: 'B.Sc. Software Engineering',    institution: 'Bahçeşehir University', period: 'Graduated 2026' },
    { degree: 'M.Sc. Artificial Intelligence', institution: 'Bahçeşehir University', period: '2026 – Present' },
  ],
  languages: 'English (Professional Working Proficiency), Spanish (Intermediate), French (Beginner)',
  certifications: 'YEA Executive Certifications (Young Executive Academy, 2022)',
}

// ── PDF generation ────────────────────────────────────────────────────────────
function generatePdf(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const MARGIN = 28
    const doc = new PDFDocument({ margin: MARGIN, size: 'A4', info: { Author: 'Ali Özarslan', Title: 'CV' } })
    doc.registerFont('Regular', FONT_REGULAR)
    doc.registerFont('Bold',    FONT_BOLD)

    const chunks: Buffer[] = []
    doc.on('data', c => chunks.push(c))
    doc.on('end',  () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const W    = doc.page.width - MARGIN * 2
    const GRAY = '#444444'
    const DARK = '#111111'
    const LINE = '#cccccc'

    function sectionHeader(title: string) {
      doc.moveDown(0.25)
      doc.fontSize(8.5).fillColor(DARK).font('Bold').text(title.toUpperCase())
      doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + W, doc.y).lineWidth(0.4).strokeColor(LINE).stroke()
      doc.moveDown(0.1)
    }

    // ── Header ──
    doc.fontSize(16).fillColor(DARK).font('Bold').text(PROFILE.name, { align: 'left' })
    doc.fontSize(9.5).fillColor(GRAY).font('Regular').text(PROFILE.title)
    doc.moveDown(0.1)
    doc.fontSize(8).fillColor(GRAY).text(
      `${PROFILE.email}  ·  ${PROFILE.phone}  ·  ${PROFILE.location}`,
    )
    doc.fontSize(8).text(
      `${PROFILE.linkedin}  ·  ${PROFILE.github}`,
    )
    doc.moveDown(0.1)

    // ── Summary ──
    sectionHeader('Summary')
    doc.fontSize(8.5).fillColor(DARK).font('Regular').text(PROFILE.summary, { lineGap: 0.5 })

    // ── Skills ──
    sectionHeader('Skills')
    for (const [cat, val] of Object.entries(PROFILE.skills)) {
      doc.fontSize(8.5).fillColor(DARK)
      doc.font('Bold').text(`${cat}: `, { continued: true })
      doc.font('Regular').text(val, { lineGap: 0 })
    }

    // ── Experience ──
    sectionHeader('Experience')
    for (const exp of PROFILE.experience) {
      doc.fontSize(9).font('Bold').fillColor(DARK)
        .text(`${exp.role}  —  ${exp.company}`, { continued: false })
      doc.fontSize(8).font('Regular').fillColor(GRAY)
        .text(`${exp.period}  ·  ${exp.location}`, { lineGap: 0 })
      for (const b of exp.bullets) {
        doc.fontSize(8.5).font('Regular').fillColor(DARK)
        const bw = doc.widthOfString('• ')
        const y0 = doc.y
        doc.text('•', MARGIN, y0, { lineBreak: false })
        doc.text(b, MARGIN + bw, y0, { width: W - bw, lineGap: 0 })
      }
      doc.moveDown(0.15)
    }

    // ── Projects ──
    sectionHeader('Projects')
    for (const p of PROFILE.projects) {
      if (p.url) {
        doc.fontSize(9).font('Bold').fillColor(DARK).text(p.name, { continued: true })
        doc.font('Regular').fontSize(8).fillColor(GRAY).text(`  ${p.url}`)
      } else {
        doc.fontSize(9).font('Bold').fillColor(DARK).text(p.name)
      }
      doc.fontSize(8).font('Regular').fillColor(GRAY).text(p.tech, { lineGap: 0 })
      doc.fontSize(8.5).font('Regular').fillColor(DARK)
      const pw = doc.widthOfString('• ')
      const py0 = doc.y
      doc.text('•', MARGIN, py0, { lineBreak: false })
      doc.text(p.description, MARGIN + pw, py0, { width: W - pw, lineGap: 0 })
      doc.moveDown(0.1)
    }

    // ── Education ──
    sectionHeader('Education')
    for (const e of PROFILE.education) {
      doc.fontSize(9).font('Bold').fillColor(DARK).text(e.degree)
      doc.fontSize(8).font('Regular').fillColor(GRAY).text(`${e.institution}  ·  ${e.period}`)
      doc.moveDown(0.08)
    }

    // ── Languages & Certifications ──
    sectionHeader('Languages & Certifications')
    doc.fontSize(8.5).font('Regular').fillColor(DARK).text(PROFILE.languages)
    doc.moveDown(0.08)
    doc.fontSize(8.5).font('Regular').fillColor(DARK).text(PROFILE.certifications)

    doc.end()
  })
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log('Generating global ATS PDF...')
  const pdfBuffer = await generatePdf()

  // Save locally for preview
  const localPath = path.join(process.cwd(), 'cv', 'Ali_Ozarslan_CV_Global.pdf')
  const desktopPath = path.join(process.env.HOME ?? '/tmp', 'Desktop', 'Ali_Ozarslan_CV_Global_DRAFT.pdf')
  fs.writeFileSync(localPath, pdfBuffer)
  try { fs.writeFileSync(desktopPath, pdfBuffer) } catch { /* desktop may not exist in Railway */ }
  console.log(`Saved locally: ${localPath} (${(pdfBuffer.length / 1024).toFixed(1)}KB)`)
  console.log(`Desktop draft: ${desktopPath}`)
  console.log('Open the PDF to review — approve with: scripts/approve-cv-global.ts')

  // Store in DB (approved=false pending review)
  const rawDbUrl = process.env.DATABASE_URL!
  const dbUrl = rawDbUrl
    .replace('postgres.railway.internal:5432', 'tokaido.proxy.rlwy.net:34299')
    .replace('@postgres.railway.internal', '@tokaido.proxy.rlwy.net:34299')
  const client = postgres(dbUrl, { max: 1, ssl: 'require' })
  const db = drizzle(client)

  const existing = await db
    .select({ version: cv_versions.version })
    .from(cv_versions)
    .where(eq(cv_versions.variant, 'global'))
    .orderBy(desc(cv_versions.version))
    .limit(1)

  const nextVersion = existing[0] ? existing[0].version + 1 : 1

  const inserted = await db.insert(cv_versions).values({
    variant: 'global',
    version: nextVersion,
    pdf_data: pdfBuffer,
    filename: 'Ali_Ozarslan_CV.pdf',
    approved: false,   // set to true after you review the PNG preview
  }).returning({ id: cv_versions.id })

  console.log(`Stored global CV v${nextVersion} in DB (approved=false), id: ${inserted[0].id}`)
  console.log('Run: open cv/Ali_Ozarslan_CV_Global_DRAFT.pdf  to review')
  await client.end()
}

main().catch(err => { console.error(err); process.exit(1) })
