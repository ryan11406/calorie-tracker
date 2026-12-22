// OAuth 1.0 request signing (HMAC-SHA1), used for FatSecret.
export const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export async function sign(method, url, params, consumerSecret, tokenSecret = '') {
  const norm = Object.entries(params).map(([k, v]) => [enc(k), enc(String(v))])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map((p) => p.join('=')).join('&');
  const base = [method.toUpperCase(), enc(url), enc(norm)].join('&');
  const te = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', te.encode(`${enc(consumerSecret)}&${enc(tokenSecret)}`), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, te.encode(base));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}
