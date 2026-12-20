// 可选的 SOCKS5 出站支持：当直连与 ProxyIP 都不可用时作为落地中转。
// 支持无认证与「用户名/密码」认证（RFC 1928 / RFC 1929）。

import { connect } from 'cloudflare:sockets';

/**
 * 解析 SOCKS5 配置串，形如：
 *   host:port
 *   user:pass@host:port
 * @param {string} raw 配置串
 * @returns {{host: string, port: number, user: string, pass: string}} 解析结果
 */
function parseSocks5(raw) {
  let auth = '';
  let server = raw;
  const at = raw.lastIndexOf('@');
  if (at !== -1) {
    auth = raw.slice(0, at);
    server = raw.slice(at + 1);
  }
  const colon = server.lastIndexOf(':');
  const host = server.slice(0, colon);
  const port = Number(server.slice(colon + 1));
  let user = '';
  let pass = '';
  if (auth) {
    const sep = auth.indexOf(':');
    user = sep === -1 ? auth : auth.slice(0, sep);
    pass = sep === -1 ? '' : auth.slice(sep + 1);
  }
  return { host, port, user, pass };
}

/**
 * 通过 SOCKS5 代理建立到目标的连接，完成握手后返回 socket。
 * @param {string} socks5 配置串
 * @param {string} targetHost 目标主机
 * @param {number} targetPort 目标端口
 * @returns {Promise<import('cloudflare:sockets').Socket>} 握手完成的 socket
 */
export async function connectViaSocks5(socks5, targetHost, targetPort) {
  const { host, port, user, pass } = parseSocks5(socks5);
  const socket = connect({ hostname: host, port });
  await socket.opened;

  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();

  // 1) 方法协商：支持「无认证(0x00)」与「用户名密码(0x02)」。
  await writer.write(new Uint8Array([0x05, 0x02, 0x00, 0x02]));
  const methodResp = (await reader.read()).value;
  if (!methodResp || methodResp[0] !== 0x05) {
    throw new Error('SOCKS5 握手失败');
  }

  // 2) 按需做用户名/密码认证。
  if (methodResp[1] === 0x02) {
    const u = new TextEncoder().encode(user);
    const p = new TextEncoder().encode(pass);
    const authReq = new Uint8Array([0x01, u.length, ...u, p.length, ...p]);
    await writer.write(authReq);
    const authResp = (await reader.read()).value;
    if (!authResp || authResp[1] !== 0x00) {
      throw new Error('SOCKS5 认证失败');
    }
  }

  // 3) CONNECT 请求：以域名形式(0x03)发送目标，交由 SOCKS5 服务端解析。
  const domain = new TextEncoder().encode(targetHost);
  const req = new Uint8Array([
    0x05, 0x01, 0x00, 0x03, domain.length, ...domain,
    (targetPort >> 8) & 0xff, targetPort & 0xff,
  ]);
  await writer.write(req);
  const connectResp = (await reader.read()).value;
  if (!connectResp || connectResp[1] !== 0x00) {
    throw new Error('SOCKS5 连接目标失败');
  }

  writer.releaseLock();
  reader.releaseLock();
  return socket;
}
