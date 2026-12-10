# DoH-Vercel V0.2

一个轻量级 DNS-over-HTTPS 转发器，使用 TypeScript、Vercel Node.js 24 Functions、Web Standard `Request` 和 `Response`。运行时零第三方依赖。支持 [RFC 8484](https://www.rfc-editor.org/rfc/rfc8484.html) 的 GET 和 POST，两种请求都以 POST 转发至管理员配置的 HTTPS 上游。

## Vercel 部署条件

本项目按 Vercel Node.js Functions 的技术要求编写。Vercel 的 Acceptable Use Policy 与 Fair Use 指南明确将代理列入禁止用途，Hobby 另限个人非商业项目。当前公开条款未给出固定上游 DoH 转发的例外。只有在 Vercel 确认允许此用途后，才应在其平台上线。本项目没有线上部署记录。 [Acceptable Use Policy](https://vercel.com/legal/acceptable-use-policy) · [Fair Use 指南](https://vercel.com/docs/limits/fair-use-guidelines) · [Hobby 套餐](https://vercel.com/docs/plans/hobby)

按本次核对的官方说明，Vercel 尚不提供原生 IPv6 入口。DoH 可以通过 IPv4 连接查询 AAAA 记录。客户端通过 IPv6 访问取决于实际部署入口能否接收 IPv6 HTTPS 流量。只配置 AAAA 记录不会为 Vercel 部署增加 IPv6 支持。 [Vercel 域名 IPv6 文档](https://vercel.com/docs/domains/troubleshooting#ipv6-support)

## 安装与测试

安装 Node.js 24（含 npm），然后在项目根目录运行：

```sh
npm ci
npm run typecheck
npm test
```

测试使用 Node.js 自带的测试运行器，直接调用 Web Handler 并模拟上游。它覆盖普通查询的逐字节透传、DNS 和 HTTP 错误行为以及故障切换，也校验 GET 和 POST 的 ECH 注入、DNS 压缩指针、EDNS、缓存过期与异常回退。Vercel 线上路由、域名和 IPv6 入口，以及 Windows 11、Android Intra、Firefox 和 Chromium 的端到端体验仍待验收。

## 环境变量

使用 `.env.example` 作为模板。线上在 Vercel 项目 Settings → Environment Variables 设置对应部署环境的变量，改动后重新部署。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DOH_PATH` | `/dns-query` | 大小写敏感的绝对路径。模板使用 `/kiminohoshi`，现有部署继续保留 `DOH_PATH=/kiminohoshi`。每段仅允许 ASCII 字母、数字、下划线和连字符。保留 `/api` 及其子路径，路径末尾不加斜线。 |
| `UPSTREAM_DOH` | `https://cloudflare-dns.com/dns-query` | 主上游的完整 `https://` URL，可覆盖。 |
| `FALLBACK_DOH` | `https://security.cloudflare-dns.com/dns-query` | 备用上游的完整 `https://` URL，可覆盖。默认备用启用恶意软件过滤，解析策略与主上游不同。 |
| `UPSTREAM_TIMEOUT_MS` | `3000` | 每次上游尝试的超时，单位毫秒，取 1–10000 的整数。包含连接、读取响应以及可选 ECH 查询的共用时间预算。 |
| `ENABLE_FALLBACK` | `false` | 设为 `true` 时，主上游超时、网络异常、重定向、HTTP 非 2xx 或响应无效会顺序尝试备用上游一次。 |
| `ENABLE_TOTAL_ECH` | `false` | 设为 `true` 启用可选的 Cloudflare ECH 注入，只处理 HTTPS（TYPE 65）查询。 |

只使用受信任且允许此用途的上游。上游 URL 可带由管理员配置的查询参数，禁止内嵌用户名、密码和 URL 片段。应用从环境变量读取上游地址，客户端查询参数和请求头无法改变它。避免把本服务的主机名或其别名设置成上游，以免形成转发环路。

环境变量已显式指定旧上游时，部署会继续使用该地址。启用默认备用前应确认可接受其过滤策略。NXDOMAIN、NOERROR 无数据（包括没有 AAAA）和 SERVFAIL 等合法 DNS 响应均原样返回，不触发上游切换。 [Cloudflare 1.1.1.1 for Families](https://developers.cloudflare.com/1.1.1.1/setup/#dns-over-https)

## 可选 Total-ECH

开启后，应用仅处理成功的 HTTPS 查询。沿响应中的 CNAME 和 HTTPS AliasMode 找到 ServiceMode RRset，再向返回主响应的同一上游查询实际服务目标的 A 和 AAAA。要求至少有一个地址，且所有获得的地址都在 Cloudflare 公布的 CDN 网段内。空的 AAAA 和 IPv4-only 服务可以正常处理。若返回混合网段、地址查询失败，或已有地址提示与 Cloudflare 网段冲突，回包保持原样。 [Cloudflare IP 网段](https://www.cloudflare.com/ips/)

通过 Cloudflare DoH 查询固定的 `cloudflare-ech.com`，校验其 HTTPS 记录里 RFC 9849 格式的 ECHConfigList。当前接收 Cloudflare 公共名称使用的 X25519 配置。函数实例按源 DNS TTL 缓存配置，扣除 HTTP Age，最长一小时。新增的 ECH 参数按 SvcParamKey 顺序插入，HTTPS RRset 的 TTL 会限制在源配置和地址证据的剩余有效期内。已有 ECH 参数、AliasMode、CNAME、其他记录以及 EDNS 内容保留。 [Total-ECH 参考实现](https://github.com/RememberOurPromise/Total-ECH) · [RFC 9460](https://www.rfc-editor.org/rfc/rfc9460.html) · [RFC 9848](https://www.rfc-editor.org/rfc/rfc9848.html) · [RFC 9849](https://www.rfc-editor.org/rfc/rfc9849.html)

没有 HTTPS ServiceMode 记录时保持原样。请求 DNSSEC 校验或包含 EDNS Client Subnet、无法安全重写压缩指针、超过报文大小限制、配置过期或辅助查询超时时也直接返回原始响应。客户端及目标边缘还需支持 ECH 才能用于 TLS 握手。功能不缓存用户查询或地址探测结果。

## Vercel 配置步骤

以下步骤适用于 Vercel 已确认允许部署的项目。 [Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js) · [路由配置](https://vercel.com/docs/project-configuration/vercel-json#routes)

1. 将此目录作为 Git 仓库根目录导入 Vercel，或设置对应的 Root Directory。选择 **Other** 框架和 Node.js **24.x**，使用默认依赖安装，保持 Build Command 和 Output Directory 的自定义覆盖关闭。
2. 设置环境变量后部署。使用生产部署分配的 `*.vercel.app` 主机名。若添加自定义域名，在 Settings → Domains 添加域名并按控制台提供的记录配置 DNS，等证书签发后直接使用最终 HTTPS URL。 [自定义域名文档](https://vercel.com/docs/domains/working-with-domains/add-a-domain)
3. 在终端检查下方 GET 和 curl DoH 示例，并验证 POST。若使用自定义路径，额外检查默认路径、尾斜线和 `/api/doh` 都返回 404。客户端需能直接访问终点 URL，预览部署的登录保护和外部重定向会影响验收。

`vercel.json` 用 `request.path` transform 保留公开路径，将请求内部转到同一个函数，不覆盖查询参数或请求体。Function 比对收到的路径与 `DOH_PATH`，路由也会阻止直接访问 `/api`。自定义路径只用于路由，不构成身份认证。知道地址的人可以调用公开端点。

### ⚠️ Deployment and Security Notice

- The default `/dns-query` endpoint is publicly predictable and may be discovered by automated scanners.
- A custom endpoint can reduce exposure to generic path-based scans, but does not guarantee protection against network censorship or service blocking.
- A custom path is not a substitute for authentication or rate limiting.

### Hobby 用量

启用 Fluid compute 时，官方 Hobby 配额包括每月 100 万次 Function 调用、4 CPU 小时及 360 GB 小时的预配内存。平台另有传输配额与 4.5 MB 的 Function 请求和响应体限制，项目自身的 DNS 报文限制为 65535 字节。Vercel CDN 的 URL 上限为 14 KB，客户端或其他中间网络也可能设置更低的上限，大报文应使用 POST。每次查询调用一次函数，基础转发最多尝试两个上游。符合 ECH 条件的查询最多探测四个不同的服务目标，每个目标查询一次 A 和 AAAA；按需再获取一次 ECH 配置。本项目限制单函数执行时间为 25 秒。额度和条款以 Vercel 当前文档为准。 [用量与计费](https://vercel.com/docs/functions/usage-and-pricing) · [函数限制](https://vercel.com/docs/functions/limitations) · [平台限制](https://vercel.com/docs/limits) · [URL 上限](https://vercel.com/docs/errors/url_too_long)

## 客户端

下文以 `https://doh.example.net/dns-query` 为例。替换为实际主机名和 `DOH_PATH`。

### curl

检查 GET 的 HTTP 头并保存原始 DNS 回复。这个请求查询 `example.com` 的 A 记录。

```sh
curl -fsS -D - "https://doh.example.net/dns-query?dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE" -o answer.bin
```

也可创建原始查询并检查 POST。Windows PowerShell 使用 `curl.exe`。

```sh
node -e "require('node:fs').writeFileSync('query.bin',Buffer.from('AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE','base64url'))"
curl -fsS -D - -H "Content-Type: application/dns-message" --data-binary @query.bin "https://doh.example.net/dns-query" -o answer.bin
curl -fsS --doh-url "https://doh.example.net/dns-query" "https://example.com/" -o example.html
```

两种直接查询应返回 HTTP 200、`Content-Type: application/dns-message` 和 `Cache-Control: no-store`。最后一条让 curl 使用该服务解析目标站点。curl 默认通过系统解析 DoH 主机名，也可按需用 `--resolve` 指定实际入口 IP。 [curl 选项文档](https://curl.se/docs/manpage.html#--doh-url)

### Windows 11 原生 DoH

1. 配置前用 `Resolve-DnsName doh.example.net -Type A` 查出部署入口的一个可达 IPv4 地址并记下当前网卡 DNS 配置。
2. 在管理员 PowerShell 注册该 IP 到 HTTPS 模板的映射。把下例中的文档示例 IP 替换为实际地址。

```powershell
Add-DnsClientDohServerAddress -ServerAddress '192.0.2.10' -DohTemplate 'https://doh.example.net/dns-query' -AllowFallbackToUdp $False -AutoUpgrade $True
```

3. 在 **设置 → 网络和 Internet → 当前网卡 → DNS 服务器分配** 中，将首选 DNS 设为同一个入口 IP，启用加密并关闭明文回退。如果 IP 已存在于 Windows DoH 映射中，用 `Set-DnsClientDohServerAddress` 更新对应条目。验证前用 `Clear-DnsClientCache` 清理缓存，再用 `Resolve-DnsName example.com -Type A` 发起查询。要确认实际传输，可检查该客户端是否只向配置的入口发送 HTTPS DNS 请求。

Windows 的原生配置以 IP 为索引，托管平台调整入口地址后需更新对应配置。IPv6 网卡的 DNS 地址应使用经验证可达且支持 HTTPS 的 IPv6 入口。 [Microsoft DoH 配置说明](https://learn.microsoft.com/en-us/windows-server/networking/dns/doh-client-support)

### Android Intra

打开 Intra 设置，在 DNS 服务器选项选择 **Custom server URL**，输入完整的 HTTPS URL。返回主界面打开 Intra，接受 Android 的本地 VPN 权限提示，再用浏览器发起一次新域名查询并检查 Intra 的活动记录。 [Intra 自定义服务器说明](https://github.com/Jigsaw-Code/Intra/issues/514)

### Firefox 和 Chromium

- **Firefox** · 打开 **设置 → 隐私与安全 → DNS over HTTPS → 高级设置**。选择最高保护，选择自定义提供商并填入完整 URL。通过 `about:networking#dns` 检查新查询是否使用 TRR。 [Mozilla 配置文档](https://support.mozilla.org/en-US/kb/dns-over-https)
- **Chrome / Chromium** · 打开 `chrome://settings/security`，开启 **使用安全 DNS**，选择自定义提供商并填入完整 URL。确认浏览器接受地址后，使用未缓存域名检查实际查询。部分受管设备会锁定此设置。 [Chrome 配置文档](https://support.google.com/chrome/answer/10468685)

## 转发与故障行为

- 默认逐字节转发 DNS 报文，保留 ID、TTL、标志位、DNSSEC 和 EDNS。应用检查 DNS 头、QR 位、节计数、问题和资源记录的线格式边界，以及名称指针的基本范围。启用 Total-ECH 时，修改范围见上节。
- 合法的上游 DNS 回复以 HTTP 200 原样返回，包括 NXDOMAIN 和 SERVFAIL。备用切换以 HTTP、网络和报文有效性为依据。
- 方法或请求不合规时返回 400、405、413 或 415，未知路径返回 404。配置异常返回 500。两次均失败时依据最后一次尝试返回 502 或 504。
- 应用禁用 HTTP 缓存，不向上游复制客户端 Cookie、Authorization、转发 IP 等请求头，也不记录域名、客户端 IP 或 DNS 报文。上游仍会收到 DNS 报文中的 EDNS 等数据。托管平台和上游可能独立处理访问数据，GET 的查询会出现在 URL 中。

## 许可证

MIT，见 [LICENSE](LICENSE)。
