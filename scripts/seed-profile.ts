/**
 * Upserts Ali's profile into the DB from the CV.
 * Run: tsx --env-file=.env.local scripts/seed-profile.ts
 * or:  railway run tsx scripts/seed-profile.ts
 */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { profile } from '../lib/db/schema'

const profileData = {
  full_name: 'Ali Özarslan',
  title: 'Software Engineer | AI & Machine Learning',
  email: 'you@example.com',
  phone: '+90 555 000 00 00',
  location: 'Istanbul, Türkiye',
  linkedin_url: 'https://www.linkedin.com/in/ali-ozarslan',
  github_url: 'https://github.com/aozarslan',
  summary:
    'Software Engineer with a strong background in backend and full-stack development, database systems and machine learning. Graduated from Bahçeşehir University (Software Engineering) and currently pursuing a Master\'s degree in Artificial Intelligence. Experienced in building production applications, developing ML solutions and working with relational and NoSQL databases.',
  skills: {
    languages: ['Python', 'PHP', 'JavaScript', 'TypeScript', 'SQL', 'C#'],
    backend:   ['Laravel', 'ASP.NET Core', 'Node.js', 'REST APIs', 'Blade'],
    frontend:  ['React', 'Next.js', 'HTML', 'CSS', 'Tailwind'],
    ai_ml:     ['Machine Learning', 'NLP', 'XGBoost', 'Scikit-learn', 'Pandas', 'NumPy'],
    databases: ['MySQL', 'PostgreSQL', 'MongoDB', 'Oracle'],
    devops:    ['Git', 'Docker', 'Linux', 'AWS', 'Nginx', 'Postman'],
  },
  experience: [
    {
      role: 'Full-Stack Developer',
      company: 'Gravis',
      start: 'Jan 2025',
      end: 'Jun 2026',
      remote: true,
      type: 'full-time',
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
      start: 'Apr 2024',
      end: 'Dec 2025',
      remote: true,
      type: 'freelance',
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
      start: 'Jun 2024',
      end: 'Jun 2025',
      remote: false,
      type: 'internship',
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
      start: 'Jun 2022',
      end: 'Dec 2022',
      remote: false,
      type: 'internship',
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
      start: 'Jun 2021',
      end: 'Dec 2021',
      remote: false,
      type: 'internship',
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
      description: 'Multi-language real estate platform with map integration, AI translation and admin panel.',
      tech: ['Next.js', 'Supabase', 'Tailwind', 'i18n'],
      url: 'https://eliteistanbultr.com',
    },
    {
      name: 'Reply2Earn',
      description: 'AI customer support platform for e-commerce sellers via WhatsApp & Instagram.',
      tech: ['Laravel', 'Vue.js', 'OpenAI API'],
      url: 'https://reply2earn.com',
    },
    {
      name: 'ClipForge',
      description: 'Analyzes long-form videos, identifies high-potential segments, creates short clips, hooks and captions.',
      tech: ['Python', 'AI / Video Processing', 'Content Automation'],
      url: null,
    },
    {
      name: 'Draft War',
      description: 'Real-time multiplayer game platform with auth, team creation and credit system.',
      tech: ['Next.js', 'Supabase', 'Tailwind'],
      url: 'https://draft-war.vercel.app',
    },
  ],
  education: [
    {
      degree: 'B.Sc.',
      field: 'Software Engineering',
      institution: 'Bahçeşehir University',
      start: '2022',
      end: '2026',
    },
    {
      degree: 'M.Sc.',
      field: 'Artificial Intelligence',
      institution: 'Bahçeşehir University',
      start: '2026',
      end: null,
      notes: 'Relevant: Machine Learning, Deep Learning, NLP, Data Science, Computer Vision',
    },
  ],
  languages: [
    { language: 'English', level: 'Professional Working Proficiency' },
    { language: 'Spanish', level: 'Intermediate' },
    { language: 'French',  level: 'Beginner' },
    { language: 'Turkish', level: 'Native' },
  ],
  certifications: [
    {
      name: 'YEA Executive Certifications',
      issuer: 'Young Executive Academy',
      year: '2022',
    },
    {
      name: 'Leadership — Former President & Captain',
      issuer: 'BAU American Football Team',
      year: null,
    },
  ],
  raw_cv_text: 'Ali Özarslan CV — parsed from Ali_Ozarslan_CV_Designed_2026.pdf',
}

async function main() {
  const client = postgres(process.env.DATABASE_URL!, { max: 1 })
  const db = drizzle(client)

  const existing = await db.select({ id: profile.id }).from(profile).limit(1)

  if (existing[0]) {
    console.log('Profile already exists (id:', existing[0].id, ')')
    console.log('To update, manually delete the row or extend this script with an update.')
  } else {
    const inserted = await db.insert(profile).values(profileData).returning({ id: profile.id })
    console.log('Profile inserted with id:', inserted[0].id)
  }

  await client.end()
}

main().catch(err => { console.error(err); process.exit(1) })
