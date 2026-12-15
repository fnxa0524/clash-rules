/*
 * Clash Mi / Mihomo｜节点 DNS 兼容与 DoH 修订版
 * 版本：2026.12.15-clash-client-v3.10（原 2026.11.05-node-dns-doh-x-v1，2026-12-11 适配 Clash-Client）
 *
 * 设计原则：
 * - 机场提供节点及其必需的节点 DNS；普通网站策略由脚本接管；
 * - 本脚本接管策略组、DNS、rule-providers、rules；
 * - TUN 由各端本地设置管理，本脚本不写 tun；
 * - 2026-12-11 适配：规则集改 raw 直链（不用 CDN 缓存链接）；补红果剧集组（与小火箭 V4.7 一致，默认走代理）。
 * - 2026-12-11 v2：分组对齐小火箭（统一出口总控、业务组默认跟统一出口）；地区/运营商按节点名+服务器地址匹配。
 * - 未经实机验收，不得作为生产配置。
 */

var TEMPLATE_VERSION = "2026.12.15-clash-client-v3.10";

// =========================
// 可调参数
// =========================
var SETTINGS = {
  ipv6: false,
  blockAds: false,
  healthUrl: "https://www.gstatic.com/generate_204",
  healthInterval: 1800,
  healthTimeout: 5000,
  autoTolerance: 200,
  ruleInterval: 86400,
  providerInterval: 3600,
  providerPrefix: true,
  forceProviderDownloadDirect: true
};

// 仅使用 JS 与 Mihomo 策略组均可识别的边界写法；短代码支持 HK01 / JP01 等机场命名。
var REGION_RE = {
  HK: "(🇭🇰|香港|Hong\\s*Kong|\\b(HK|HKG)([0-9]+)?\\b)",
  JP: "(🇯🇵|日本|东京|東京|大阪|Japan|Tokyo|Osaka|\\b(JP|JPN|NRT|HND|KIX|CTS|FUK)([0-9]+)?\\b)",
  KR: "(🇰🇷|韩国|韓國|首尔|首爾|South\\s*Korea|Korea|Seoul|\\b(KR|KOR|ICN)([0-9]+)?\\b)",
  US: "(🇺🇸|美国|美國|美西|美东|美東|洛杉矶|洛杉磯|圣何塞|聖何塞|硅谷|矽谷|西雅图|西雅圖|达拉斯|達拉斯|纽约|紐約|芝加哥|Chicago|Los\\s*Angeles|San\\s*Jose|Seattle|Dallas|New\\s*York|United\\s*States|\\b(US|USA|LAX|SJC|SFO|SEA|JFK|ORD|DFW|IAD|ATL|MIA)([0-9]+)?\\b)",
  SG: "(🇸🇬|新加坡|狮城|獅城|Singapore|\\b(SG|SGP|SIN|XSP)([0-9]+)?\\b)",
  TW: "(🇹🇼|台湾|臺灣|台北|臺北|新北|高雄|Taiwan|Taipei|\\b(TW|TWN|TPE|TSA|KHH)([0-9]+)?\\b)",
  DE: "(🇩🇪|德国|德國|法兰克福|法蘭克福|Germany|Frankfurt|Berlin|\\b(DE|GER|FRA)([0-9]+)?\\b)",
  MY: "(🇲🇾|马来西亚|馬來西亞|吉隆坡|Malaysia|Kuala\\s*Lumpur|\\b(MY|MYS|KUL)([0-9]+)?\\b)",
  AU: "(🇦🇺|澳大利亚|澳大利亞|澳洲|悉尼|墨尔本|墨爾本|Australia|Sydney|Melbourne|\\b(AU|AUS|SYD|MEL)([0-9]+)?\\b)",
  GB: "(🇬🇧|英国|英國|伦敦|倫敦|United\\s*Kingdom|London|\\b(GB|GBR|LHR)([0-9]+)?\\b)",
  NL: "(🇳🇱|荷兰|荷蘭|阿姆斯特丹|Netherlands|Amsterdam|\\b(NL|NLD|AMS)([0-9]+)?\\b)",
  CA: "(🇨🇦|加拿大|多伦多|多倫多|温哥华|溫哥華|Canada|Toronto|Vancouver|\\b(CA|CAN|YYZ|YVR)([0-9]+)?\\b)"
};

var INFO_RE = "(剩余|剩餘|流量|到期|官网|官網|套餐|重置|公告|客服|订阅|訂閱|机场|機場|工单|工單|邀请|邀請|返利|通知|频道|頻道|Traffic|Expire|Remaining|Reset|Subscribe|Subscription|Official|Website|Channel|Author|Email)";
var MRS_BASE = "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/";
var FAKEIP_FILTER_URL = "https://raw.githubusercontent.com/wwqgtxx/clash-rules/release/fakeip-filter.mrs";

function uniq(arr) {
  var out = [];
  var seen = {};
  for (var i = 0; i < arr.length; i++) {
    var v = arr[i];
    if (!v || seen[v]) continue;
    seen[v] = true;
    out.push(v);
  }
  return out;
}

function addIf(arr, value) {
  if (value && arr.indexOf(value) < 0) arr.push(value);
}

function regexMatch(text, pattern) {
  try {
    return new RegExp(pattern, "i").test(text || "");
  } catch (e) {
    return false;
  }
}

function safeNodeNames(config) {
  var proxies = Array.isArray(config.proxies) ? config.proxies : [];
  var names = [];
  for (var i = 0; i < proxies.length; i++) {
    var p = proxies[i] || {};
    var name = p.name;
    if (!name || typeof name !== "string") continue;
    if (regexMatch(name, INFO_RE)) continue;
    names.push(name);
  }
  return uniq(names);
}

function filterNodes(names, pattern) {
  var out = [];
  for (var i = 0; i < names.length; i++) {
    if (regexMatch(names[i], pattern)) out.push(names[i]);
  }
  return out;
}

function hasProviders(config) {
  var providers = config["proxy-providers"];
  return !!(providers && typeof providers === "object" && Object.keys(providers).length > 0);
}

function hasAnyRegion(name) {
  return regexMatch(name, REGION_RE.HK) || regexMatch(name, REGION_RE.JP) ||
    regexMatch(name, REGION_RE.KR) || regexMatch(name, REGION_RE.US) ||
    regexMatch(name, REGION_RE.SG) || regexMatch(name, REGION_RE.TW) ||
    regexMatch(name, REGION_RE.DE) || regexMatch(name, REGION_RE.MY) ||
    regexMatch(name, REGION_RE.AU) || regexMatch(name, REGION_RE.GB) ||
    regexMatch(name, REGION_RE.NL) || regexMatch(name, REGION_RE.CA);
}

// 运营商与地区代码：节点名没字样时，用服务器地址/SNI 里的代码段匹配（如 hk01、jp-tokyo、ct 段）。
var ISP_RE = {
  CT: "(电信|電信)",
  CM: "(移动|移動)",
  CU: "(联通|聯通)"
};
var REGION_CODES = {
  HK: ["hk", "hkg"],
  JP: ["jp", "jpn", "nrt", "hnd", "kix", "cts", "fuk", "tokyo", "osaka", "japan"],
  KR: ["kr", "kor", "icn", "seoul", "korea"],
  US: ["us", "usa", "lax", "sjc", "sfo", "sea", "jfk", "ord", "dfw", "iad", "atl", "mia", "chicago", "seattle", "dallas"],
  SG: ["sg", "sgp", "sin", "xsp", "singapore"],
  TW: ["tw", "twn", "tpe", "tsa", "khh", "taipei", "taiwan"],
  DE: ["de", "ger", "fra", "frankfurt", "berlin", "germany"],
  MY: ["my", "mys", "kul", "malaysia"],
  AU: ["au", "aus", "syd", "mel", "sydney", "melbourne", "australia"],
  GB: ["gb", "gbr", "lhr", "london"],
  NL: ["nl", "nld", "ams", "amsterdam", "netherlands"],
  CA: ["ca", "can", "yyz", "yvr", "toronto", "vancouver", "canada"]
};
var ISP_CODES = {
  CT: ["ct", "telecom"],
  CM: ["cm", "cmcc", "mobile"],
  CU: ["cu", "cucc", "unicom"]
};

function nodeInfos(config) {
  var proxies = Array.isArray(config.proxies) ? config.proxies : [];
  var out = [];
  var seen = {};
  for (var i = 0; i < proxies.length; i++) {
    var p = proxies[i] || {};
    var name = p.name;
    if (!name || typeof name !== "string" || seen[name]) continue;
    if (regexMatch(name, INFO_RE)) continue;
    seen[name] = true;
    var text = [name, p.server || "", p.sni || "", p.servername || ""].join(" ");
    out.push({ name: name, text: text });
  }
  return out;
}

function tokenSet(text) {
  var parts = String(text || "").toLowerCase().split(/[^a-z]+/);
  var out = {};
  for (var i = 0; i < parts.length; i++) if (parts[i]) out[parts[i]] = true;
  return out;
}

function matchKey(info, codes, re) {
  if (re && regexMatch(info.name, re)) return true;
  var tokens = tokenSet(info.text);
  for (var i = 0; i < codes.length; i++) if (tokens[codes[i]]) return true;
  return false;
}

function mergeExcludeFilter(oldValue, appendValue) {
  if (!oldValue) return "(?i)" + appendValue;
  return "(?i)(" + String(oldValue) + "|" + appendValue + ")";
}

// REALITY 节点兼容：Clash Mi 的 JS 覆写会把完整订阅经 YAML→JSON→YAML 重写。
// 例如合法字符串 short-id "473277e2" 若写成无引号 YAML，会被 Mihomo 视为科学计数法而报错。
// 因此保留节点并强制有效 short-id 作为 YAML 字符串写回；无法安全还原的非法值仅删除该字段。
function sanitizeRealityNodes(config) {
  if (!Array.isArray(config.proxies)) return;
  for (var i = 0; i < config.proxies.length; i++) {
    var proxy = config.proxies[i];
    if (!proxy || String(proxy.type || '').toLowerCase() !== 'vless') continue;
    var opts = proxy['reality-opts'];
    if (!opts || typeof opts !== 'object' || Array.isArray(opts) || !opts['public-key']) continue;
    if (!Object.prototype.hasOwnProperty.call(opts, 'short-id')) continue;

    var raw = opts['short-id'];
    var shortId = null;
    if (typeof raw === 'string') shortId = raw.trim();
    // 已被客户端 YAML 解析为数值时无法恢复原始前导零；仅保留安全整数。
    else if (typeof raw === 'number' && isFinite(raw) && Math.floor(raw) === raw && Math.abs(raw) <= 9007199254740991) shortId = String(raw);

    if (shortId === null || !/^(?:[0-9a-fA-F]{2}){0,8}$/.test(shortId)) {
      delete opts['short-id'];
      continue;
    }
    // Clash-Client 直接把配置对象交给 Mihomo 解析，short-id 保持纯字符串；
    // 原 Clash Mi 版用 JSON.stringify 包引号的写法在这里会让值带上引号字符而非法。
    opts['short-id'] = shortId;
  }
}

// 保留订阅 URL/header 等字段，仅统一不依赖机场策略组的下载路径、刷新、健康检查、信息节点排除及来源前缀。
function normalizeProxyProviders(config) {
  var providers = config["proxy-providers"];
  if (!providers || typeof providers !== "object") return;

  var keys = Object.keys(providers);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var p = providers[key];
    if (!p || typeof p !== "object") continue;

    p.interval = SETTINGS.providerInterval;
    if (SETTINGS.forceProviderDownloadDirect) p.proxy = "DIRECT";

    p["health-check"] = p["health-check"] || {};
    p["health-check"].enable = true;
    p["health-check"].url = SETTINGS.healthUrl;
    p["health-check"].interval = SETTINGS.healthInterval;
    p["health-check"].timeout = SETTINGS.healthTimeout;
    p["health-check"].lazy = true;
    p["health-check"]["expected-status"] = 204;

    p["exclude-filter"] = mergeExcludeFilter(p["exclude-filter"], INFO_RE);

    if (SETTINGS.providerPrefix) {
      p.override = p.override || {};
      var prefix = "[" + key + "] ";
      var oldPrefix = typeof p.override["additional-prefix"] === "string" ? p.override["additional-prefix"] : "";
      if (oldPrefix.indexOf(prefix) < 0) p.override["additional-prefix"] = prefix + oldPrefix;
    }
  }
}

function mrsDomain(name, file) {
  return {
    type: "http",
    behavior: "domain",
    format: "mrs",
    url: MRS_BASE + "geo/geosite/" + file + ".mrs",
    path: "./ruleset/v2-" + name + ".mrs",
    interval: SETTINGS.ruleInterval,
    proxy: "DIRECT"
  };
}

function mrsIp(name, file) {
  return {
    type: "http",
    behavior: "ipcidr",
    format: "mrs",
    url: MRS_BASE + "geo/geoip/" + file + ".mrs",
    path: "./ruleset/v2-" + name + ".mrs",
    interval: SETTINGS.ruleInterval,
    proxy: "DIRECT"
  };
}

function buildRuleProviders() {
  var providers = {
    "private-domain": mrsDomain("private-domain", "private"),
    "private-ip": mrsIp("private-ip", "private"),
    "geolocation-cn": mrsDomain("geolocation-cn", "geolocation-cn"),
    "cn-ip": mrsIp("cn-ip", "cn"),

    "fakeip-filter": {
      type: "http",
      behavior: "domain",
      format: "mrs",
      url: FAKEIP_FILTER_URL,
      path: "./ruleset/v2-fakeip-filter.mrs",
      interval: SETTINGS.ruleInterval,
      proxy: "DIRECT"
    },

    "cloudflare": mrsDomain("cloudflare", "cloudflare"),
    "ai-domain": mrsDomain("ai-domain", "category-ai-!cn"),
    "ai-cn-domain": mrsDomain("ai-cn-domain", "category-ai-cn"),
    "openai-domain": mrsDomain("openai-domain", "openai"),
    "anthropic-domain": mrsDomain("anthropic-domain", "anthropic"),
    "gemini-domain": mrsDomain("gemini-domain", "google-gemini"),
    "xai-domain": mrsDomain("xai-domain", "xai"),
    "copilot-domain": mrsDomain("copilot-domain", "github-copilot"),
    "cursor-domain": mrsDomain("cursor-domain", "cursor"),
    "perplexity-domain": mrsDomain("perplexity-domain", "perplexity"),
    "huggingface-domain": mrsDomain("huggingface-domain", "huggingface"),
    "elevenlabs-domain": mrsDomain("elevenlabs-domain", "elevenlabs"),
    "manus-domain": mrsDomain("manus-domain", "manus"),
    "windsurf-domain": mrsDomain("windsurf-domain", "windsurf"),
    "groq-domain": mrsDomain("groq-domain", "groq"),
    "poe-domain": mrsDomain("poe-domain", "poe"),
    "meta-ai-domain": mrsDomain("meta-ai-domain", "meta-ai"),
    "tiktok-domain": mrsDomain("tiktok-domain", "tiktok"),
    "douyin-domain": mrsDomain("douyin-domain", "douyin"),
    "feishu-domain": mrsDomain("feishu-domain", "feishu"),

    "apple-domain": mrsDomain("apple-domain", "apple"),
    "apple-cn-domain": mrsDomain("apple-cn-domain", "apple@cn"),
    "microsoft-domain": mrsDomain("microsoft-domain", "microsoft"),
    "microsoft-cn-domain": mrsDomain("microsoft-cn-domain", "microsoft@cn"),
    "onedrive-domain": mrsDomain("onedrive-domain", "onedrive"),

    "youtube-domain": mrsDomain("youtube-domain", "youtube"),
    "netflix-domain": mrsDomain("netflix-domain", "netflix"),
    "disney-domain": mrsDomain("disney-domain", "disney"),
    "primevideo-domain": mrsDomain("primevideo-domain", "primevideo"),
    "hbo-domain": mrsDomain("hbo-domain", "hbo"),

    "telegram-domain": mrsDomain("telegram-domain", "telegram"),
    "telegram-ip": mrsIp("telegram-ip", "telegram"),
    "google-domain": mrsDomain("google-domain", "google"),
    "google-ip": mrsIp("google-ip", "google"),
    "googlefcm-domain": mrsDomain("googlefcm-domain", "googlefcm"),
    "github-domain": mrsDomain("github-domain", "github"),
    "docker-domain": mrsDomain("docker-domain", "docker"),
    "gfw-domain": mrsDomain("gfw-domain", "gfw"),
    "twitter-domain": mrsDomain("twitter-domain", "twitter"),
    "twitter-ip": mrsIp("twitter-ip", "twitter"),
    "steam-domain": mrsDomain("steam-domain", "steam")
  };

  if (SETTINGS.blockAds) providers["ads-domain"] = mrsDomain("ads-domain", "category-ads-all");
  return providers;
}

// 只继承节点解析必需项；不合并机场的整套网站 DNS / rule-set 策略。
// 私有端点只在客户端运行时从订阅读取，不硬编码到公开脚本。
function nodeDnsList(value) {
  var list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (typeof list[i] !== "string" || !list[i].trim()) continue;
    var endpoint = list[i].trim();
    var fragment = endpoint.indexOf("#");
    if (fragment >= 0) {
      var options = endpoint.slice(fragment + 1).split("&");
      for (var j = 0; j < options.length; j++) {
        // 原机场策略组将被替换；节点 DNS 不能依赖尚未启动的代理。
        if (options[j] && options[j] !== "DIRECT" && options[j].indexOf("=") < 0) {
          throw new Error("节点 DNS 引用了代理组或接口；请先改为可独立直连的节点解析服务。");
        }
      }
    }
    out.push(endpoint);
  }
  return uniq(out);
}

function nodeDnsDomain(value) {
  if (typeof value !== "string") return "";
  var s = value.toLowerCase().replace(/\.$/, "");
  if (!s || s.indexOf(":") >= 0 || /^\d+(\.\d+){3}$/.test(s)) return "";
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(s) ? s : "";
}

function nodeDnsPattern(pattern, domain) {
  var key = pattern.toLowerCase().replace(/\.$/, "");
  if (key === domain) return domain.length + 10000;
  var suffix = key.indexOf("+.") === 0 ? key.slice(2) : key.indexOf("*.") === 0 ? key.slice(2) : "";
  if (!nodeDnsDomain(suffix)) return -1;
  if ((key.indexOf("+.") === 0 && domain === suffix) || domain.slice(-(suffix.length + 1)) === "." + suffix) return suffix.length;
  return -1;
}

function pickNodeDns(policy, domain) {
  var best = -1, selected = null;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return null;
  var keys = Object.keys(policy);
  for (var i = 0; i < keys.length; i++) {
    var parts = keys[i].split(",");
    for (var j = 0; j < parts.length; j++) {
      var score = nodeDnsPattern(parts[j].trim(), domain);
      if (score > best) { best = score; selected = policy[keys[i]]; }
    }
  }
  return selected;
}

function inheritNodeDns(config, dns) {
  var original = config.dns;
  if (!original || typeof original !== "object") return dns;
  var domains = [], proxies = Array.isArray(config.proxies) ? config.proxies : [];
  for (var i = 0; i < proxies.length; i++) {
    var domain = nodeDnsDomain((proxies[i] || {}).server);
    if (domain) addIf(domains, domain);
  }
  var originalDefault = nodeDnsList(original["proxy-server-nameserver"]);
  var policy = {};
  for (var di = 0; di < domains.length; di++) {
    var host = domains[di];
    var dedicated = pickNodeDns(original["proxy-server-nameserver-policy"], host);
    // Mihomo 的专用节点 DNS 优先于普通 nameserver-policy。
    var values = dedicated !== null ? nodeDnsList(dedicated) : originalDefault.slice();
    if (!values.length) values = nodeDnsList(pickNodeDns(original["nameserver-policy"], host));
    if (values.length) {
      policy[host] = values;
      dns["fake-ip-filter"].push(host);
    }
  }
  if (hasProviders(config)) {
    // 远程 Provider 的节点域名在此时不可见，不能把私有默认 DNS 套给全部来源。
    // 允许订阅显式声明专用、精确节点域名策略；不继承其外部规则集引用。
    var explicit = original["proxy-server-nameserver-policy"] || {};
    var keys = Object.keys(explicit);
    var explicitCount = 0;
    for (var pi = 0; pi < keys.length; pi++) {
      var exactHost = nodeDnsDomain(keys[pi]);
      if (!exactHost) continue;
      var endpoints = nodeDnsList(explicit[keys[pi]]);
      if (!endpoints.length) continue;
      policy[exactHost] = endpoints;
      dns["fake-ip-filter"].push(exactHost);
      explicitCount++;
    }
    if (originalDefault.length && !explicitCount) {
      throw new Error("远程 Provider 含未限定域名的节点 DNS：请将订阅展开为内联节点，或提供精确 proxy-server-nameserver-policy 后再使用此覆写。");
    }
  }
  if (Object.keys(policy).length) dns["proxy-server-nameserver-policy"] = policy;
  // 仅保留与实际节点关联的域名型 Fake-IP 过滤，不引入机场外部 rule-set 依赖。
  if (original["fake-ip-filter-mode"] !== "whitelist" && Array.isArray(original["fake-ip-filter"])) {
    for (var fi = 0; fi < original["fake-ip-filter"].length; fi++) {
      var pattern = original["fake-ip-filter"][fi];
      if (typeof pattern !== "string") continue;
      for (var ni = 0; ni < domains.length; ni++) {
        if (nodeDnsPattern(pattern, domains[ni]) >= 0) { dns["fake-ip-filter"].push(pattern); break; }
      }
    }
  }
  dns["fake-ip-filter"] = uniq(dns["fake-ip-filter"]);
  return dns;
}

function buildDns() {
  var directDns = [
    "https://dns.alidns.com/dns-query#DIRECT",
    "https://doh.pub/dns-query#DIRECT"
  ];
  var remoteDns = [
    "https://dns.google/dns-query#🛡️ DNS防泄露",
    "https://doh.opendns.com/dns-query#🛡️ DNS防泄露"
  ];

  return {
    enable: true,
    ipv6: SETTINGS.ipv6,
    listen: "0.0.0.0:1053",
    "cache-algorithm": "arc",
    "use-hosts": true,
    "respect-rules": false,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "fake-ip-filter-mode": "blacklist",
    "fake-ip-filter": [
      "rule-set:private-domain",
      "rule-set:fakeip-filter",
      "rule-set:geolocation-cn",
      "+.mygcdn.mobaiemby.site",
      "+.mygcns.mobaiemby.site",
      "*.lan",
      "*.local",
      "+.local",
      "+.localhost",
      "+.msftconnecttest.com",
      "+.msftncsi.com",
      "+.market.xiaomi.com",
      "time.*.com",
      "time.*.gov",
      "time.*.edu.cn",
      "time.*.apple.com",
      "time1.*.com",
      "time2.*.com",
      "time3.*.com",
      "time4.*.com",
      "time5.*.com",
      "time6.*.com",
      "time7.*.com",
      "ntp.*.com",
      "stun.*.*",
      "stun.*.*.*"
    ],
    "default-nameserver": ["223.5.5.5#DIRECT", "119.29.29.29#DIRECT"],
    "proxy-server-nameserver": directDns,
    nameserver: remoteDns,
    "direct-nameserver": directDns.slice(),
    "direct-nameserver-follow-policy": false,
    "nameserver-policy": {
      "rule-set:private-domain,geolocation-cn": directDns,
      "mygcdn.mobaiemby.site": directDns,
      "mygcns.mobaiemby.site": directDns,
      "a.mobaiemby.site": remoteDns,
      "m.20269909.xyz": remoteDns,
      "rule-set:ai-domain,openai-domain,anthropic-domain,gemini-domain,xai-domain,copilot-domain,cursor-domain,perplexity-domain,huggingface-domain,elevenlabs-domain,manus-domain,windsurf-domain,groq-domain,poe-domain,meta-ai-domain,tiktok-domain,telegram-domain,google-domain,youtube-domain,netflix-domain,disney-domain,primevideo-domain,hbo-domain": remoteDns,
      "+.muse.ai,+.midjourney.com,+.replicate.com,+.runwayml.com,+.suno.com,+.openrouter.ai": remoteDns
    }
  };
}

function buildSniffer() {
  return {
    enable: true,
    "force-dns-mapping": true,
    "parse-pure-ip": true,
    "override-destination": false,
    sniff: {
      HTTP: { ports: [80, "8080-8880"], "override-destination": true },
      TLS: { ports: [443, 8443] },
      QUIC: { ports: [443, 8443] }
    }
  };
}

function buildRules() {
  var rules = [
    // LAN / 私有地址：强制 DIRECT，不受国内直连策略组手动设置影响。
    "DOMAIN-SUFFIX,local,DIRECT",
    "DOMAIN-SUFFIX,lan,DIRECT",
    "RULE-SET,private-domain,DIRECT",
    "RULE-SET,private-ip,DIRECT,no-resolve",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,169.254.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",

    // 公司直连：飞书 / 微信等聊天软件、公司邮箱，全部锁直连（2026-12-13 用户定）。
    "DOMAIN-SUFFIX,larksuite.com,🏢 公司直连",
    "DOMAIN-SUFFIX,larksuitecdn.com,🏢 公司直连",
    "DOMAIN-SUFFIX,feishu.cn,🏢 公司直连",
    "DOMAIN-SUFFIX,feishucdn.com,🏢 公司直连",
    "DOMAIN-SUFFIX,bdurl.net,🏢 公司直连",
    "DOMAIN-SUFFIX,toutiaocloud.com,🏢 公司直连",
    "RULE-SET,feishu-domain,🏢 公司直连",
    "DOMAIN-SUFFIX,weixin.qq.com,🏢 公司直连",
    "DOMAIN-SUFFIX,wx.qq.com,🏢 公司直连",
    "DOMAIN-SUFFIX,wechat.com,🏢 公司直连",
    "DOMAIN-SUFFIX,servicewechat.com,🏢 公司直连",
    "DOMAIN-SUFFIX,mail.hithium.com,🏢 公司直连",

    // 金融证券 / 银行 / 支付。
    "DOMAIN-SUFFIX,eastmoney.com,💰 金融证券",
    "DOMAIN-SUFFIX,dfcfw.com,💰 金融证券",
    "DOMAIN-SUFFIX,1234567.com.cn,💰 金融证券",
    "DOMAIN-SUFFIX,10jqka.com.cn,💰 金融证券",
    "DOMAIN-SUFFIX,xueqiu.com,💰 金融证券",
    "DOMAIN-SUFFIX,hs.net,💰 金融证券",
    "DOMAIN-SUFFIX,alipay.com,💰 金融证券",
    "DOMAIN-SUFFIX,alipayobjects.com,💰 金融证券",
    "DOMAIN-SUFFIX,antgroup.com,💰 金融证券",
    "DOMAIN-SUFFIX,antfin-inc.com,💰 金融证券",
    "DOMAIN-SUFFIX,cmbchina.com,💰 金融证券",
    "DOMAIN-SUFFIX,icbc.com.cn,💰 金融证券",
    "DOMAIN-SUFFIX,ccb.com,💰 金融证券",
    "DOMAIN-SUFFIX,boc.cn,💰 金融证券",
    "DOMAIN-SUFFIX,abchina.com,💰 金融证券",
    "DOMAIN-SUFFIX,bankcomm.com,💰 金融证券",
    "DOMAIN-SUFFIX,psbc.com,💰 金融证券",
    "DOMAIN-SUFFIX,pingan.com,💰 金融证券",
    "DOMAIN-SUFFIX,unionpay.com,💰 金融证券",
    "DOMAIN-SUFFIX,unionpayintl.com,💰 金融证券",
    "DOMAIN-SUFFIX,95516.com,💰 金融证券",
    "DOMAIN-SUFFIX,tenpay.com,💰 金融证券",

    // UU 远程：走代理会被拦截，强制直连（2026-12-11 实测）。
    "PROCESS-NAME,UURemoteServer,DIRECT",
    "PROCESS-NAME,UURemote,DIRECT",
    "DOMAIN-SUFFIX,nrd.nie.163.com,DIRECT",
    "DOMAIN-SUFFIX,mumu.163.com,DIRECT",
    "DOMAIN-SUFFIX,nie.netease.com,DIRECT",

    // BilldDesk 直播台：国内服务，强制直连（2026-12-11 用户指定）。
    "DOMAIN-SUFFIX,hsslive.cn,DIRECT",

    // Emby：CF 线路与直连 CDN / IP 必须精确隔离；禁止宽泛 mobaiemby.site DIRECT。
    "DOMAIN,a.mobaiemby.site,🎛️ 统一出口",
    "DOMAIN,m.20269909.xyz,🎛️ 统一出口",
    "DOMAIN,mygcdn.mobaiemby.site,DIRECT",
    "DOMAIN,mygcns.mobaiemby.site,DIRECT",
    "IP-CIDR,209.33.172.84/32,DIRECT,no-resolve",
    "IP-CIDR,45.143.131.228/32,DIRECT,no-resolve",
    "IP-CIDR,37.123.192.219/32,DIRECT,no-resolve",
    "IP-CIDR,185.148.13.104/32,DIRECT,no-resolve",
    "IP-CIDR,185.148.13.13/32,DIRECT,no-resolve",
    "IP-CIDR,185.148.13.76/32,DIRECT,no-resolve",
    "IP-CIDR,185.148.13.30/32,DIRECT,no-resolve",


    // AI：显式规则在大规则集前，避免 Google 泛规则抢先命中。
    "DOMAIN-SUFFIX,chatgpt.com,🤖 AI专属",
    "DOMAIN-SUFFIX,openai.com,🤖 AI专属",
    "DOMAIN-SUFFIX,oaistatic.com,🤖 AI专属",
    "DOMAIN-SUFFIX,oaiusercontent.com,🤖 AI专属",
    "DOMAIN-SUFFIX,chatgpt.livekit.cloud,🤖 AI专属",
    "DOMAIN-SUFFIX,claude.ai,🤖 AI专属",
    "DOMAIN-SUFFIX,anthropic.com,🤖 AI专属",
    "DOMAIN,gemini.google.com,🤖 AI专属",
    "DOMAIN,ai.google.dev,🤖 AI专属",
    "DOMAIN-SUFFIX,aistudio.google.com,🤖 AI专属",
    "DOMAIN-SUFFIX,generativelanguage.googleapis.com,🤖 AI专属",
    "DOMAIN-SUFFIX,notebooklm.google.com,🤖 AI专属",
    "DOMAIN-SUFFIX,perplexity.ai,🤖 AI专属",
    "DOMAIN-SUFFIX,perplexity.com,🤖 AI专属",
    "DOMAIN-SUFFIX,grok.com,🤖 AI专属",
    "DOMAIN-SUFFIX,x.ai,🤖 AI专属",
    "DOMAIN-SUFFIX,cursor.com,🤖 AI专属",
    "DOMAIN-SUFFIX,cursor.sh,🤖 AI专属",
    "DOMAIN-SUFFIX,githubcopilot.com,🤖 AI专属",
    "DOMAIN-SUFFIX,kimi.com,🤖 AI专属",
    "DOMAIN-SUFFIX,moonshot.cn,🤖 AI专属",
    "DOMAIN-SUFFIX,midjourney.com,🤖 AI专属",
    "DOMAIN-SUFFIX,replicate.com,🤖 AI专属",
    "DOMAIN-SUFFIX,runwayml.com,🤖 AI专属",
    "DOMAIN-SUFFIX,suno.com,🤖 AI专属",
    "DOMAIN-SUFFIX,openrouter.ai,🤖 AI专属",
    "DOMAIN-SUFFIX,muse.ai,🤖 AI专属",
    "RULE-SET,openai-domain,🤖 AI专属",
    "RULE-SET,anthropic-domain,🤖 AI专属",
    "RULE-SET,gemini-domain,🤖 AI专属",
    "RULE-SET,xai-domain,🤖 AI专属",
    "RULE-SET,copilot-domain,🤖 AI专属",
    "RULE-SET,cursor-domain,🤖 AI专属",
    "RULE-SET,perplexity-domain,🤖 AI专属",
    "RULE-SET,huggingface-domain,🤖 AI专属",
    "RULE-SET,elevenlabs-domain,🤖 AI专属",
    "RULE-SET,manus-domain,🤖 AI专属",
    "RULE-SET,windsurf-domain,🤖 AI专属",
    "RULE-SET,groq-domain,🤖 AI专属",
    "RULE-SET,poe-domain,🤖 AI专属",
    "RULE-SET,meta-ai-domain,🤖 AI专属",
    "RULE-SET,ai-domain,🤖 AI专属",
    "RULE-SET,ai-cn-domain,🎯 国内直连",

    // TikTok：Mihomo 不支持 USER-AGENT；先处理明确海外 TikTok 域名。
    "DOMAIN-SUFFIX,tiktok.com,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokv.com,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokcdn.com,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokcdn-us.com,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokv.us,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokd.net,🌍 TikTok",
    "DOMAIN-SUFFIX,tiktokd.org,🌍 TikTok",
    "DOMAIN-SUFFIX,tik-tokapi.com,🌍 TikTok",
    "DOMAIN-SUFFIX,musical.ly,🌍 TikTok",
    "DOMAIN-SUFFIX,muscdn.com,🌍 TikTok",
    "DOMAIN-SUFFIX,ibyteimg.com,🌍 TikTok",
    "DOMAIN-SUFFIX,ibytedtos.com,🌍 TikTok",
    "DOMAIN-SUFFIX,byteoversea.com,🌍 TikTok",
    "DOMAIN-SUFFIX,byteintlapi.com,🌍 TikTok",
    "DOMAIN-KEYWORD,tiktok,🌍 TikTok",
    "DOMAIN-KEYWORD,byteoversea,🌍 TikTok",
    "RULE-SET,tiktok-domain,🌍 TikTok",


    // 国内 AI / 证书验证：直连。
    "DOMAIN-SUFFIX,deepseek.com,🎯 国内直连",
    "DOMAIN-SUFFIX,doubao.com,🎯 国内直连",
    "DOMAIN-SUFFIX,ocsp.digicert.cn,🎯 国内直连",

    // 公司内容（代理类）：公司网络阻断、需要代理访问的全部放这里（2026-12-13 用户定）。
    // 红果 / 抖音 / 汽水（汽水挂 douyin.com 下，已覆盖）。
    "DOMAIN-SUFFIX,fqnovel.com,💼 公司内容",
    "DOMAIN-SUFFIX,zijieapi.com,💼 公司内容",
    "DOMAIN-SUFFIX,qznovelvod.com,💼 公司内容",
    "DOMAIN-SUFFIX,snssdk.com,💼 公司内容",
    "DOMAIN-SUFFIX,byteimg.com,💼 公司内容",
    "DOMAIN-SUFFIX,bytecdn.cn,💼 公司内容",
    "DOMAIN-SUFFIX,douyin.com,💼 公司内容",
    "DOMAIN-SUFFIX,iesdouyin.com,💼 公司内容",
    "DOMAIN-SUFFIX,douyincdn.com,💼 公司内容",
    "DOMAIN-SUFFIX,douyinpic.com,💼 公司内容",
    "DOMAIN-SUFFIX,douyinstatic.com,💼 公司内容",
    "DOMAIN-SUFFIX,douyinvod.com,💼 公司内容",
    "DOMAIN-SUFFIX,idouyinvod.com,💼 公司内容",
    "DOMAIN-KEYWORD,douyin,💼 公司内容",
    "RULE-SET,douyin-domain,💼 公司内容",

    // 被公司网络拦截的邮箱 / 头条 / 西瓜 / B站 / 酷狗（2026-08-09 实测 + 2026-12-13 补）。
    "DOMAIN-SUFFIX,mail.qq.com,💼 公司内容",
    "DOMAIN-SUFFIX,qqmail.com,💼 公司内容",
    "DOMAIN-SUFFIX,foxmail.com,💼 公司内容",
    "DOMAIN-SUFFIX,exmail.qq.com,💼 公司内容",
    "DOMAIN-SUFFIX,smtp.qq.com,💼 公司内容",
    "DOMAIN-SUFFIX,imap.qq.com,💼 公司内容",
    "DOMAIN-SUFFIX,pop.qq.com,💼 公司内容",
    "DOMAIN-SUFFIX,mail.163.com,💼 公司内容",
    "DOMAIN-SUFFIX,mail.aliyun.com,💼 公司内容",
    "DOMAIN-KEYWORD,qqmail,💼 公司内容",
    "DOMAIN-SUFFIX,pstatp.com,💼 公司内容",
    "DOMAIN-SUFFIX,toutiao.com,💼 公司内容",
    "DOMAIN-SUFFIX,ixigua.com,💼 公司内容",
    "DOMAIN-SUFFIX,ixiguavideo.com,💼 公司内容",
    "DOMAIN-SUFFIX,bilibili.com,💼 公司内容",
    "DOMAIN-SUFFIX,bilivideo.com,💼 公司内容",
    "DOMAIN-SUFFIX,hdslb.com,💼 公司内容",
    "DOMAIN-SUFFIX,kugou.com,💼 公司内容",
    "DOMAIN-SUFFIX,kugou.cn,💼 公司内容",

    // 苹果 / 微软：公司网络阻断，全部进公司内容走代理（2026-12-13 用户定）。
    "RULE-SET,apple-cn-domain,💼 公司内容",
    "RULE-SET,microsoft-cn-domain,💼 公司内容",
    "RULE-SET,apple-domain,💼 公司内容",
    "RULE-SET,microsoft-domain,💼 公司内容",
    "RULE-SET,onedrive-domain,💼 公司内容",

    // 视频 / 流媒体。
    "DOMAIN-SUFFIX,music.youtube.com,📺 视频服务",
    "RULE-SET,youtube-domain,📺 视频服务",
    "RULE-SET,netflix-domain,🎬 流媒体稳定",
    "RULE-SET,disney-domain,🎬 流媒体稳定",
    "RULE-SET,primevideo-domain,🎬 流媒体稳定",
    "RULE-SET,hbo-domain,🎬 流媒体稳定",

    // Telegram。
    "RULE-SET,telegram-domain,📲 电报消息",
    "RULE-SET,telegram-ip,📲 电报消息,no-resolve",

    // Google / GitHub / 其他海外开发和基础服务。
    "RULE-SET,googlefcm-domain,🎛️ 统一出口",
    "RULE-SET,google-domain,🎛️ 统一出口",
    "RULE-SET,google-ip,🎛️ 统一出口,no-resolve",
    "RULE-SET,github-domain,🎛️ 统一出口",
    "RULE-SET,docker-domain,🎛️ 统一出口",
    "RULE-SET,twitter-domain,🎛️ 统一出口",
    "RULE-SET,twitter-ip,🎛️ 统一出口,no-resolve",
    "RULE-SET,steam-domain,🎛️ 统一出口",
    "RULE-SET,gfw-domain,🎛️ 统一出口",

    // 必须排在 Emby 精确规则和上述业务规则之后。
    "RULE-SET,cloudflare,DIRECT"
  ];

  if (SETTINGS.blockAds) rules.push("RULE-SET,ads-domain,🛑 广告拦截");

  rules = rules.concat([
    "RULE-SET,geolocation-cn,🎯 国内直连",
    "RULE-SET,cn-ip,🎯 国内直连,no-resolve",
    "MATCH,🐟 漏网之鱼"
  ]);

  return rules;
}

function addNodeSource(group, directNodes, providerPresent, filter, excludeFilter) {
  group.proxies = directNodes.slice();
  if (providerPresent) group["include-all-providers"] = true;
  if (filter) group.filter = "(?i)" + filter;
  group["exclude-filter"] = "(?i)" + (excludeFilter || INFO_RE);
  return group;
}

function fallbackGroup(name, directNodes, providerPresent, filter, excludeFilter) {
  return addNodeSource({
    name: name,
    type: "fallback",
    url: SETTINGS.healthUrl,
    interval: SETTINGS.healthInterval,
    timeout: SETTINGS.healthTimeout,
    lazy: true,
    "max-failed-times": 3,
    "expected-status": 204
  }, directNodes, providerPresent, filter, excludeFilter);
}

function urlTestGroup(name, directNodes, providerPresent, filter, excludeFilter) {
  return addNodeSource({
    name: name,
    type: "url-test",
    url: SETTINGS.healthUrl,
    interval: SETTINGS.healthInterval,
    tolerance: SETTINGS.autoTolerance,
    timeout: SETTINGS.healthTimeout,
    lazy: true,
    "max-failed-times": 3,
    "expected-status": 204
  }, directNodes, providerPresent, filter, excludeFilter);
}

function loadBalanceGroup(name, directNodes, providerPresent, filter, excludeFilter) {
  return addNodeSource({
    name: name,
    type: "load-balance",
    strategy: "sticky-sessions",
    url: SETTINGS.healthUrl,
    interval: SETTINGS.healthInterval,
    timeout: SETTINGS.healthTimeout,
    lazy: true,
    "max-failed-times": 3,
    "expected-status": 204
  }, directNodes, providerPresent, filter, excludeFilter);
}

function selectNodeGroup(name, choices, directNodes, providerPresent, filter, excludeFilter) {
  var group = { name: name, type: "select", proxies: uniq(choices.concat(directNodes)) };
  if (providerPresent) group["include-all-providers"] = true;
  if (filter) group.filter = "(?i)" + filter;
  group["exclude-filter"] = "(?i)" + (excludeFilter || INFO_RE);
  return group;
}

function main(config) {
  config = config || {};

  sanitizeRealityNodes(config);

  normalizeProxyProviders(config);

  var providerPresent = hasProviders(config);
  var infos = nodeInfos(config);
  var allNodes = [];
  for (var ai = 0; ai < infos.length; ai++) allNodes.push(infos[ai].name);

  var regionDefs = [
    { key: "JP", label: "🇯🇵 日本" },
    { key: "SG", label: "🇸🇬 新加坡" },
    { key: "US", label: "🇺🇸 美国" },
    { key: "HK", label: "🇭🇰 香港" },
    { key: "TW", label: "🇹🇼 台湾" },
    { key: "KR", label: "🇰🇷 韩国" },
    { key: "DE", label: "🇩🇪 德国" },
    { key: "MY", label: "🇲🇾 马来西亚" },
    { key: "AU", label: "🇦🇺 澳大利亚" },
    { key: "GB", label: "🇬🇧 英国" },
    { key: "NL", label: "🇳🇱 荷兰" },
    { key: "CA", label: "🇨🇦 加拿大" }
  ];
  var ispDefs = [
    { key: "CT", label: "📡 电信优先" },
    { key: "CM", label: "📡 移动优先" },
    { key: "CU", label: "📡 联通优先" }
  ];

  function membersOf(codes, re) {
    var out = [];
    for (var i = 0; i < infos.length; i++) if (matchKey(infos[i], codes, re)) out.push(infos[i].name);
    return out;
  }

  var matched = {};
  var regionMembers = {};
  for (var ri = 0; ri < regionDefs.length; ri++) {
    regionMembers[regionDefs[ri].key] = membersOf(REGION_CODES[regionDefs[ri].key], REGION_RE[regionDefs[ri].key]);
    for (var rj = 0; rj < regionMembers[regionDefs[ri].key].length; rj++) matched[regionMembers[regionDefs[ri].key][rj]] = true;
  }
  var ispMembers = {};
  for (var ii = 0; ii < ispDefs.length; ii++) {
    ispMembers[ispDefs[ii].key] = membersOf(ISP_CODES[ispDefs[ii].key], ISP_RE[ispDefs[ii].key]);
    for (var ij = 0; ij < ispMembers[ispDefs[ii].key].length; ij++) matched[ispMembers[ispDefs[ii].key][ij]] = true;
  }
  var otherNodes = [];
  for (var oi = 0; oi < allNodes.length; oi++) if (!matched[allNodes[oi]]) otherNodes.push(allNodes[oi]);

  var groups = [];
  var exists = {};
  function push(group) {
    groups.push(group);
    exists[group.name] = true;
  }
  function addExisting(arr, name) {
    if (exists[name]) addIf(arr, name);
  }
  function baseChoices() {
    var arr = ["🎛️ 统一出口", "♻️ 全局优先"];
    for (var i = 0; i < regionDefs.length; i++) addExisting(arr, regionDefs[i].label);
    for (var j = 0; j < ispDefs.length; j++) addExisting(arr, ispDefs[j].label);
    addExisting(arr, "⭐ 优选域名");
    addExisting(arr, "🌐 其他节点");
    addIf(arr, "🫴 手动选择");
    return arr;
  }

  // 基础组：全局优先 + 地区 + 运营商 + 其他节点 + 手动选择（对齐小火箭分组）。
  // inline 订阅没有该类节点且没有 Provider 时，不生成空组。
  push(urlTestGroup("♻️ 全局优先", allNodes, providerPresent, null, INFO_RE));
  for (var gi = 0; gi < regionDefs.length; gi++) {
    var rd = regionDefs[gi];
    if (!providerPresent && regionMembers[rd.key].length === 0) continue;
    push(fallbackGroup(rd.label, regionMembers[rd.key], providerPresent, REGION_RE[rd.key], INFO_RE));
  }
  for (var gj = 0; gj < ispDefs.length; gj++) {
    var idf = ispDefs[gj];
    if (!providerPresent && ispMembers[idf.key].length === 0) continue;
    push(fallbackGroup(idf.label, ispMembers[idf.key], providerPresent, ISP_RE[idf.key], INFO_RE));
  }
  var otherExclude = INFO_RE + "|" + REGION_RE.HK + "|" + REGION_RE.JP + "|" + REGION_RE.KR + "|" + REGION_RE.US + "|" + REGION_RE.SG + "|" + REGION_RE.TW + "|" + REGION_RE.DE + "|" + REGION_RE.MY + "|" + REGION_RE.AU + "|" + REGION_RE.GB + "|" + REGION_RE.NL + "|" + REGION_RE.CA + "|" + ISP_RE.CT + "|" + ISP_RE.CM + "|" + ISP_RE.CU;
  if (providerPresent || otherNodes.length > 0) {
    push(fallbackGroup("🌐 其他节点", otherNodes, providerPresent, null, otherExclude));
  }
  var youxuanNodes = filterNodes(allNodes, "^优选-");
  if (providerPresent || youxuanNodes.length > 0) {
    push(fallbackGroup("⭐ 优选域名", youxuanNodes, providerPresent, "^优选-", INFO_RE));
  }
  push(selectNodeGroup("🫴 手动选择", [], allNodes, providerPresent, null, INFO_RE));

  // 总控组：改这里一个地方，下面业务组跟着变（与小火箭一致）。
  var masterChoices = ["♻️ 全局优先"];
  for (var mi = 0; mi < regionDefs.length; mi++) addExisting(masterChoices, regionDefs[mi].label);
  for (var mj = 0; mj < ispDefs.length; mj++) addExisting(masterChoices, ispDefs[mj].label);
  addExisting(masterChoices, "⭐ 优选域名");
  addExisting(masterChoices, "🌐 其他节点");
  addIf(masterChoices, "🫴 手动选择");
  push({ name: "🎛️ 统一出口", type: "select", proxies: masterChoices });

  // 业务组：默认走统一出口。
  push({ name: "🐟 漏网之鱼", type: "select", proxies: ["🎛️ 统一出口", "DIRECT"] });

  var aiChoices = ["🎛️ 统一出口"];
  addExisting(aiChoices, "🇺🇸 美国");
  addExisting(aiChoices, "🇸🇬 新加坡");
  addIf(aiChoices, "🫴 手动选择");
  push({ name: "🤖 AI专属", type: "select", proxies: aiChoices });

  var tiktokChoices = ["🎛️ 统一出口"];
  addExisting(tiktokChoices, "🇯🇵 日本");
  addExisting(tiktokChoices, "🇸🇬 新加坡");
  addExisting(tiktokChoices, "🇺🇸 美国");
  addIf(tiktokChoices, "🫴 手动选择");
  push({ name: "🌍 TikTok", type: "select", proxies: tiktokChoices });


  var videoChoices = ["🎛️ 统一出口"];
  addExisting(videoChoices, "🇯🇵 日本");
  addExisting(videoChoices, "🇸🇬 新加坡");
  addExisting(videoChoices, "🇺🇸 美国");
  addIf(videoChoices, "DIRECT");
  push({ name: "📺 视频服务", type: "select", proxies: videoChoices });

  var mediaChoices = ["🎛️ 统一出口"];
  addExisting(mediaChoices, "🇸🇬 新加坡");
  addExisting(mediaChoices, "🇯🇵 日本");
  addExisting(mediaChoices, "🇺🇸 美国");
  addExisting(mediaChoices, "🇭🇰 香港");
  addExisting(mediaChoices, "🇹🇼 台湾");
  addExisting(mediaChoices, "🇰🇷 韩国");
  push({ name: "🎬 流媒体稳定", type: "select", proxies: mediaChoices });

  var telegramChoices = ["🎛️ 统一出口"];
  for (var ti = 0; ti < regionDefs.length; ti++) addExisting(telegramChoices, regionDefs[ti].label);
  push({ name: "📲 电报消息", type: "select", proxies: telegramChoices });

  // 公司两类：公司直连锁直连；公司内容默认代理（公司网阻断类），可切直连。
  push({ name: "🏢 公司直连", type: "select", proxies: ["DIRECT"] });
  push({ name: "💼 公司内容", type: "select", proxies: ["🎛️ 统一出口", "DIRECT"] });
  push({ name: "💰 金融证券", type: "select", proxies: ["DIRECT"] });
  push({ name: "🎯 国内直连", type: "select", proxies: ["DIRECT"] });

  // DNS 防泄露与广告拦截（JS 必须保留）。
  var dnsChoices = ["🎛️ 统一出口"];
  addExisting(dnsChoices, "🇯🇵 日本");
  addExisting(dnsChoices, "🇸🇬 新加坡");
  addExisting(dnsChoices, "🇺🇸 美国");
  addIf(dnsChoices, "🫴 手动选择");
  push({ name: "🛡️ DNS防泄露", type: "select", proxies: dnsChoices });
  if (SETTINGS.blockAds) push({ name: "🛑 广告拦截", type: "select", proxies: ["REJECT", "DIRECT"] });

  // 接管机场策略、DNS、规则与规则集；保留机场节点与 proxy-providers。
  config["proxy-groups"] = groups;
  config["rule-providers"] = buildRuleProviders();
  config.rules = buildRules();
  config.dns = inheritNodeDns(config, buildDns());
  config.sniffer = buildSniffer();

  // TUN 不在这里写：由各端 Clash Mi 本地核心设置管理。
  config.mode = "rule";
  // 仅供本机使用；避免在 Wi-Fi / 热点上开放无认证代理。
  config["allow-lan"] = false;
  config.ipv6 = SETTINGS.ipv6;
  config.udp = true;
  config["tcp-concurrent"] = true;
  config["unified-delay"] = true;
  config["disable-keep-alive"] = false;
  config["keep-alive-interval"] = 15;
  config["keep-alive-idle"] = 600;
  delete config["global-client-fingerprint"];

  config.profile = config.profile || {};
  config.profile["store-selected"] = true;
  config.profile["store-fake-ip"] = true;

  return config;
}
