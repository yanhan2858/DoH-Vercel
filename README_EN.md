# DoH-Vercel V0.2.1

[简体中文](README.md) · [Changelog](CHANGELOG.md)

DoH-Vercel is a lightweight DNS-over-HTTPS (DoH) forwarder built with TypeScript and Vercel Node.js 24 Functions. It has no third-party runtime dependencies. It accepts Base64URL GET queries and binary POST requests under [RFC 8484](https://www.rfc-editor.org/rfc/rfc8484.html) and forwards both as POST requests to an administrator-configured HTTPS resolver. A fresh deployment needs no environment variables and serves `/hikari` using Cloudflare's public resolver.

- Ordinary queries preserve DNS IDs, TTLs, DNSSEC, and EDNS. Supported types include A, AAAA, CNAME, TXT, MX, HTTPS, and SVCB.
- Optional upstream failover handles transport errors and invalid responses. Valid NXDOMAIN, SERVFAIL, and NOERROR responses with no records return HTTP 200.
- Optional Total-ECH handles HTTPS (TYPE 65) queries for explicitly listed hosts. It is off by default.

## Deploy from the Vercel dashboard

Vercel's published policies list proxies as a prohibited use and give no explicit exception for fixed-upstream DoH forwarding. Use this walkthrough after Vercel confirms that your use is permitted. The Hobby plan is for personal, non-commercial use. [Acceptable Use Policy](https://vercel.com/legal/acceptable-use-policy) · [Fair Use Guidelines](https://vercel.com/docs/limits/fair-use-guidelines) · [Hobby plan](https://vercel.com/docs/plans/hobby)


> **⚠️ Choose a custom DoH path before your first deployment.** Automated scanners can discover the predictable `/hikari` endpoint. A custom path can reduce generic path scans. The path itself provides no authentication or rate limiting, and offers no guarantee against blocking by domain, SNI, or IP address.

Enter a path of your choice as `DOH_PATH` under **Environment Variables** on the Vercel import form. When it is unset, the endpoint is `/hikari` and requests to the old `/dns-query` path return HTTP 404. Save the actual path on your own device. [Vercel environment variables](https://vercel.com/docs/environment-variables)

> **⚠️ Mainland China network availability.** Some networks and internet providers may return poisoned DNS responses, reset connections, or time out when accessing `*.vercel.app`. Use a custom domain and test from the intended client network. A Ready deployment only confirms that Vercel finished deploying it. [Vercel guidance for mainland China](https://vercel.com/docs/regions#improve-access-for-visitors-in-mainland-china) · [DNS poisoning measurements](https://www.usenix.org/conference/usenixsecurity21/presentation/hoang)

1. Put the source in a GitHub, GitLab, or Bitbucket repository you can access. Sign in to Vercel, choose **Add New → Project**, authorize repository access, and select **Import**.
2. Choose **Other** as the **Framework Preset**. Set **Root Directory** to the folder containing `package.json` and `vercel.json`. The project requests Node.js 24.x in `package.json`. Choose **24.x** if the dashboard offers a Node.js setting. Leave the installation, build, and output settings at their defaults.
3. To use a custom endpoint, add `DOH_PATH` under **Environment Variables**, then click **Deploy**. Once the deployment is **Ready**, copy the domain and append your path. If the variable is unset, append `/hikari`, as in `https://doh.example.net/hikari`.
4. Use the client network to open that URL with `?dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE` appended. This queries the A record for `example.com`. The browser will usually download a binary file. In its DevTools **Network** panel, check for HTTP 200 and `Content-Type: application/dns-message`. Opening the bare endpoint without a query returns HTTP 400.

Add your own domain under **Settings → Domains**, follow Vercel's DNS instructions, wait for its HTTPS certificate, and test from the intended client network. DoH clients need direct access to the endpoint. Login protection or redirects can interfere with resolution. [Git imports](https://vercel.com/docs/git) · [Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js) · [Adding a domain](https://vercel.com/docs/domains/working-with-domains/add-a-domain)

### Optional Cloudflare proxy

If direct access through a custom domain is slow or unreliable, compare it with Cloudflare proxying from the client network. Cloudflare adds a network hop, and Vercel generally advises against stacking an external proxy. Latency can increase. If results are worse, switch back to **DNS only**. [Vercel reverse proxy guidance](https://vercel.com/docs/security/reverse-proxy) · [Cloudflare proxy status](https://developers.cloudflare.com/dns/proxy-status/)

1. In **Vercel → Settings → Domains**, add your custom subdomain. In Cloudflare **DNS → Records**, use the DNS value shown by Vercel and choose **DNS only** (gray cloud). Wait for Vercel to verify the domain and issue its HTTPS certificate, then check direct access from the client network.
2. In Cloudflare **SSL/TLS → Overview**, choose **Full (strict)**. Switch the DNS record for the DoH host to **Proxied** (orange cloud). Keep Vercel's domain verification records. Keep HTTP verification at `/.well-known/acme-challenge/*` free of redirects and disable caching at `/.well-known/vercel/*` for domain verification and certificate renewal. [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/) · [Vercel verification prerequisites](https://vercel.com/docs/security/reverse-proxy#prerequisites)
3. In Cloudflare **Caching → Cache Rules**, set **Cache eligibility → Bypass cache** for the DoH subdomain. If this hostname also serves other applications, match the hostname and actual DoH path and keep caching disabled on the verification paths from the previous step. Preserve the application's `Cache-Control: no-store` header. [Cloudflare Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/)
4. Use the custom domain and actual path in the [diagnostics examples](#development-and-diagnostics) and run both GET and POST. Expect HTTP 200, `Content-Type: application/dns-message`, and `Cache-Control: no-store`, with no `CF-Cache-Status: HIT`. If you see a redirect, challenge page, or certificate error, switch back to **DNS only** to compare.

### Deployment automation status

The Vercel Deploy Button flow uses a public source template and can prompt deployers for environment variables. The REST API can write a project variable before deployment and requires a deployer's access token or an authorized integration. Deployers can choose a custom path in the dashboard. [Deploy Button](https://vercel.com/docs/deploy-button) · [Deploy Button environment variables](https://vercel.com/docs/deploy-button/environment-variables) · [Vercel REST API](https://vercel.com/docs/rest-api)

### Deployment limits

- Vercel's current documentation says its ingress lacks native IPv6 support. A client connected over IPv4 can still query AAAA records. IPv6 client access depends on the actual deployment ingress. [Vercel IPv6 guidance](https://vercel.com/docs/domains/troubleshooting#ipv6-support)
- Every query invokes one Function. The project limits DNS messages to 65,535 bytes and Function execution to 25 seconds. The platform also limits URL and request sizes. Use POST for larger DNS messages. Check Vercel's dashboard and documentation for request, CPU, memory, and traffic allowances. [Function limits](https://vercel.com/docs/functions/limitations) · [Platform limits](https://vercel.com/docs/limits) · [Usage and pricing](https://vercel.com/docs/functions/usage-and-pricing)

## Environment variables

Every variable is optional. For an existing deployment that uses `/kiminohoshi`, keep `DOH_PATH=/kiminohoshi`. In Vercel, go to **Settings → Environment Variables**, select the relevant environment, and edit the values. **Changes apply to new deployments. Redeploy from the Deployments page to apply them.** [Environment variables](https://vercel.com/docs/environment-variables) · [Template](.env.example)

| Variable | Default when unset | Purpose |
| --- | --- | --- |
| `DOH_PATH` | `/hikari` | Case-sensitive absolute path. Each segment accepts ASCII letters, digits, underscores, and hyphens. Omit the trailing slash. The `/api` namespace is reserved. |
| `UPSTREAM_DOH` | `https://cloudflare-dns.com/dns-query` | Full HTTPS URL for the primary resolver. |
| `FALLBACK_DOH` | `https://security.cloudflare-dns.com/dns-query` | Full HTTPS URL for the fallback resolver. The default fallback filters malware domains and follows a different resolution policy from the primary. |
| `UPSTREAM_TIMEOUT_MS` | `3000` | Budget per upstream attempt, as an integer from 1 to 10000 milliseconds. Optional ECH probes share the remaining budget. |
| `ENABLE_FALLBACK` | `false` | Set to lowercase `true` to enable failover. The accepted values are `true` and `false`. |
| `ENABLE_TOTAL_ECH` | `false` | Only lowercase `true` enables ECH injection. |
| `TOTAL_ECH_DOMAINS` | Empty list | Exact hostnames eligible for ECH injection. An empty list leaves responses untouched. |

Unset variables use their defaults. When setting a path, upstream, or timeout, enter a valid value. Upstream URLs can include administrator-supplied query parameters. Embedded usernames, passwords, and fragments are rejected. Avoid pointing the service at itself. [Cloudflare public and security-filtering resolvers](https://developers.cloudflare.com/1.1.1.1/setup/#dns-over-https)

## Optional ECH and the domain list

1. Set `ENABLE_TOTAL_ECH=true` in the Vercel project.
2. Enter hostnames in `TOTAL_ECH_DOMAINS`, separated by ASCII commas (`,`). An example value is `www.pixiv.net,www.example.com`, where `www.example.com` is a placeholder. Add hosts through configuration without editing source.
3. Save and redeploy. Use a DNS tool that supports HTTPS records to check the new host's TYPE 65 response for `ech`, then visit the site in a browser using this DoH URL. In Chrome or Edge, select the site in the DevTools **Security** or **Privacy and security** panel and look for `Encrypted ClientHello: enabled`. The DNS parameter supplies a configuration for the browser to try. The handshake confirms whether it worked.

Matching is exact. Surrounding whitespace, letter case, and one trailing dot are ignored. `www.pixiv.net` matches only itself. List `pixiv.net` and other subdomains separately. Enter hostnames only, using ASCII/Punycode for internationalized names. Use ASCII commas and omit wildcards, URL schemes, paths, and ports. An unset or empty list preserves the upstream response.

Injection also requires the actual target's A/AAAA addresses to belong to Cloudflare's published ranges and the ECH configuration to be valid. Address ownership alone cannot establish that a particular host will complete an ECH handshake. Existing ECH parameters are preserved. Eligible ServiceMode records keep their existing parameters. An eligible SOA-backed NODATA response can receive a synthesized HTTPS ServiceMode record with a TTL of at most 60 seconds. DNSSEC-protected responses and cases with stale configurations, insufficient evidence, or failed probes pass through. ECH configurations are cached for their remaining validity, up to an hour. [Cloudflare ECH](https://developers.cloudflare.com/ssl/edge-certificates/ech/) · [Cloudflare IP ranges](https://www.cloudflare.com/ips/) · [RFC 9848](https://www.rfc-editor.org/rfc/rfc9848.html)

## Client setup and verification

Replace `https://doh.example.net/hikari` with your reachable endpoint, including its actual path.

### Chrome and Edge

1. In **Chrome**, open `chrome://settings/security`, enable **Use secure DNS**, and choose a custom provider.
2. In **Edge**, go to **Settings → Privacy, search, and services → Security**, enable **Use secure DNS**, and choose a custom service provider.
3. Enter your full DoH URL in the browser you use. Visit an uncached site to check resolution. To test ECH, choose a verified hostname from the list and check the DevTools status described above. Operating system and browser proxies can change the resolution path.

**Verified on the V0.2 deployment.** Chrome and Edge on Windows 11 both showed ECH enabled for `www.pixiv.net` when the DoH URL was entered directly in the browser and both the system proxy and TUN mode were off. [Chrome secure DNS](https://support.google.com/chrome/answer/10468685?co=GENIE.Platform%3DDesktop) · [Edge secure DNS](https://support.microsoft.com/en-us/edge/securely-browse-the-web-in-microsoft-edge)

### Windows 11 native DoH

1. Open **Settings → Network & internet**, select the active connection, and choose **Edit** next to **DNS server assignment**. Note your previous settings.
2. Choose **Manual**, enable the appropriate address family, and enter a reachable IP address for your resolver under **Preferred DNS**. If **DNS over HTTPS → On (manual template)** is available, enter the full DoH URL and disable plaintext fallback if required. Save and test. If the custom template option is missing, follow Microsoft's instructions to register the IP-to-template mapping first.
3. Use an IP you control or can reach reliably. Update the mapping if that IP changes. You can restore the original DNS settings if resolution fails.

**End-to-end compatibility is pending.** Windows 11 can send ordinary system DNS queries over DoH. This project's compatibility with the native client has not been independently verified, and browser ECH metadata availability depends on the browser's resolution path. During a direct Pixiv test with only Windows DoH configured, Chrome used plaintext UDP DNS. To test browser ECH, put the project URL in the browser's Secure DNS settings and check the actual handshake. [Windows 11 DoH troubleshooting](https://learn.microsoft.com/en-us/windows-server/networking/dns/troubleshoot-dns-over-https-server) · [Registering encrypted DNS servers](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-dnsclient)

### Android Intra

Open Intra and choose **Settings → Select DNS over HTTPS Server → Custom server URL**. Enter the full DoH URL, return to the main screen, and enable Intra. Accept the Android local VPN prompt. Visit an uncached site, then check Intra's activity to confirm resolution.

**End-to-end compatibility on an Android device is pending.** Intra handles DNS transport. Verify ECH at the browser's TLS handshake. [Intra project](https://github.com/Jigsaw-Code/Intra) · [Custom server setup](https://github.com/Jigsaw-Code/Intra/issues/514)

Firefox supports a custom provider under **Settings → Privacy & Security → DNS over HTTPS**. End-to-end verification for Firefox is also pending. [Mozilla setup guide](https://support.mozilla.org/en-US/kb/dns-over-https)

## Development and diagnostics

Install Node.js 24 with npm and run the following from the project folder.

~~~sh
npm ci
npm run typecheck
npm test
~~~

The tests mock upstreams. They cover defaults, GET and POST, DNS wire integrity, upstream failure and failover, exact domain matching, and safe ECH injection and fallback. A development project can be checked locally with `vercel build`. A local build verifies the build output. Live routing and client reachability require separate tests. [Vercel local builds](https://vercel.com/docs/cli/build)

The first command makes a GET query. The second writes the same binary query to a file. The third makes a POST query. In Windows PowerShell, use `curl.exe` and keep the quotation marks.

~~~sh
curl -fsS -D - "https://doh.example.net/hikari?dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE" -o answer.bin
node -e "require('node:fs').writeFileSync('query.bin', Buffer.from('AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE', 'base64url'))"
curl -fsS -D - -H "Content-Type: application/dns-message" --data-binary "@query.bin" "https://doh.example.net/hikari" -o answer.bin
~~~

The application sets `Cache-Control: no-store`, omits client IP forwarding headers, cookies and authorization headers from upstream requests, and does not log hostnames or DNS packets. Hosting providers and upstreams handle traffic under their own policies. The DNS query for a GET request is part of the URL. Direct requests to `/api/doh` receive HTTP 404. Invalid requests can receive HTTP 400, 405, 413, or 415. A configuration error produces 500. Upstream failures and timeouts produce 502 or 504.

## License

[MIT](LICENSE) · The ECH implementation draws on [Total-ECH](https://github.com/RememberOurPromise/Total-ECH).
