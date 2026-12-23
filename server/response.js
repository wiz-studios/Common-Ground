export const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'; form-action 'self'",
};

export function json(body, status = 200, extraHeaders = {}) {
  return Response.json(body, {
    status,
    headers: { ...securityHeaders, 'cache-control': 'no-store', ...extraHeaders },
  });
}

export async function limitedBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing body.');
  const buffer = new Uint8Array(4096);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        await reader.cancel();
        throw new Error('Body too large.');
      }
      buffer.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
}
