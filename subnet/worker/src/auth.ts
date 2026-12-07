// Admin auth (bearer token).

const enc = new TextEncoder();

function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

export interface AuthEnv {
  ADMIN_TOKEN?: string;
}

/** Admin is headless: a bearer token held locally. Fails closed if the secret is unset. */
export async function adminActor(req: Request, env: AuthEnv): Promise<string | null> {
  const auth = req.headers.get("authorization");
  return auth?.startsWith("Bearer ") && env.ADMIN_TOKEN && timingSafeEqual(auth.slice(7), env.ADMIN_TOKEN) ? "admin" : null;
}
