# CelesTrak Isolated Render Network Diagnostic Probe

This temporary standalone Node.js service isolates outbound connectivity from Render to `celestrak.org:443` (`DNS` → `TCP:443` → single `fetch`) without modifying production OIP source code, configuration, or Neon PostgreSQL.

## Important Limitation

Render Free web services share region-wide dynamic outbound NAT IP pools, and deploying a new temporary Web Service **does not guarantee it receives the exact same outbound IP address** as the existing OIP production service.
- If the temporary probe **also fails** with `TCP_CONNECT_TIMEOUT` / `UND_ERR_CONNECT_TIMEOUT`, that points toward a regional Render egress or shared-pool/CelesTrak network issue.
- If the temporary probe **succeeds** while the production service fails, that points toward an IP-specific block/throttle on the production container's current egress IP (or runtime/version differences captured in `runtime`).

---

## Temporary Render Deployment Steps

1. In the **Render Dashboard**, click **New + → Web Service** and connect the same GitHub repository (do **not** alter the existing OIP Web Service).
2. Configure the temporary service:
   - **Name:** `oip-celestrak-probe-temp`
   - **Region:** **Select the exact same region as the existing OIP backend**
   - **Branch:** `main`
   - **Root Directory:** `diagnostics/celestrak-probe`
   - **Runtime:** Node (leave Node version unset so Render chooses the exact same default Node runtime as OIP)
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
3. Under **Environment Variables**, add **only one independent generated secret** for this temporary service:
   - Key: `PROBE_TOKEN`
   - Value: a newly generated random token (for example, `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`)
   - **Do NOT add `DATABASE_URL`, `ADMIN_SECRET`, or any OIP production secrets.**
4. Deploy the temporary service and wait for `/health` (`200 OK`).
5. Call `/probe` **once** using the token in the `X-Probe-Token` header:
   ```bash
   curl -H "X-Probe-Token: <YOUR_GENERATED_PROBE_TOKEN>" https://<TEMP-SERVICE>.onrender.com/probe
   ```
   (A second call returns `HTTP 409` because only one probe is allowed per process.)
6. Inspect the JSON output either in the `curl` response or in **Render Dashboard → Logs** (`event: "celestrak_probe_result"`).
7. **Delete the temporary Render Web Service immediately** after recording the output.
