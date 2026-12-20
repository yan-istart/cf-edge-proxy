// 订阅生成：把「优选 IP 列表 × UUID」展开成节点，并输出多种客户端格式。
// 支持 ?format=base64|clash|singbox，默认 base64（通用 v2ray/Nextin 订阅）。

/**
 * 为单个 UUID + 单条优选 IP 生成 VLESS 节点链接。
 * @param {string} uuid 用户 UUID
 * @param {object} ip 优选条目 {host, port, remark}
 * @param {object} config 运行期配置
 * @param {number} index 序号，用于去重命名
 * @returns {string} vless:// 链接
 */
function buildVlessLink(uuid, ip, config, index) {
  const params = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    sni: config.host,
    fp: 'chrome',
    type: 'ws',
    host: config.host,
    path: config.wsPath,
  });
  const name = `${config.nodeName}-${ip.remark}-${index}`;
  return `vless://${uuid}@${ip.host}:${ip.port}?${params.toString()}#${encodeURIComponent(name)}`;
}

/**
 * 生成 base64 通用订阅（v2rayN / Nextin / sing-box 节点订阅均可识别）。
 * @param {object} config 运行期配置
 * @returns {string} base64 文本
 */
function buildBase64Subscription(config) {
  const links = [];
  config.uuids.forEach((uuid) => {
    config.preferredIPs.forEach((ip, i) => {
      links.push(buildVlessLink(uuid, ip, config, i + 1));
    });
  });
  return btoa(links.join('\n'));
}

/**
 * 生成 Clash/Mihomo YAML 订阅（Nextin 原生内核即 Mihomo）。
 * @param {object} config 运行期配置
 * @returns {string} YAML 文本
 */
function buildClashSubscription(config) {
  const proxies = [];
  const names = [];
  config.uuids.forEach((uuid, u) => {
    config.preferredIPs.forEach((ip, i) => {
      const name = `${config.nodeName}-${ip.remark}-${u + 1}-${i + 1}`;
      names.push(name);
      proxies.push(
        [
          `  - name: "${name}"`,
          `    type: vless`,
          `    server: ${ip.host}`,
          `    port: ${ip.port}`,
          `    uuid: ${uuid}`,
          `    network: ws`,
          `    tls: true`,
          `    udp: true`,
          `    servername: ${config.host}`,
          `    client-fingerprint: chrome`,
          `    ws-opts:`,
          `      path: "${config.wsPath}"`,
          `      headers:`,
          `        Host: ${config.host}`,
        ].join('\n'),
      );
    });
  });

  return [
    'port: 7890',
    'socks-port: 7891',
    'allow-lan: false',
    'mode: rule',
    'log-level: info',
    'proxies:',
    proxies.join('\n'),
    'proxy-groups:',
    '  - name: 节点选择',
    '    type: select',
    '    proxies:',
    ...names.map((n) => `      - "${n}"`),
    'rules:',
    '  - MATCH,节点选择',
    '',
  ].join('\n');
}

/**
 * 生成 sing-box JSON 订阅（outbounds 片段）。
 * @param {object} config 运行期配置
 * @returns {string} JSON 文本
 */
function buildSingboxSubscription(config) {
  const outbounds = [];
  config.uuids.forEach((uuid, u) => {
    config.preferredIPs.forEach((ip, i) => {
      outbounds.push({
        type: 'vless',
        tag: `${config.nodeName}-${ip.remark}-${u + 1}-${i + 1}`,
        server: ip.host,
        server_port: ip.port,
        uuid,
        tls: { enabled: true, server_name: config.host, utls: { enabled: true, fingerprint: 'chrome' } },
        transport: { type: 'ws', path: config.wsPath, headers: { Host: config.host } },
      });
    });
  });
  return JSON.stringify({ outbounds }, null, 2);
}

/**
 * 根据 format 返回订阅响应。
 * @param {string} format base64 | clash | singbox
 * @param {object} config 运行期配置
 * @returns {Response} 订阅响应
 */
export function buildSubscriptionResponse(format, config) {
  if (format === 'clash') {
    return new Response(buildClashSubscription(config), {
      headers: { 'content-type': 'text/yaml; charset=utf-8' },
    });
  }
  if (format === 'singbox') {
    return new Response(buildSingboxSubscription(config), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
  return new Response(buildBase64Subscription(config), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
