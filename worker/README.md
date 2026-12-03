# Lead relay: stop form spam to TIGON IOT

The website's forms send leads to this Cloudflare Worker (`lead-worker.js`), not straight to TIGON IOT.
The Worker only forwards a lead when:

- the visitor passed Cloudflare Turnstile (a free, usually invisible "are you human" check),
- the hidden spam-trap field `website` is empty,
- the comments contain no links,
- first name, last name, email and phone are filled in, and photos are images of 10 MB or less.

It then signs the lead (`X-Tigon-Signature: sha256=<HMAC-SHA256 of the raw body>`) with the webhook secret
and forwards it. With **Require a signature** on in TIGON IOT, anything posted straight to the webhook is
rejected, so knowing the webhook address no longer lets anyone send leads.

Secrets live only in Cloudflare and TIGON IOT. Never put the webhook secret in this repository or in a
GitHub secret: anything the website build reads ends up in public files.

## One-time setup (about 15 minutes)

### 1. Turnstile (Cloudflare dashboard > Turnstile)
1. **Add widget**. Name: `LSV Dealer forms`. Hostnames: `lsvdealer.com` and `www.lsvdealer.com`.
   Widget mode: **Managed**.
2. Copy the **Site key** (public) and the **Secret key** (private).

### 2. The Worker (Cloudflare dashboard > Workers & Pages)
1. **Create** > **Create Worker**. Name it `lsv-lead-relay` > **Deploy**.
2. **Edit code**, delete everything, paste all of `worker/lead-worker.js`, **Deploy**.
3. Note its address, for example `https://lsv-lead-relay.<your-account>.workers.dev`.
4. **Settings > Variables and Secrets > Add**:

   | Type   | Name                   | Value                                              |
   |--------|------------------------|----------------------------------------------------|
   | Secret | `TIGON_WEBHOOK_URL`    | the TIGON IOT webhook URL                          |
   | Secret | `TIGON_WEBHOOK_SECRET` | the webhook's signing secret from TIGON IOT        |
   | Secret | `TURNSTILE_SECRET`     | the Turnstile **Secret key**                       |
   | Text   | `ALLOWED_ORIGINS`      | `https://lsvdealer.com,https://www.lsvdealer.com`  |

   **Deploy** again after saving.

### 3. GitHub (this repository > Settings > Secrets and variables > Actions)
1. **Secrets** tab: edit `LEAD_WEBHOOK_URL` and set it to the **Worker address** from step 2.3.
2. **Variables** tab: **New repository variable** `TURNSTILE_SITE_KEY` = the Turnstile **Site key**.
3. Re-run the **Deploy static content to Pages** workflow (Actions tab).

### 4. Test, then lock it down
1. In a private/incognito window, send a test lead from https://lsvdealer.com/contact.html.
   It should arrive in TIGON IOT.
2. In TIGON IOT, turn on **Require a signature (HMAC)** for the webhook. Send another test lead; it should
   still arrive.
3. Delete or disable any older TIGON webhook addresses for this site.

## If something fails
- Form says "Security check failed": the Turnstile secret or hostnames are wrong.
- Form says "Sorry, something went wrong" right away: a Worker setting is missing (Worker logs:
  Workers & Pages > lsv-lead-relay > Logs).
- Form says "The lead system did not accept the lead": TIGON IOT rejected it, usually because
  `TIGON_WEBHOOK_SECRET` does not match the secret in TIGON IOT.
- To go back to sending without the Worker: set `LEAD_WEBHOOK_URL` to the TIGON webhook again, delete the
  `TURNSTILE_SITE_KEY` variable, turn off Require a signature, and re-run the deploy.
