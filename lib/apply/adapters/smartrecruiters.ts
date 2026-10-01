/**
 * SmartRecruiters ATS adapter — manual stub.
 * Opens the application page and prints the Application Kit for manual filling.
 */
import type { Page } from 'playwright'
import { BaseAdapter, FillResult } from './base'
import type { QueueJob, ProfileData } from '../api-client'
import { printApplicationKit } from '../filler'

export class SmartRecruitersAdapter extends BaseAdapter {
  name = 'SmartRecruiters'

  matches(url: string): boolean {
    return (
      url.includes('smartrecruiters.com') ||
      url.includes('jobs.smartrecruiters.com')
    )
  }

  async fill(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    _cvPath: string,
    coverLetter: string | null
  ): Promise<FillResult> {
    const applyUrl = job.direct_apply_url ?? job.apply_url ?? ''
    await page.goto(applyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })

    process.stdout.write('\n⚠  SmartRecruiters adapter is a stub — fill manually in the browser.\n')
    process.stdout.write(printApplicationKit(profile, answerBank, coverLetter))
    process.stdout.write('\n')

    return {
      filled: [],
      asked: [],
      skipped: [{ label: 'all_fields', reason: 'adapter_stub' }],
      answerBankUpdates: {},
    }
  }
}
