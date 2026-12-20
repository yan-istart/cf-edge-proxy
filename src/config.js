// 运行期配置解析：把 Worker 的环境变量（env）归一成一份结构化配置。
// 所有可调项都走环境变量，部署后改配置无需改代码，便于长期少维护。

import { DEFAULT_PREFERRED_IPS } from './preferred-ips.js';

/**
 * 将逗号/空格/换行分隔的字符串拆成去空的数组。
 * @param {string | undefined} raw 原始字符串
 * @returns {string[]} 拆分后的非空片段
 */
function splitList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[\s,，\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 校验字符串是否为合法 UUID（宽松校验：8-4-4-4-12 的十六进制）。
 * @param {string} value 待校验值
 * @returns {boolean} 是否为合法 UUID
 */
export function isValidUUID(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/**
 * 解析一条「优选 IP」配置。支持三种写法：
 *   1.2.3.4                → 地址 1.2.3.4，端口沿用默认，备注取地址
 *   1.2.3.4:2053           → 指定端口
 *   1.2.3.4:2053#香港移动   → 指定端口并带备注
 * 也支持域名形式（如 cf.090227.xyz）。
 * @param {string} entry 单条配置
 * @param {number} fallbackPort 未显式指定端口时使用的端口
 * @returns {{host: string, port: number, remark: string}} 解析结果
 */
function parsePreferredEntry(entry, fallbackPort) {
  let remark = '';
  let main = entry;
  const hashIndex = entry.indexOf('#');
  if (hashIndex !== -1) {
    remark = decodeURIComponent(entry.slice(hashIndex + 1));
    main = entry.slice(0, hashIndex);
  }
  let host = main;
  let port = fallbackPort;
  // 仅当最后一段是纯数字端口时才切分，避免误伤 IPv6。
  const lastColon = main.lastIndexOf(':');
  if (lastColon !== -1 && /^\d+$/.test(main.slice(lastColon + 1))) {
    host = main.slice(0, lastColon);
    port = Number(main.slice(lastColon + 1));
  }
  return { host: host.trim(), port, remark: remark.trim() || host.trim() };
}

/**
 * 从 env 构建运行期配置。
 * @param {Record<string, string | undefined>} env Worker 环境变量
 * @param {URL} url 当前请求 URL，用于推断对外访问域名
 * @returns {object} 归一化后的配置对象
 */
export function buildConfig(env, url) {
  const uuids = splitList(env.UUID);
  const tlsPort = Number(env.TLS_PORT || 443);

  // 优选 IP：未配置时用内置列表，保证开箱可用。
  const preferredRaw = splitList(env.PREFERRED_IPS);
  const preferredSource = preferredRaw.length ? preferredRaw : DEFAULT_PREFERRED_IPS;
  const preferredIPs = preferredSource.map((item) => parsePreferredEntry(item, tlsPort));

  return {
    // 身份：允许多个 UUID，多设备/家人共用。
    uuids,
    // 访问 Worker 的对外主机名（自定义域名）。默认取当前请求域名。
    host: env.HOST || url.hostname,
    // 订阅路径令牌：保护订阅不被遍历。默认用第一个 UUID。
    subToken: env.SUB_TOKEN || uuids[0] || '',
    // ProxyIP：回源访问「托管在 Cloudflare 上的站点」时的中转落地。
    proxyIPs: splitList(env.PROXYIP),
    // 可选 SOCKS5 出站（形如 user:pass@host:port 或 host:port）。
    socks5: (env.SOCKS5 || '').trim(),
    // 仅通过 SOCKS5 出站（关闭直连），用于纯中转场景。
    socks5Only: /^(1|true|yes)$/i.test(env.SOCKS5_ONLY || ''),
    // VLESS over WS 的路径。
    wsPath: env.WS_PATH || '/',
    tlsPort,
    preferredIPs,
    // DNS over HTTPS，用于 UDP(53) 查询转发。
    dohURL: env.DOH_URL || 'https://1.1.1.1/dns-query',
    // 订阅里节点备注前缀。
    nodeName: env.NODE_NAME || 'CF-EdgeProxy',
  };
}
