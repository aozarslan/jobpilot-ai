export class AiDisabledError extends Error {
  constructor() { super('AI disabled: ANTHROPIC_API_KEY not set') }
}

export class CanaryLeakError extends Error {
  constructor(violation: string) {
    super(`Draft failed canary check after 2 attempts: ${violation}`)
  }
}
