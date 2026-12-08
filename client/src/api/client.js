const API_BASE = '/api';

export async function apiFetch(path, options = {}) {
  const { body, headers = {}, ...rest } = options;
  const isFormOrBinary = body instanceof FormData || body instanceof Blob || body instanceof ArrayBuffer;

  const finalHeaders = {
    ...(body && !isFormOrBinary ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  };

  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: finalHeaders,
    body: body && !isFormOrBinary && typeof body !== 'string' ? JSON.stringify(body) : body,
    ...rest,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
