let cachedKeys = null;

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJsonPart(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function accessKeys(teamDomain) {
  const now = Date.now();
  if (cachedKeys && cachedKeys.domain === teamDomain && cachedKeys.expiresAt > now) return cachedKeys.keys;

  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (!response.ok) throw new Error("Could not load Access signing keys");
  const body = await response.json();
  if (!Array.isArray(body.keys) || body.keys.length === 0) throw new Error("Access signing keys are missing");
  cachedKeys = { domain: teamDomain, keys: body.keys, expiresAt: now + 5 * 60 * 1000 };
  return cachedKeys.keys;
}

export async function authenticateAdmin(request, env) {
  const emails = adminEmailsValue(env);
  if (!emails) return { ok: false, status: 503, error: "Admin access is not configured" };

  const requestUrl = new URL(request.url);
  const localHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(requestUrl.hostname);
  if (env.AUTH_MODE === "local" && localHost) return { ok: true, email: emails[0] };
  if (env.AUTH_MODE !== "cloudflare-access") return { ok: false, status: 503, error: "Admin access is not configured" };

  const teamDomain = String(env.ACCESS_TEAM_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/$/, "").toLowerCase();
  const audience = String(env.ACCESS_AUD || "").trim();
  if (!teamDomain || !/^[a-z0-9.-]+$/.test(teamDomain) || !audience) {
    return { ok: false, status: 503, error: "Admin access is not configured" };
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return { ok: false, status: 401, error: "Administrator sign-in required" };

  try {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("Malformed token");
    const header = decodeJsonPart(parts[0]);
    const claims = decodeJsonPart(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Unsupported token");

    const issuer = `https://${teamDomain}`;
    const now = Math.floor(Date.now() / 1000);
    const tokenAudiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !tokenAudiences.includes(audience)) throw new Error("Invalid token audience");
    if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error("Expired token");
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) throw new Error("Token is not active");
    if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + 60)) throw new Error("Invalid token issue time");
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    if (!emails.includes(email)) throw new Error("Administrator not allowed");

    const jwk = (await accessKeys(teamDomain)).find((key) => key.kid === header.kid && key.kty === "RSA" && (!key.use || key.use === "sig") && (!key.alg || key.alg === "RS256"));
    if (!jwk) throw new Error("Unknown signing key");
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = decodeBase64Url(parts[2]);
    const validSignature = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signingInput);
    if (!validSignature) throw new Error("Invalid signature");
    return { ok: true, email };
  } catch {
    return { ok: false, status: 401, error: "Administrator sign-in could not be verified" };
  }
}

function adminEmailsValue(env) {
  const emails = String(env.ACCESS_ADMIN_EMAILS || "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (emails.length !== 2 || new Set(emails).size !== 2 || emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return null;
  return emails;
}
