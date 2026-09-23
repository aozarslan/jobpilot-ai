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
    'Software Engineer with a strong background in backend and full-stack development, database systems and machine learning. Graduated from Bahçeşehir University (Software Engineering) and currently pursuing a Master\'s degree in Artificial Intelligence. Experienced in building production applications, developing ML solutions and working with relational and NoSQL databases.',
  skills: {
    Languages:       'Python, PHP, JavaScript, TypeScript, SQL, C#',
    Backend:         'Laravel, ASP.NET Core, Node.js, REST APIs',
    Frontend:        'React, Next.js, HTML, CSS, Tailwind',
    'AI / ML':       'Machine Learning, NLP, XGBoost, Scikit-learn, Pandas, NumPy',
    Databases:       'MySQL, PostgreSQL, MongoDB, Oracle',
    'Tools & DevOps':'Git, Docker, Linux, AWS, Nginx',
  },
  experience: [
    {
      role: 'Full-Stack Developer',
      company: 'Gravis',
      period: 'Jan 2025 – Jun 2026',
      location: 'Remote',
      bullets: [
        'Developed and maintained a survey/task platform using Laravel, PHP, MySQL and AWS.',
        'Implemented role-based authentication and user management (admin, user, reviewer, surveyor).',
        'Built features like GCoin reward system, "Watch Ads to Earn" and Premium Spin.',
        'Optimized database queries, server-side workflows, API endpoints and Blade templates.',
        'Worked with Linux/Ubuntu and AWS for deployment and infrastructure management.',
      ],
    },
    {
      role: 'Freelance Software Consultant',
      company: 'Xinerji Software',
      period: 'Apr 2024 – Dec 2025',
      location: 'Remote',
      bullets: [
        'Developed data science solutions for logistics companies using Python.',
        'Implemented ML models (XGBoost, etc.) for order prediction, churn analysis and anomaly detection.',
        'Collaborated with clients to understand business needs and deliver tailored solutions.',
        'Performed data preprocessing, feature engineering and model evaluation.',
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
        'Managed performance, backup, recovery and permission settings.',
        'Supported system stability on Oracle Linux using PuTTY and internal tools.',
      ],
    },
    {
      role: 'Backend Software Engineering Intern',
      company: 'Heybee Virtual Store',
      period: 'Jun 2022 – Dec 2022',
      location: 'Istanbul, Türkiye',
      bullets: [
        'Contributed to initial development phases of a virtual-store product.',
        'Implemented backend functionality and APIs.',
        'Gained experience in startup environment and agile workflows.',
      ],
    },
    {
      role: 'Back-End Developer Intern',
      company: 'Bugg Group (Bugg Pluss)',
      period: 'Jun 2021 – Dec 2021',
      location: 'Istanbul, Türkiye',
      bullets: [
        'Developed ASP.NET Core backend functionalities for e-commerce.',
        'Created custom sales plugins and integrated third-party services.',
        'Optimized databases and supported transaction accuracy and troubleshooting.',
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
      tech: 'Python, AI / Video Processing',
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
    { degree: 'M.Sc. Artificial Intelligence',  institution: 'Bahçeşehir University', period: '2026 – Present', note: 'Machine Learning, Deep Learning, NLP, Data Science, Computer Vision' },
    { degree: 'B.Sc. Software Engineering',      institution: 'Bahçeşehir University', period: '2022 – 2026',   note: null },
  ],
  languages: 'English (Professional), Spanish (Intermediate), French (Beginner), Turkish (Native)',
  certifications: 'YEA Executive Certifications (Young Executive Academy, 2022)',
}

// ── PDF generation ────────────────────────────────────────────────────────────
function generatePdf(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4', info: { Author: 'Ali Özarslan', Title: 'CV' } })
    doc.registerFont('Regular', FONT_REGULAR)
    doc.registerFont('Bold',    FONT_BOLD)

    const chunks: Buffer[] = []
    doc.on('data', c => chunks.push(c))
    doc.on('end',  () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const W    = doc.page.width - 100   // usable width
    const GRAY = '#444444'
    const DARK = '#111111'
    const LINE = '#cccccc'

    function sectionHeader(title: string) {
      doc.moveDown(0.6)
      doc.fontSize(10).fillColor(DARK).font('Bold').text(title.toUpperCase())
      doc.moveTo(50, doc.y).lineTo(50 + W, doc.y).lineWidth(0.5).strokeColor(LINE).stroke()
      doc.moveDown(0.3)
    }

    // ── Header ──
    doc.fontSize(20).fillColor(DARK).font('Bold').text(PROFILE.name, { align: 'left' })
    doc.fontSize(11).fillColor(GRAY).font('Regular').text(PROFILE.title)
    doc.moveDown(0.3)
    doc.fontSize(9).fillColor(GRAY).text(
      `${PROFILE.email}  ·  ${PROFILE.phone}  ·  ${PROFILE.location}`,
    )
    doc.fontSize(9).text(
      `${PROFILE.linkedin}  ·  ${PROFILE.github}`,
    )
    doc.moveDown(0.3)

    // ── Summary ──
    sectionHeader('Summary')
    doc.fontSize(9.5).fillColor(DARK).font('Regular').text(PROFILE.summary, { lineGap: 2 })

    // ── Skills ──
    sectionHeader('Skills')
    for (const [cat, val] of Object.entries(PROFILE.skills)) {
      doc.fontSize(9.5).fillColor(DARK)
      doc.font('Bold').text(`${cat}: `, { continued: true })
      doc.font('Regular').text(val, { lineGap: 1 })
    }

    // ── Experience ──
    sectionHeader('Experience')
    for (const exp of PROFILE.experience) {
      doc.fontSize(10).font('Bold').fillColor(DARK)
        .text(`${exp.role}  —  ${exp.company}`, { continued: false })
      doc.fontSize(9).font('Regular').fillColor(GRAY)
        .text(`${exp.period}  ·  ${exp.location}`, { lineGap: 1 })
      for (const b of exp.bullets) {
        doc.fontSize(9.5).font('Regular').fillColor(DARK)
          .text(`• ${b}`, { indent: 10, lineGap: 1 })
      }
      doc.moveDown(0.4)
    }

    // ── Projects ──
    sectionHeader('Projects')
    for (const p of PROFILE.projects) {
      doc.fontSize(10).font('Bold').fillColor(DARK).text(p.name, { continued: true })
      if (p.url) {
        doc.font('Regular').fontSize(9).fillColor(GRAY).text(`  ${p.url}`)
      } else {
        doc.text('')
      }
      doc.fontSize(9).font('Regular').fillColor(GRAY).text(p.tech, { lineGap: 1 })
      doc.fontSize(9.5).fillColor(DARK).text(`• ${p.description}`, { indent: 10, lineGap: 1 })
      doc.moveDown(0.3)
    }

    // ── Education ──
    sectionHeader('Education')
    for (const e of PROFILE.education) {
      doc.fontSize(10).font('Bold').fillColor(DARK).text(e.degree)
      doc.fontSize(9).font('Regular').fillColor(GRAY).text(`${e.institution}  ·  ${e.period}`)
      if (e.note) doc.fontSize(9).fillColor(GRAY).text(e.note, { lineGap: 1 })
      doc.moveDown(0.3)
    }

    // ── Languages & Certifications ──
    sectionHeader('Languages')
    doc.fontSize(9.5).font('Regular').fillColor(DARK).text(PROFILE.languages)

    sectionHeader('Certifications & Leadership')
    doc.fontSize(9.5).font('Regular').fillColor(DARK).text(PROFILE.certifications)

    doc.end()
  })
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log('Generating global ATS PDF...')
  const pdfBuffer = await generatePdf()

  // Save locally for preview and for seed-profile.ts to pick up
  const localPath = path.join(process.cwd(), 'cv', 'Ali_Ozarslan_CV_Global.pdf')
  fs.writeFileSync(localPath, pdfBuffer)
  console.log(`Saved locally: ${localPath} (${(pdfBuffer.length / 1024).toFixed(1)}KB)`)

  // Store in DB (approved=false pending review)
  const client = postgres(process.env.DATABASE_URL!, { max: 1 })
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
