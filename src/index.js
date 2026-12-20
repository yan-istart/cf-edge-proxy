// Worker 入口：路由分发。
//   - WebSocket 升级请求  → VLESS over WS 处理
//   - GET /<SUB_TOKEN>    → 订阅（?format=base64|clash|singbox）
//   - 其它                → 伪装页（返回一个无害的 200），降低被探测的风险

import { buildConfig, isValidUUID } from './config.js';
import { handleVLESSOverWS } from './vless.js';
import { buildSubscriptionResponse } from './subscription.js';

export default {
  /**
   * Worker fetch 处理函数。
   * @param {Request} request 入站请求
   * @param {Record<string, string>} env 环境变量
   * @returns {Promise<Response>} 响应
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const config = buildConfig(env, url);

    // 未配置 UUID：给出明确的部署提示，而不是静默失败。
    if (!config.uuids.length || !config.uuids.every(isValidUUID)) {
      return new Response(
        '未配置合法 UUID。请在 Worker 环境变量 UUID 中填入一个或多个 UUID（逗号分隔）。',
        { status: 500 },
      );
    }

    // WebSocket 升级 → VLESS。
    if (request.headers.get('Upgrade') === 'websocket') {
      return handleVLESSOverWS(request, config);
    }

    // 订阅：路径等于令牌时下发。
    if (config.subToken && url.pathname === `/${config.subToken}`) {
      const format = url.searchParams.get('format') || 'base64';
      return buildSubscriptionResponse(format, config);
    }

    // 伪装页：对外看起来就是一个普通站点。
    return new Response(camouflagePage(), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  },
};

/**
 * 伪装首页，避免直接暴露代理特征。
 * @returns {string} HTML
 */
function camouflagePage() {
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>It works!</title></head>',
    '<body style="font-family:system-ui;margin:3rem auto;max-width:40rem;padding:0 1rem">',
    '<h1>It works!</h1>',
    '<p>This is the default landing page. The service is running normally.</p>',
    '</body></html>',
  ].join('');
}
