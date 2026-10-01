This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Apply Assistant

Fills ATS application forms automatically on your local Mac.

### Setup
1. Ensure `.env.local` has `APP_URL` and `CRON_SECRET` pointing to the live Railway app.
2. Install Playwright browser: `npx playwright install chromium`
3. Run: `npm run apply`

### What it does
- Fetches the top eligible jobs from the queue
- Opens a real Chromium browser (headed, visible)
- Fills standard fields from your profile: name, email, phone, location, LinkedIn, GitHub, resume (CV PDF), cover letter
- Reads your answer bank for: work authorization, notice period, salary, EEO defaults, etc.
- For unknown required fields: asks you in the terminal, saves your answer for next time
- For open-ended questions: generates a draft (profile facts only), shows it, lets you accept/edit/skip
- Stops before Submit — you review, solve any CAPTCHA, and click Submit yourself
- On confirmation: records the application, takes a screenshot

### Supported ATS platforms
| ATS | Status |
|-----|--------|
| Greenhouse (boards.greenhouse.io, job-boards.greenhouse.io) | Full |
| Ashby (jobs.ashbyhq.com) | Full |
| Lever (jobs.lever.co) | Manual (shows Application Kit) |
| Workable (apply.workable.com) | Manual (shows Application Kit) |
| SmartRecruiters | Manual (shows Application Kit) |

### After submitting
Type `s` — JobPilot records the application as `applied_via_ats`, saves the form data and a screenshot.

### Hard rules
- Never clicks Submit — that is always you
- Never solves CAPTCHAs — that is always you
- Only supported ATS domains — never LinkedIn, Kariyer.net, aggregators
