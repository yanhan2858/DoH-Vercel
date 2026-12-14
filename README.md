# DoH-Vercel V0.2.1

[English](README_EN.md) · [更新记录](CHANGELOG.md)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fyanhan2858%2F-DoH-Vercel)

DoH-Vercel 是一个轻量级 DNS-over-HTTPS（DoH）转发器，使用 TypeScript 和 Vercel Node.js 24 Functions，运行时零第三方依赖。它支持 [RFC 8484](https://www.rfc-editor.org/rfc/rfc8484.html) 的 GET（Base64URL 参数）与二进制 POST，统一通过 POST 向管理员设置的 HTTPS 上游转发。首次部署无需设置环境变量，默认使用 Cloudflare 公共解析器，入口为 `/hikari`。

- 普通查询透明转发，保留 DNS ID、TTL、DNSSEC 与 EDNS。支持 A、AAAA、CNAME、TXT、MX、HTTPS 和 SVCB 等类型。
- 可选故障切换。正常的 NXDOMAIN、SERVFAIL 和 NOERROR 无数据回复会以 HTTP 200 返回，切换只处理上游传输或响应异常。
- 可选 Total-ECH。只处理清单中主机的 HTTPS（TYPE 65）查询。默认关闭。

## 在 Vercel 控制台部署

Vercel 的公开条款将代理列为禁止用途，未列明固定上游 DoH 转发的例外。请在 Vercel 确认你的用途获准后使用以下流程。Hobby 另限个人非商业用途。 [可接受使用政策](https://vercel.com/legal/acceptable-use-policy) · [公平使用指南](https://vercel.com/docs/limits/fair-use-guidelines) · [Hobby 套餐](https://vercel.com/docs/plans/hobby)


> **⚠️ 建议首次部署前设置自定义 DoH 路径。** 默认的 `/hikari` 容易被自动扫描发现。使用自定义路径可以减少通用路径扫描。自定义路径本身不提供身份认证或速率限制，也不能保证避开针对域名、SNI 或 IP 的封锁。

部署者可在导入页面的 **Environment Variables** 中自行填写 `DOH_PATH`。未设置时使用 `/hikari`，不会额外开放旧的 `/dns-query` 入口。请在自己的设备上保存实际路径。 [Vercel 环境变量](https://vercel.com/docs/environment-variables)

> **⚠️ 中国大陆网络兼容性。** 部分网络和运营商访问 `*.vercel.app` 时可能遭遇 DNS 污染、连接重置或超时。建议使用自定义域名，并从实际客户端所在网络验证。部署显示 Ready 只代表平台完成部署。 [Vercel 中国大陆网络说明](https://vercel.com/docs/regions#improve-access-for-visitors-in-mainland-china) · [DNS 污染测量](https://www.usenix.org/conference/usenixsecurity21/presentation/hoang)

1. 将这份源码放在你有权限访问的 GitHub、GitLab 或 Bitbucket 仓库。登录 Vercel，选择 **Add New → Project**，授权 Vercel 访问该仓库后点击 **Import**。
2. **Framework Preset** 选择 **Other**。**Root Directory** 选包含 `package.json` 和 `vercel.json` 的目录。项目的 `package.json` 已指定 Node.js 24.x。如果控制台提供 Node.js 版本选择，使用 **24.x**。保留默认的安装、构建和输出设置。
3. 如需自定义入口，在 **Environment Variables** 添加 `DOH_PATH`，然后点击 **Deploy**。部署变为 **Ready** 后，复制项目域名并加上你的路径。未设置时加 `/hikari`，例如 `https://doh.example.net/hikari`。
4. 在目标客户端的网络里，用浏览器打开该 URL，并在尾部加上 `?dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE`。这一请求查询 `example.com` 的 A 记录。浏览器通常会下载一个二进制文件。在开发者工具的 **Network** 面板可检查 HTTP 200 和响应头 `Content-Type: application/dns-message`。直接打开不带查询参数的入口，返回 HTTP 400 属于预期行为。

在 **Settings → Domains** 添加自己的域名，按照控制台给出的记录配置 DNS，等待 HTTPS 证书签发，再从客户端所在网络测试。客户端需要能直接访问 DoH 地址，登录保护或重定向会影响解析。 [Git 项目导入](https://vercel.com/docs/git) · [Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js) · [添加自定义域名](https://vercel.com/docs/domains/working-with-domains/add-a-domain)

### 可选 Cloudflare 代理

如果自定义域名直连 Vercel 的速度或稳定性不理想，可以在目标网络里对比开启 Cloudflare 代理前后的表现。Cloudflare 会增加一跳，Vercel 通常不建议叠加外部代理。这个选项不保证提速，可在效果不理想时切回 **DNS only**。 [Vercel 外部代理说明](https://vercel.com/docs/security/reverse-proxy) · [Cloudflare 代理状态](https://developers.cloudflare.com/dns/proxy-status/)

1. 在 **Vercel → Settings → Domains** 添加自定义子域名。在 Cloudflare 的 **DNS → Records** 按 Vercel 提供的值创建记录，先选 **DNS only**（灰云）。等待 Vercel 完成域名验证和 HTTPS 证书签发，从客户端网络确认该域名直连可用。
2. 在 Cloudflare 的 **SSL/TLS → Overview** 选择 **Full (strict)**，再把提供 DoH 的 DNS 记录切换为 **Proxied**（橙云）。保留 Vercel 域名验证记录。确保 `/.well-known/acme-challenge/*` 的 HTTP 验证不被重定向，并对 `/.well-known/vercel/*` 禁用缓存，方便验证和续证。 [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/) · [Vercel 证书与验证路径](https://vercel.com/docs/security/reverse-proxy#prerequisites)
3. 打开 Cloudflare 的 **Caching → Cache Rules**，为 DoH 子域名设置 **Cache eligibility → Bypass cache**。如果这个域名还承载其他服务，可以按主机名和实际 DoH 路径精确匹配，同时确保上一步的验证路径也不缓存。应用发出的 `Cache-Control: no-store` 应保留。 [Cloudflare Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/)
4. 把[开发与诊断](#开发与诊断)中的 URL 换成这个自定义域名和真实路径，分别测试 GET 和 POST。两种请求都应返回 HTTP 200、`Content-Type: application/dns-message` 和 `Cache-Control: no-store`，不应出现 `CF-Cache-Status: HIT`。如果返回跳转、验证页面或证书错误，先切回 **DNS only** 对照测试。

### 部署自动化状态

Vercel 的 Deploy Button 面向公开源码模板，并支持给部署者提供环境变量填写框。REST API 可在部署前写入项目环境变量，需要部署者的访问令牌或已授权的集成。部署者可以在控制台设置自定义路径。 [Deploy Button](https://vercel.com/docs/deploy-button) · [按钮的变量配置](https://vercel.com/docs/deploy-button/environment-variables) · [Vercel REST API](https://vercel.com/docs/rest-api)

### 使用限制

- Vercel 的平台文档目前说明其入口不支持原生 IPv6。通过 IPv4 访问本服务仍可以查询 AAAA 记录。IPv6 客户端能否接入取决于实际部署入口。 [Vercel IPv6 说明](https://vercel.com/docs/domains/troubleshooting#ipv6-support)
- 每次查询会调用一次 Function。项目限制 DNS 报文为 65,535 字节，单次函数最长 25 秒。平台还限制 URL 和请求体大小，较大的 DNS 报文应使用 POST。调用、CPU、内存和流量额度以 Vercel 控制台及文档为准。 [函数限制](https://vercel.com/docs/functions/limitations) · [平台限制](https://vercel.com/docs/limits) · [用量与计费](https://vercel.com/docs/functions/usage-and-pricing)

## 环境变量

首次部署可以不添加任何变量。已有部署若使用 `/kiminohoshi`，继续保留 `DOH_PATH=/kiminohoshi`。线上可在 **Settings → Environment Variables** 编辑，并选择对应的部署环境。**变量变更只对新部署生效，修改后需要到 Deployments 重新部署。** [环境变量](https://vercel.com/docs/environment-variables) · [环境变量模板](.env.example)

| 变量 | 未设置时 | 用途 |
| --- | --- | --- |
| `DOH_PATH` | `/hikari` | 大小写敏感的绝对路径。每段仅允许 ASCII 字母、数字、下划线和连字符。路径末尾不加斜线，保留的 `/api` 命名空间不可用于公开入口。 |
| `UPSTREAM_DOH` | `https://cloudflare-dns.com/dns-query` | 主上游的完整 HTTPS URL。 |
| `FALLBACK_DOH` | `https://security.cloudflare-dns.com/dns-query` | 备用上游的完整 HTTPS URL。默认备用会过滤恶意软件域名，解析策略与主上游不同。 |
| `UPSTREAM_TIMEOUT_MS` | `3000` | 每次上游尝试的时间预算，单位毫秒，取 1–10000 的整数。可选 ECH 探测共用这次尝试的剩余时间。 |
| `ENABLE_FALLBACK` | `false` | 使用小写 `true` 启用备用上游。允许的值为 `true` 和 `false`。 |
| `ENABLE_TOTAL_ECH` | `false` | 只有小写 `true` 启用 ECH 注入。 |
| `TOTAL_ECH_DOMAINS` | 空清单 | 允许尝试注入的完整主机名。留空时不注入。 |

未设置的变量使用默认值。通过控制台设置路径、上游或超时时，请填写有效值，避免保存为空字符串。上游 URL 可携带管理员设置的查询参数，禁止内嵌用户名、密码或 URL 片段。避免把服务自身设置为上游。 [Cloudflare 公共及安全过滤解析器](https://developers.cloudflare.com/1.1.1.1/setup/#dns-over-https)

## 可选 ECH 与域名清单

1. 在 Vercel 项目中设定 `ENABLE_TOTAL_ECH=true`。
2. 在 `TOTAL_ECH_DOMAINS` 中填写主机名，用英文逗号 `,` 分隔。格式示例为 `www.pixiv.net,www.example.com`，其中 `www.example.com` 是占位名称。新增条目无需修改源码。
3. 保存、重新部署后，先用支持 HTTPS 记录的 DNS 工具查看新站点的 TYPE 65 回复是否含有 `ech`，再用已配置该 DoH 地址的浏览器访问站点。在 Chrome 或 Edge 的开发者工具 **Security** 或 **Privacy and security** 面板里选择站点，检查连接详情是否显示 `Encrypted ClientHello: enabled`。DNS 回包有 `ech` 只说明客户端获得了可尝试的配置，最终以握手结果为准。

清单按完整主机名精确匹配。每项两端的空格、字母大小写和一个尾点不影响匹配。`www.pixiv.net` 只匹配自身，`pixiv.net` 及其他子域需分别列出。只填主机名，可以使用 IDN 的 ASCII/Punycode 形式。清单不支持通配符、URL、端口或中文逗号。变量未设置或值为空时保持透明转发。

注入还要求实际目标的 A/AAAA 地址位于 Cloudflare 公布的网段，并且 ECH 配置有效。网段归属只提供地址证据，浏览器是否能协商 ECH 需要实际验证。已有 ECH 的记录会保留。可安全修改的 ServiceMode 记录会保留原有参数；满足条件的 SOA 支撑 NODATA 可合成 HTTPS ServiceMode 记录，TTL 最长 60 秒。存在 DNSSEC 保护、证据不充分、配置过期或探测失败时会返回原始响应。ECH 配置按有效期短时缓存，最多一小时。 [Cloudflare ECH](https://developers.cloudflare.com/ssl/edge-certificates/ech/) · [Cloudflare 网段](https://www.cloudflare.com/ips/) · [RFC 9848](https://www.rfc-editor.org/rfc/rfc9848.html)

## 客户端配置与验收

以下示例中的 `https://doh.example.net/hikari` 都应替换为可达的实际地址，包括正确的路径。

### Chrome 和 Edge

1. **Chrome** 打开 `chrome://settings/security`，开启 **使用安全 DNS**，选择自定义提供商。
2. **Edge** 打开 **设置 → 隐私、搜索和服务 → 安全性**，开启 **使用安全 DNS**，选择自定义服务提供商。
3. 将完整 DoH URL 填进对应浏览器的设置，打开一个未缓存的网站验证解析。测 ECH 时另选清单里已验证的站点，检查上述 DevTools 状态。系统代理或浏览器代理会改变实际解析路径。

**已验证。** 此前在 Windows 11 上，Chrome 和 Edge 分别直接填入项目 DoH 地址，关闭系统代理和 TUN 后访问 `www.pixiv.net`，均报告 ECH 已启用。这是 V0.2 部署的实测结果。 [Chrome 安全 DNS](https://support.google.com/chrome/answer/10468685?co=GENIE.Platform%3DDesktop) · [Edge 安全 DNS](https://support.microsoft.com/en-us/edge/securely-browse-the-web-in-microsoft-edge)

### Windows 11 原生 DoH

1. 打开 **设置 → 网络和 Internet**，选择当前连接，在 **DNS 服务器分配** 旁点击 **编辑**。先记下原设置。
2. 选择 **手动** 并开启所需的地址族，在 **首选 DNS** 填入解析器入口可达的 IP 地址。如果界面提供 **DNS over HTTPS → 开启（手动模板）**，填写完整 DoH URL，并按需关闭明文回退。保存后再测试。如果界面不提供自定义模板选项，可按 Microsoft 文档先注册 IP 与模板的映射。
3. 使用由你控制或可稳定访问的入口地址。入口 IP 变化后需更新映射；如果解析失效，可以恢复原 DNS 设置。

**兼容性待验收。** Windows 11 的系统 DNS 客户端可以通过 DoH 发送普通 DNS 查询。该系统客户端到本项目的端到端兼容性尚未单独验证，浏览器也不一定从系统解析路径获得 ECH 配置。在一次仅配置 Windows DoH 的 Pixiv 直连复测中，Chrome 实际使用了明文 UDP DNS。测试浏览器 ECH 时，应在浏览器自身的安全 DNS 设置中填入项目 URL，并检查实际握手。 [Windows 11 排查与模板说明](https://learn.microsoft.com/en-us/windows-server/networking/dns/troubleshoot-dns-over-https-server) · [IP 与模板注册](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-dnsclient)

### Android Intra

打开 Intra 的 **Settings → Select DNS over HTTPS Server → Custom server URL**，填写完整 DoH URL。返回主界面开启 Intra，接受 Android 本地 VPN 提示。打开一个未缓存的网站，在 Intra 的查询活动中检查解析是否成功。

**兼容性待验收。** 尚未在 Android Intra 实机完成端到端验收。Intra 提供 DNS 传输，浏览器的 ECH 协商另行验证。 [Intra 项目](https://github.com/Jigsaw-Code/Intra) · [自定义服务器说明](https://github.com/Jigsaw-Code/Intra/issues/514)

Firefox 可在 **设置 → 隐私与安全 → DNS over HTTPS** 中选择自定义提供商。此客户端也尚未完成端到端验收。 [Mozilla 配置指南](https://support.mozilla.org/en-US/kb/dns-over-https)

## 开发与诊断

安装含 npm 的 Node.js 24，然后在项目根目录运行以下命令。

~~~sh
npm ci
npm run typecheck
npm test
~~~

本地测试模拟上游，覆盖默认配置、GET/POST、DNS 二进制完整性、异常与故障切换、清单精确匹配、ECH 注入和安全回退。已关联开发项目时，可运行 `vercel build` 进行本地构建检查。构建产物本身不执行线上验收。 [Vercel 本地构建](https://vercel.com/docs/cli/build)

第一个命令发出 GET，第二个命令生成相同的二进制查询，第三个命令发出 POST。Windows 请使用 `curl.exe`，并保留引号。

~~~sh
curl -fsS -D - "https://doh.example.net/hikari?dns=AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE" -o answer.bin
node -e "require('node:fs').writeFileSync('query.bin', Buffer.from('AAABAAABAAAAAAAAB2V4YW1wbGUDY29tAAABAAE', 'base64url'))"
curl -fsS -D - -H "Content-Type: application/dns-message" --data-binary "@query.bin" "https://doh.example.net/hikari" -o answer.bin
~~~

应用返回 `Cache-Control: no-store`，不主动将客户端 IP、Cookie 或 Authorization 转发给上游，也不在应用日志中记录查询域名或 DNS 报文。托管平台和上游有各自的数据处理流程，GET 的 DNS 参数会出现在 URL 中。直接访问 `/api/doh` 会返回 404。参数、方法、大小或媒体类型不合规分别可返回 400、405、413 或 415，配置错误返回 500，上游失败或超时返回 502 或 504。

## 许可证

[MIT](LICENSE) · ECH 实现参考 [Total-ECH](https://github.com/RememberOurPromise/Total-ECH)。
