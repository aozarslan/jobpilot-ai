import { getSession } from '@/lib/auth/session'
import { appUrl } from '@/lib/app-url'
import { NextResponse } from 'next/server'

export async function POST() {
  const session = await getSession()
  session.authenticated = false
  await session.save()
  return NextResponse.redirect(appUrl() + '/login')
}
