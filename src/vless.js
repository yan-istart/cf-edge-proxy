// VLESS over WebSocket 协议处理。
//
// Cloudflare Workers 只能建立「出站 TCP（cloudflare:sockets 的 connect）」与
// WebSocket，无法承载 Reality/XTLS/XHTTP 这类需要底层 TLS 控制的传输。因此这里
// 采用业界在 Workers 上唯一可行的组合：VLESS 明文协议跑在 WebSocket 之上，外层
// TLS 由 Cloudflare 边缘负责。客户端侧对应 `vless://...?type=ws&security=tls`。

import { connect } from 'cloudflare:sockets';
import { connectViaSocks5 } from './socks5.js';

/**
 * WebSocket 升级入口：接管连接并开始处理 VLESS 流量。
 * @param {Request} request 携带 Upgrade: websocket 的请求
 * @param {object} config 运行期配置
 * @returns {Response} 101 Switching Protocols 响应
 */
export function handleVLESSOverWS(request, config) {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();

  // 0-RTT：部分客户端把首包放在 Sec-WebSocket-Protocol 里。
  const earlyDataHeader = request.headers.get('sec-websocket-protocol') || '';

  pipeVLESS(server, earlyDataHeader, config).catch(() => {
    safeClose(server);
  });

  return new Response(null, { status: 101, webSocket: client });
}

/**
 * 读取首包、解析 VLESS 头、建立出站并双向转发。
 * @param {WebSocket} ws 服务端侧 WebSocket
 * @param {string} earlyDataHeader 0-RTT 数据（base64url）
 * @param {object} config 运行期配置
 * @returns {Promise<void>} 处理完成的 Promise
 */
async function pipeVLESS(ws, earlyDataHeader, config) {
  let remoteSocket = null;
  let headerParsed = false;
  let udpStreamWrite = null;

  const readable = makeReadableWebSocketStream(ws, earlyDataHeader);

  await readable.pipeTo(
    new WritableStream({
      async write(chunk) {
        // UDP（目前仅放行 DNS:53）走独立写入器。
        if (udpStreamWrite) {
          return udpStreamWrite(chunk);
        }
        // 已建立 TCP 出站：直接透传后续数据。
        if (remoteSocket) {
          const writer = remoteSocket.writable.getWriter();
          await writer.write(chunk);
          writer.releaseLock();
          return;
        }
        if (headerParsed) return;

        const header = parseVLESSHeader(chunk, config.uuids);
        if (header.error) {
          throw new Error(header.message);
        }
        headerParsed = true;

        // VLESS 响应头：版本 + 0（无附加信息）。
        const responseHeader = new Uint8Array([header.version, 0]);
        const payload = chunk.slice(header.rawDataIndex);

        if (header.isUDP) {
          // 仅支持 DNS 查询（端口 53），其余 UDP 丢弃。
          if (header.port !== 53) {
            throw new Error('UDP 仅支持 DNS(53)');
          }
          udpStreamWrite = await setupDNSOverHTTPS(ws, responseHeader, config);
          return udpStreamWrite(payload);
        }

        remoteSocket = await establishOutbound(header, payload, config);
        pumpRemoteToWS(remoteSocket, ws, responseHeader, header, config);
      },
      close() {},
      abort() {},
    }),
  );
}

/**
 * 建立到目标主机的出站 TCP，带 ProxyIP / SOCKS5 兜底重试。
 * @param {object} header 解析后的 VLESS 头
 * @param {Uint8Array} firstPayload 首个数据分片
 * @param {object} config 运行期配置
 * @returns {Promise<import('cloudflare:sockets').Socket>} 已连接的 socket
 */
async function establishOutbound(header, firstPayload, config) {
  const { address, port } = header;

  /** 尝试一种连接方式并写入首包。 */
  const tryConnect = async (socket) => {
    const writer = socket.writable.getWriter();
    await writer.write(firstPayload);
    writer.releaseLock();
    return socket;
  };

  // 1) 纯 SOCKS5 模式：全部走 SOCKS5。
  if (config.socks5Only && config.socks5) {
    return tryConnect(await connectViaSocks5(config.socks5, address, port));
  }

  // 2) 直连。
  try {
    const socket = connect({ hostname: address, port });
    await socket.opened;
    return await tryConnect(socket);
  } catch {
    // 直连失败（常见于目标本身托管在 Cloudflare）→ 走 ProxyIP 或 SOCKS5。
  }

  // 3) ProxyIP 兜底。
  for (const proxy of config.proxyIPs) {
    try {
      const [phost, pport] = splitHostPort(proxy, port);
      const socket = connect({ hostname: phost, port: pport });
      await socket.opened;
      return await tryConnect(socket);
    } catch {
      /* 尝试下一个 ProxyIP */
    }
  }

  // 4) SOCKS5 兜底。
  if (config.socks5) {
    return tryConnect(await connectViaSocks5(config.socks5, address, port));
  }

  throw new Error(`无法连接到 ${address}:${port}`);
}

/**
 * 把出站 socket 的下行数据回传给 WebSocket，首帧前置 VLESS 响应头。
 * @param {import('cloudflare:sockets').Socket} socket 出站 socket
 * @param {WebSocket} ws 客户端 WebSocket
 * @param {Uint8Array} responseHeader VLESS 响应头
 */
function pumpRemoteToWS(socket, ws, responseHeader, header, config) {
  let headerSent = false;
  socket.readable
    .pipeTo(
      new WritableStream({
        write(chunk) {
          if (ws.readyState !== 1) return;
          if (!headerSent) {
            const merged = new Uint8Array(responseHeader.byteLength + chunk.byteLength);
            merged.set(responseHeader, 0);
            merged.set(new Uint8Array(chunk), responseHeader.byteLength);
            ws.send(merged);
            headerSent = true;
          } else {
            ws.send(chunk);
          }
        },
        close() {
          safeClose(ws);
        },
        abort() {
          safeClose(ws);
        },
      }),
    )
    .catch(() => safeClose(ws));
}

/**
 * 解析 VLESS 请求头。
 * 结构：版本(1) + UUID(16) + 附加信息长度(1) + 附加信息(N) + 指令(1) +
 *       端口(2) + 地址类型(1) + 地址(变长) + 数据。
 * @param {ArrayBuffer} buffer 首包
 * @param {string[]} uuids 允许的 UUID 列表
 * @returns {object} 解析结果或错误
 */
function parseVLESSHeader(buffer, uuids) {
  if (buffer.byteLength < 24) {
    return { error: true, message: 'VLESS 头长度不足' };
  }
  const bytes = new Uint8Array(buffer);
  const version = bytes[0];

  const uuid = stringifyUUID(bytes.subarray(1, 17));
  if (!uuids.includes(uuid)) {
    return { error: true, message: 'UUID 未授权' };
  }

  const optLength = bytes[17];
  const command = bytes[18 + optLength];
  // 0x01=TCP, 0x02=UDP, 0x03=MUX（不支持）。
  const isUDP = command === 0x02;
  if (command !== 0x01 && command !== 0x02) {
    return { error: true, message: `不支持的指令 ${command}` };
  }

  let offset = 19 + optLength;
  const port = (bytes[offset] << 8) | bytes[offset + 1];
  offset += 2;

  const addressType = bytes[offset++];
  let address = '';
  switch (addressType) {
    case 0x01: // IPv4
      address = bytes.subarray(offset, offset + 4).join('.');
      offset += 4;
      break;
    case 0x02: { // 域名
      const len = bytes[offset++];
      address = new TextDecoder().decode(bytes.subarray(offset, offset + len));
      offset += len;
      break;
    }
    case 0x03: { // IPv6
      const parts = [];
      for (let i = 0; i < 8; i++) {
        parts.push(((bytes[offset] << 8) | bytes[offset + 1]).toString(16));
        offset += 2;
      }
      address = parts.join(':');
      break;
    }
    default:
      return { error: true, message: `未知地址类型 ${addressType}` };
  }

  return { error: false, version, isUDP, port, address, rawDataIndex: offset };
}

/**
 * 建立 DNS over HTTPS 转发（处理 VLESS UDP:53）。
 * UDP DNS 报文前缀 2 字节长度，逐条转发到 DoH。
 * @param {WebSocket} ws 客户端 WebSocket
 * @param {Uint8Array} responseHeader VLESS 响应头
 * @param {object} config 运行期配置
 * @returns {Promise<(chunk: ArrayBuffer) => void>} 写入函数
 */
async function setupDNSOverHTTPS(ws, responseHeader, config) {
  let headerSent = false;
  return async (chunk) => {
    const data = new Uint8Array(chunk);
    let index = 0;
    while (index < data.byteLength) {
      const length = (data[index] << 8) | data[index + 1];
      const query = data.subarray(index + 2, index + 2 + length);
      index += 2 + length;

      const resp = await fetch(config.dohURL, {
        method: 'POST',
        headers: { 'content-type': 'application/dns-message' },
        body: query,
      });
      const answer = new Uint8Array(await resp.arrayBuffer());
      const sizeHeader = new Uint8Array([(answer.byteLength >> 8) & 0xff, answer.byteLength & 0xff]);

      if (ws.readyState !== 1) return;
      const head = headerSent ? new Uint8Array(0) : responseHeader;
      headerSent = true;
      const merged = new Uint8Array(head.byteLength + sizeHeader.byteLength + answer.byteLength);
      merged.set(head, 0);
      merged.set(sizeHeader, head.byteLength);
      merged.set(answer, head.byteLength + sizeHeader.byteLength);
      ws.send(merged);
    }
  };
}

/**
 * 把 WebSocket 入站消息包装成 ReadableStream，并注入 0-RTT 首包。
 * @param {WebSocket} ws 服务端 WebSocket
 * @param {string} earlyDataHeader base64url 编码的首包
 * @returns {ReadableStream} 可读流
 */
function makeReadableWebSocketStream(ws, earlyDataHeader) {
  let cancelled = false;
  return new ReadableStream({
    start(controller) {
      ws.addEventListener('message', (event) => {
        if (cancelled) return;
        controller.enqueue(event.data);
      });
      ws.addEventListener('close', () => {
        safeClose(ws);
        if (!cancelled) controller.close();
      });
      ws.addEventListener('error', (err) => controller.error(err));

      const { data, error } = base64ToArrayBuffer(earlyDataHeader);
      if (error) {
        controller.error(error);
      } else if (data) {
        controller.enqueue(data);
      }
    },
    cancel() {
      cancelled = true;
      safeClose(ws);
    },
  });
}

/**
 * 解析 base64url 的 0-RTT 首包。
 * @param {string} value base64url 字符串
 * @returns {{data: ArrayBuffer | null, error: Error | null}} 解析结果
 */
function base64ToArrayBuffer(value) {
  if (!value) return { data: null, error: null };
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return { data: bytes.buffer, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

/**
 * 把 16 字节还原为带连字符的 UUID 字符串。
 * @param {Uint8Array} bytes 16 字节
 * @returns {string} UUID
 */
function stringifyUUID(bytes) {
  const hex = [];
  for (let i = 0; i < 256; i++) hex.push((i + 0x100).toString(16).slice(1));
  const h = (i) => hex[bytes[i]];
  return (
    `${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-` +
    `${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}`
  ).toLowerCase();
}

/**
 * 拆分 host:port，缺省端口时回退到 fallback。
 * @param {string} value host 或 host:port
 * @param {number} fallbackPort 回退端口
 * @returns {[string, number]} [host, port]
 */
function splitHostPort(value, fallbackPort) {
  const idx = value.lastIndexOf(':');
  if (idx !== -1 && /^\d+$/.test(value.slice(idx + 1))) {
    return [value.slice(0, idx), Number(value.slice(idx + 1))];
  }
  return [value, fallbackPort];
}

/** 安全关闭 WebSocket，忽略已关闭时的异常。 */
function safeClose(ws) {
  try {
    if (ws.readyState === 1 || ws.readyState === 2) ws.close();
  } catch {
    /* 忽略 */
  }
}
