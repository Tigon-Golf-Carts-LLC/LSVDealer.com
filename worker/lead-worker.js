/* LSV DEALER lead relay (Cloudflare Worker).
 *
 * The website's forms post here instead of straight to TIGON IOT. This Worker
 *   1. checks the Cloudflare Turnstile "are you human" token,
 *   2. rejects the spam trap (hidden "website" field filled), links in comments,
 *      missing required fields and bad photos,
 *   3. signs the lead with the TIGON webhook secret (X-Tigon-Signature: sha256=<hex HMAC of raw body>)
 *      and forwards it to TIGON IOT Webhook Flows.
 * With "Require a signature" on in TIGON IOT, anything posted straight to the webhook is rejected,
 * so the webhook address and secret never need to be in the browser.
 *
 * Settings (Cloudflare dashboard > Workers > this Worker > Settings > Variables and Secrets):
 *   TIGON_WEBHOOK_URL     Secret  TIGON IOT webhook URL (https://tigoniot.com/hooks/...)
 *   TIGON_WEBHOOK_SECRET  Secret  The webhook's signing secret from TIGON IOT
 *   TURNSTILE_SECRET      Secret  Turnstile secret key (Cloudflare > Turnstile > your widget)
 *   ALLOWED_ORIGINS       Text    https://lsvdealer.com,https://www.lsvdealer.com
 * No secret is stored in this file. */

const LINK_RE = /(https?:\/\/|ftp:\/\/|www\.|<\s*a\s|\[\s*url|\b[a-z0-9-]+\.(com|net|org|info|biz|io|co|us|uk|ca|de|ru|cn|xyz|top|site|online|shop|store|live|link|click|me|ly|gl|app|dev|ai|tk|ml|ga|cf|gq|pw|cc|tv|ws|su|in|br|au|fr|nl|pl|it|es|eu|club|vip|win|bid|loan|work|today|space|website|tech|pro|mobi|name|ru\.com)\b)/i;
const LINK_TEXT = "No links allowed. Please submit again with no link.";
const REQUIRED = { first_name: "first name", last_name: "last name", email: "email address", phone1: "phone number" };
const FILE_FIELDS = ["image_1", "image_2", "image_3"];
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif)$/i;
const IMAGE_TYPE = /^image\/(jpeg|png|gif|webp|heic|heif)$/i;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FIELDS = 60;
const MAX_TEXT = 5000;
const HONEYPOT = "website";
const TOKEN_FIELD = "cf-turnstile-response";
// Captured by TIGON IOT from the request; never taken from the form.
const DROP = new Set([TOKEN_FIELD, "user_ip", "user_agent"]);

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const list = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes(origin) ? origin : "";
}

function reply(body, status, origin) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

async function hmacHex(secret, bytes) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, bytes);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function turnstileOk(env, token, ip) {
  if (!token) return false;
  const body = new FormData();
  body.append("secret", env.TURNSTILE_SECRET);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const data = await res.json().catch(() => ({}));
  return data.success === true;
}

export default {
  async fetch(request, env) {
    const origin = allowedOrigin(request, env);

    if (request.method === "OPTIONS") {
      if (!origin) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin",
        },
      });
    }
    if (request.method !== "POST") return reply({ ok: false, error: "Not found" }, 404, origin);
    if (!origin) return reply({ ok: false, error: "Not allowed" }, 403, "");
    if (!env.TIGON_WEBHOOK_URL || !env.TIGON_WEBHOOK_SECRET || !env.TURNSTILE_SECRET) {
      return reply({ ok: false, error: "Lead relay is not configured" }, 500, origin);
    }

    let form;
    try { form = await request.formData(); } catch (e) {
      return reply({ ok: false, error: "Bad request" }, 400, origin);
    }

    const ip = request.headers.get("CF-Connecting-IP") || "";

    // 1. Human check.
    if (!(await turnstileOk(env, form.get(TOKEN_FIELD), ip))) {
      return reply({ ok: false, error: "Security check failed. Please refresh the page and try again." }, 403, origin);
    }

    // 2. Spam trap: pretend it worked, send nothing.
    const trap = form.get(HONEYPOT);
    if (typeof trap === "string" && trap.trim() !== "") return reply({ ok: true }, 200, origin);

    // 3. Field checks (the same rules the page applies).
    const text = {};
    const files = {};
    let count = 0;
    for (const [name, value] of form.entries()) {
      if (DROP.has(name) || name === HONEYPOT) continue;
      if (++count > MAX_FIELDS) return reply({ ok: false, error: "Too many fields" }, 400, origin);
      if (typeof value === "string") {
        text[name] = value.slice(0, MAX_TEXT);
      } else if (FILE_FIELDS.includes(name) && value && value.size > 0) {
        if (value.size > MAX_FILE_BYTES) return reply({ ok: false, error: "Photos must be 10 MB or smaller." }, 400, origin);
        if (!IMAGE_TYPE.test(value.type || "") && !IMAGE_EXT.test(value.name || "")) {
          return reply({ ok: false, error: "Photos must be jpg, png, gif, webp or heic." }, 400, origin);
        }
        files[name] = value;
      }
    }
    for (const [k, label] of Object.entries(REQUIRED)) {
      if (!(text[k] || "").trim()) return reply({ ok: false, error: "Please enter your " + label + "." }, 400, origin);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text.email.trim())) {
      return reply({ ok: false, error: "Please enter a valid email address." }, 400, origin);
    }
    if (LINK_RE.test(text.comments || "")) return reply({ ok: false, error: LINK_TEXT }, 400, origin);
    text[HONEYPOT] = ""; // always sent empty

    // 4. Build the exact body, sign it, forward it.
    let bodyBytes, contentType;
    if (Object.keys(files).length) {
      const out = new FormData();
      for (const [k, v] of Object.entries(text)) out.append(k, v);
      for (const [k, f] of Object.entries(files)) out.append(k, f, f.name || k);
      const tmp = new Request("https://relay.invalid/", { method: "POST", body: out });
      contentType = tmp.headers.get("Content-Type");
      bodyBytes = new Uint8Array(await tmp.arrayBuffer());
    } else {
      contentType = "application/json";
      bodyBytes = new TextEncoder().encode(JSON.stringify(text));
    }
    const sig = await hmacHex(env.TIGON_WEBHOOK_SECRET, bodyBytes);

    const headers = {
      "Content-Type": contentType,
      "X-Tigon-Signature": "sha256=" + sig,
      "User-Agent": request.headers.get("User-Agent") || "",
    };
    if (ip) { headers["X-Forwarded-For"] = ip; headers["X-Real-IP"] = ip; }

    let res;
    try {
      res = await fetch(env.TIGON_WEBHOOK_URL, { method: "POST", headers, body: bodyBytes });
    } catch (e) {
      return reply({ ok: false, error: "Could not reach the lead system." }, 502, origin);
    }
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (res.ok && data && data.ok === true) return reply({ ok: true }, 200, origin);
    if (res.status === 429) return reply({ ok: false, error: "Too many tries. Please wait a minute and try again." }, 429, origin);
    return reply({ ok: false, error: (data && (data.error || data.message)) || "The lead system did not accept the lead." }, 502, origin);
  },
};
