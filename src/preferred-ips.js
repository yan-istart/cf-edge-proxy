// 内置的「优选 IP / 优选域名」默认列表，作为开箱即用的兜底。
//
// 这些是社区长期公开维护的 Cloudflare 优选域名（反代/优选解析），
// 并不绑定到任何机场，解析结果会随时间变化。真正好用的线路请用
// scripts/speedtest.sh 在你本地网络环境里实测后，通过 PREFERRED_IPS
// 环境变量覆盖本列表。
//
// 条目格式与 PREFERRED_IPS 相同：host 或 host:port 或 host:port#备注。

export const DEFAULT_PREFERRED_IPS = [
  'cf.090227.xyz#优选域名A',
  'cfip.cfcdn.vip#优选域名B',
  'cdn.2020111.xyz#优选域名C',
  'cf.zhetengsha.eu.org#优选域名D',
  'visa.cn#优选官方A',
  'time.is#优选官方B',
  'icook.hk#优选官方C',
  'www.visa.com.hk#优选官方D',
];
