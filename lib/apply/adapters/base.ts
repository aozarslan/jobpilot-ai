/**
 * Base adapter interface for ATS form fillers.
 */
import type { Page } from 'playwright'
import type { QueueJob, ProfileData } from '../api-client'

export interface FilledField {
  label: string
  value: string
  source: 'profile' | 'answer_bank' | 'generated' | 'user_input'
}

export interface SkippedField {
  label: string
  reason: string
}

export interface FillResult {
  filled: FilledField[]
  asked: FilledField[]
  skipped: SkippedField[]
  answerBankUpdates: Record<string, string>
}

export abstract class BaseAdapter {
  abstract name: string
  abstract matches(url: string): boolean
  abstract fill(
    page: Page,
    job: QueueJob,
    profile: ProfileData,
    answerBank: Record<string, string>,
    cvPath: string,
    coverLetter: string | null
  ): Promise<FillResult>
}
