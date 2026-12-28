// Cliente da API + eventos em tempo real (SSE).
export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error || `Erro ${status}`);
    this.status = status;
    this.code = data?.code;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const resp = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new ApiError(resp.status, data);
  return data;
}

/** Assina os avisos do servidor; reconecta sozinho. */
export function subscribe(onEvent) {
  let es;
  const open = () => {
    es = new EventSource('/api/stream');
    es.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch { /* ignora */ } };
    es.onerror = () => { es.close(); setTimeout(open, 4000); };
  };
  open();
  return () => es?.close();
}
