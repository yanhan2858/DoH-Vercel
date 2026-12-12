# Changelog

## 0.2.1 (unreleased)

- Aligned the environment template with the built-in defaults. Fresh installations use `/hikari` with no environment variables. ECH is off by default.
- Added an English README and expanded the Chinese documentation with dashboard deployment, exact hostname list configuration, and client setup and verification.
- Documented custom paths before deployment, mainland China network limitations, and optional Cloudflare proxy setup with caching bypassed.
- Added regression tests for `/hikari`, rejection of the old default endpoint, custom paths, disabled ECH, empty ECH lists, and multiple explicitly listed hostnames.

## 0.2.0

- Changed the default primary upstream to Cloudflare and the optional fallback to Cloudflare's malware-filtering resolver.
- Added opt-in ECH injection for explicitly listed hostnames with eligible Cloudflare targets, including safe synthesis from SOA-backed NODATA responses.
- Added TTL-bound ECH configuration caching and validation of the target's A and AAAA records.

## 0.1.0

- Added an RFC 8484 DoH forwarder with GET and POST, administrator-configured HTTPS upstreams, and an optional fallback.
- Added custom paths, bounded binary request and response handling, and upstream cancellation and timeouts.
