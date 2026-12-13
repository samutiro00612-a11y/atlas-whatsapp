export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...init })
  const json = /^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  const context = (init?.method ?? 'GET') + ' ' + path + ' · HTTP ' + response.status

  if (!response.ok) {
    const result = json ? await response.json().catch(() => null) : null
    const detail = typeof result?.error === 'string' ? result.error : ''
    const fallback = response.status === 404 && !json
      ? 'Rota ausente nesta versão do servidor. Verifique a instância do Atlas na porta 4173.'
      : 'A solicitação ao Atlas falhou.'
    throw new Error(context + ' — ' + (detail || fallback))
  }
  if (!json) throw new Error(context + ' — O servidor respondeu com um formato inesperado.')
  try {
    return await response.json() as T
  } catch {
    throw new Error(context + ' — O servidor retornou JSON inválido.')
  }
}
