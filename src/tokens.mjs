// 登录凭证：HMAC 签名的简易令牌，载荷为 {org, user, roles, exp}。
// 身份永远是 (org, user) 二元组——各组织各自负责人员标识，邮箱只是联系方式。
import {createHmac, timingSafeEqual} from 'node:crypto';

const b64u = (s) => Buffer.from(s, 'utf8').toString('base64url');

export function signToken(payload, secret, ttlSeconds = 8 * 3600) {
  const body = b64u(JSON.stringify({...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds}));
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token, secret) {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig) return null;
  const expect = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}
