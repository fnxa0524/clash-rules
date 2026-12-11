# clash-rules

个人 Clash 覆写脚本，只含策略组、规则与 DNS 逻辑，不含节点与订阅信息；机场私有节点 DNS 由脚本运行时从配置继承，不写进仓库。

- `clashmi.js`：JS 覆写脚本（main(config)），适配 Clash-Client。动态地区分组、DNS 分流、红果剧集默认走代理、UU远程与 hsslive.cn 强制直连。Emby 由客户端自定义规则处理，排在所有规则前面。
- 使用：在 Clash-Client 覆写库里用链接添加本文件，配置的覆写脚本选它；更新后在覆写库点全部更新（raw 直链约 5 分钟缓存；连着 VPN 时拉取可能失败，断开再更新）。
