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
