// Cliente da API + eventos em tempo real (SSE).
export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error || (status === 0 ? 'Sem conexão com a internet.' : `Erro ${status}`));
    this.status = status;
    this.code = data?.code;
    this.data = data;
  }
}

export async function api(path, { method = 'GET', body, keepalive = false } = {}) {
  let resp;
  try {
    resp = await fetch(path, {
      method, credentials: 'same-origin', keepalive,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, null);
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new ApiError(resp.status, data);
  return data;
}

/** Assina os avisos do servidor; reconecta sozinho. */
export function subscribe(url, onEvent) {
  let es;
  const open = () => {
    es = new EventSource(url);
    es.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch { /* ignora */ } };
    es.onerror = () => { es.close(); setTimeout(open, 5000); };
  };
  open();
  return () => es?.close();
}
