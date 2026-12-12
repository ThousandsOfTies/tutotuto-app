import { auth } from '@home-teacher/common/lib/firebase'
import { getApiBaseUrl } from '@home-teacher/common/services/apiConfig'
import i18n from '../i18n'

const messages: Record<string, string> = {
  AUTH_REQUIRED: 'apiAuthRequired', RATE_LIMITED: 'apiRateLimited', SERVICE_UNAVAILABLE: 'apiServiceUnavailable',
  INVALID_IMAGE: 'apiInvalidImage', INVALID_AI_RESPONSE: 'apiInvalidAiResponse', AI_TIMEOUT: 'apiAiTimeout',
  AI_UNAVAILABLE: 'apiAiUnavailable',
}
const error = (name: string) => new Error(i18n.t(`errors.${name}`, { ns: 'translation' }))

export async function postBookRequest(path: 'grade-work' | 'ask-question' | 'book/embed', body: unknown, signal?: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const user = auth.currentUser
  if (user) {
    const token = await user.getIdToken().catch(() => null)
    if (!token) throw error('apiAuthFailed')
    headers.Authorization = `Bearer ${token}`
  }
  const response = await fetch(`${getApiBaseUrl()}/api/${path}`, {
    method: 'POST', headers,
    body: JSON.stringify(body), signal, redirect: 'error',
  }).catch(() => {
    signal?.throwIfAborted()
    throw error('apiAiUnavailable')
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    if (data?.code === 'INVALID_CONTEXT') throw new Error(i18n.t('tutotuto:errors.invalidContext'))
    throw error(messages[data?.code] || 'apiServiceUnavailable')
  }
  if (!data) throw error('apiInvalidAiResponse')
  return data
}

export async function embedBookTexts(texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const data = await postBookRequest('book/embed', { texts }, signal) as { vectors?: number[][] }
  const vectors = data.vectors
  if (!Array.isArray(vectors) || vectors.length !== texts.length ||
    !vectors.every(v => Array.isArray(v) && v.length === 768 && v.every(Number.isFinite))) {
    throw error('apiInvalidAiResponse')
  }
  return vectors
}
