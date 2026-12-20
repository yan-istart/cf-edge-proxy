# cf-edge-proxy

基于 **Cloudflare Workers** 的自建边缘代理：用 VLESS over WebSocket + TLS 搭一条备用线路，自带优选 IP、多格式订阅与本地测速脚本。一次部署，长期少维护。

> ⚠️ **免责声明**：本项目仅供学习研究与自建备用线路之用。将 Cloudflare 作为代理/VPN 使用可能违反其服务条款，并可能受当地法律法规约束，请自行评估风险、合规使用，不要用于任何非法用途。作者不对使用后果负责。

## ✨ 特性

- **VLESS over WebSocket + TLS**：Cloudflare Workers 上唯一稳定可行的方案，兼容 v2rayN、Nextin（Mihomo 内核）、Clash.Meta、sing-box 等主流客户端。
- **多 UUID**：一个 Worker 可配置多个 UUID，多设备或家人分开使用、分开吊销。
- **优选 IP 内置 + 可覆盖**：自带一份默认优选域名开箱即用；通过 `PREFERRED_IPS` 环境变量即可替换成你本地实测的最优线路。
- **本地测速脚本**：`scripts/speedtest.sh` 封装 CloudflareSpeedTest，一条命令挑出你当前网络下延迟最低的 IP，并直接输出成可填入的格式。
- **多格式订阅**：一个订阅地址，`?format=` 切换 `base64`（通用）/ `clash` / `singbox`。
- **订阅令牌保护**：订阅路径由 `SUB_TOKEN` 保护，避免被遍历。
- **ProxyIP 兜底**：访问「托管在 Cloudflare 上的网站」时自动切到 ProxyIP 中转，解决 Workers 回源自身的限制。
- **可选 SOCKS5 出站**：需要固定落地 IP 时，可把出站转发到你的 SOCKS5 服务器。
- **伪装首页**：非订阅、非代理请求返回一个无害页面，降低被探测的概率。

## 🧭 工作原理

```
客户端(Nextin/v2rayN) ──TLS──▶ 优选IP(Cloudflare 边缘) ──▶ Worker ──▶ 目标网站
                                                             └─(回源CF站点/固定落地)─▶ ProxyIP / SOCKS5
```

Cloudflare Workers 只能提供「WebSocket + 出站 TCP」，无法承载 Reality/XTLS/XHTTP。因此本项目用 VLESS 明文协议跑在 WebSocket 上，外层 TLS 交给 Cloudflare 边缘，客户端连接形式为 `vless://...?type=ws&security=tls`。

## 🚀 快速开始

### 0️⃣ 准备

- 一个 Cloudflare 账号，以及一个已 **接入 Cloudflare 且状态为 Active** 的域名（Zone）。
- 本地安装 Node.js 18+。

```bash
git clone https://github.com/yan-istart/cf-edge-proxy.git
cd cf-edge-proxy
npm install
npx wrangler login
```

### 1️⃣ 生成 UUID

```bash
uuidgen | tr 'A-Z' 'a-z'
# 多个用逗号连接，例如：aaaa...,bbbb...
```

### 2️⃣ 配置

敏感项用 secret 注入（推荐）：

```bash
npx wrangler secret put UUID         # 必填：一个或多个 UUID
npx wrangler secret put SUB_TOKEN    # 可选：订阅路径令牌，留空默认用第一个 UUID
npx wrangler secret put PROXYIP      # 可选：回源 CF 站点时的中转
```

非敏感项可写在 `wrangler.jsonc` 的 `vars` 里（`HOST`、`WS_PATH`、`NODE_NAME`、`PREFERRED_IPS` 等）。本地开发可复制 `.dev.vars.example` 为 `.dev.vars`。

| 环境变量 | 必填 | 说明 |
| --- | :---: | --- |
| `UUID` | ✅ | 一个或多个 UUID，逗号分隔 |
| `HOST` | | 对外自定义域名；留空取请求域名 |
| `SUB_TOKEN` | | 订阅路径令牌；留空用第一个 UUID |
| `WS_PATH` | | WebSocket 路径，默认 `/` |
| `PREFERRED_IPS` | | 优选 IP 列表，留空用内置默认 |
| `PROXYIP` | | 回源 Cloudflare 站点时的中转落地 |
| `SOCKS5` / `SOCKS5_ONLY` | | 可选 SOCKS5 出站 |
| `DOH_URL` | | UDP(53) DNS 转发的 DoH 地址 |
| `NODE_NAME` | | 订阅节点名前缀 |

### 3️⃣ 部署

```bash
npm run deploy
```

部署后到 Cloudflare 面板给 Worker 绑定一个自定义域名（如 `proxy.yourdomain.com`），并把该域名填入 `HOST`。
> `workers.dev` 默认域名在中国大陆通常不可直连，务必绑定自定义域名。

### 4️⃣ 测速并写入优选 IP

```bash
npm run speedtest
# 复制输出，逗号连接后：
npx wrangler secret put PREFERRED_IPS
```

### 5️⃣ 导入客户端

订阅地址：

```
https://<HOST>/<SUB_TOKEN>              # base64 通用订阅（v2rayN / Nextin）
https://<HOST>/<SUB_TOKEN>?format=clash # Clash/Mihomo（Nextin 内核）
https://<HOST>/<SUB_TOKEN>?format=singbox
```

把订阅地址粘贴进 Nextin / v2rayN / Clash.Meta 即可。

## 🛠️ 本地开发

```bash
npm run dev     # 本地调试
npm run tail    # 查看线上日志
```

## ⚠️ 已知限制

- UDP 仅支持 DNS(53)，经 DoH 转发；其它 UDP（游戏、部分语音）不可用。
- 速度与稳定性取决于优选 IP 与当前网络，晚高峰可能变慢，建议定期重跑测速。
- 免费版 Workers 每天有请求额度限制，作为备用线路足够，重度使用请评估。

## 🤝 参与贡献

欢迎通过 [Issues](https://github.com/yan-istart/cf-edge-proxy/issues) 反馈问题、通过 [Pull Requests](https://github.com/yan-istart/cf-edge-proxy/pulls) 提交改进。请勿在 issue / PR 中提交任何 UUID、订阅地址或私人信息。

## ☕ 支持与交流

如果这个项目帮到了你，欢迎自愿请我喝杯咖啡。打赏完全自愿，不影响功能使用和问题反馈。

<table>
  <tr>
    <th align="center">微信</th>
    <th align="center">支付宝</th>
  </tr>
  <tr>
    <td align="center"><img src="./docs/sponsor/wechat.png" alt="微信" width="180" /></td>
    <td align="center"><img src="./docs/sponsor/alipay.png" alt="支付宝" width="180" /></td>
  </tr>
</table>

- QQ：410561938
- 邮箱：410561938@qq.com
- 使用问题请优先提交 [Issues](https://github.com/yan-istart/cf-edge-proxy/issues)

## 📄 许可证

本项目以 [MIT](LICENSE) 协议开源。第三方依赖（如 Wrangler、CloudflareSpeedTest）遵循各自许可证。
