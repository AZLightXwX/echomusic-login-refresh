# 登录保活助手 (login-refresher)

EchoMusic 插件：自动 + 手动双线刷新酷狗登录状态，显示登录过期时间与剩余有效期，并将新 token 回写宿主。

> 已在 EchoMusic 2.3.1（Windows）实测通过。要求 EchoMusic >= 2.2.6-beta.9。

## 功能

| 功能 | 说明 |
|------|------|
| 手动刷新 | 设置面板「立即刷新」按钮 / 标题栏按钮 / `refresh-now` 命令，随时可触发 |
| 自动刷新 | 启动评估 + 周期检查（15 分钟 ~ 12 小时可调），仅在「剩余有效期 < 临期阈值」且过了「冷却期」时才发起刷新，避免频繁调用登录接口触发风控 |
| 过期时间 | 优先使用刷新接口返回的精确过期字段（如 `t_expire_time`）；接口未返回时按可配置有效期（7/14/30 天）估算并明确标注 |
| Token 回写 | 刷新成功后自动把新 token 写回宿主 Pinia 登录态，宿主立即无缝续用 |
| 设备身份 | 优先直读宿主设备标识（guid/mid/mac/dev/dfid，与 EchoMusic「设备信息」页一致），读取不到时自动生成一套自洽身份 |
| 诊断 | 一键复制脱敏诊断信息（登录态来源、设备身份、各刷新入口尝试记录、最近一次刷新响应体），便于排查 |
| 刷新历史 | 最近 30 条刷新记录（时间、来源、结果、消息） |

## 工作原理

```
读取登录态：ctx.pinia.state.value → user store (token/userid) + device store (dfid/guid/mid/mac/dev)
     │
     ▼
构造刷新请求（完全复刻 KuGouMusicApi 的请求链路）：
  · 签名  md5(lite盐 + 排序参数 + JSON body + lite盐)
  · p3    AES-256-CBC({clienttime, token})          → 概念版固定密钥
  · t1/t2 AES-CBC 设备指纹载荷（guid|magic|mac|dev|时间戳）
  · pk    裸 RSA（1024-bit，右侧补零到 128 字节，BigInt 实现）
     │
     ▼
POST http://login.user.kugou.com/v5/login_by_token
     │
     ▼
成功后：AES 解密 secu_params → 新 token → 回写宿主 Pinia store
```

- 备用路径：自动探测宿主 `ctx.kugou` 上的登录刷新入口（新版本宿主可用）
- 观测路径：若宿主支持 `serverIntercept`，额外旁观流量中的登录态（2.3.1 不支持，自动跳过）

## 安装

1. 下载 `echomusic-login-refresh.zip` 并解压（或复制整个插件文件夹）
2. 打开 EchoMusic → 设置 → 插件 → 「打开插件目录」
3. 将包含 `manifest.json` 的文件夹放入插件目录，避免多套一层目录：

```
EchoMusic 插件目录/
└── login-refresher/
    ├── manifest.json
    ├── index.js
    ├── style.css
    └── icon.svg
```

4. 重启 EchoMusic，在 插件管理 中启用「登录保活助手」

## 使用

所有功能集中在 **设置 → 插件管理 → 登录保活助手 → 设置区域**：

### 登录状态

显示登录态、用户 ID、过期时间（精确/估算）、剩余有效期倒计时、上次刷新结果。点击「立即刷新」手动触发。

### 自动刷新

| 设置项 | 默认 | 说明 |
|--------|------|------|
| 启用自动刷新 | 开 | 关闭后仅手动刷新 |
| 检查间隔 | 30 分钟 | 周期性评估是否需要刷新 |
| 临期阈值 | 72 小时 | 剩余有效期低于该值才真正发起刷新 |
| 冷却期 | 24 小时 | 两次刷新的最小间隔（无论成败），防止频繁调用登录接口被风控 |
| 估算有效期 | 14 天 | 接口未返回过期时间时的兜底推算 |
| 弹窗提醒 | 开 | 自动刷新结果是否弹 toast |

### 诊断

- 「登录态来源」：宿主 Pinia 直读 = 正常
- 「设备身份」：宿主直读 = 与 EchoMusic 设备信息页一致
- 「复制诊断信息」：内容已脱敏（token/userid/昵称/头像等 PII 全部打码），可安全发给开发者

## 错误码速查

| error_code | 含义 | 处理 |
|-----------|------|------|
| 0 / status=1 | 刷新成功 | — |
| 20006 | 请求结构/签名校验失败 | 升级插件或反馈诊断信息 |
| 20017 | token 无效或已过期 | 重新登录 EchoMusic |
| 20018 | userid 与 token 不匹配 | 重新登录 EchoMusic |

## 隐私与安全

- 插件**不存储、不回显**任何 token / userid / 昵称等敏感信息（诊断输出强制脱敏）
- 刷新请求仅发往酷狗官方域名 `login.user.kugou.com`，凭证仅用于本人账号的登录续期
- 刷新接口调用频率受冷却期保护，符合上游 API 项目「不要频繁调登录接口」的风控建议

## 目录结构

```
login-refresher/
├── manifest.json    # 能力声明：kugouApi + serverIntercept
├── index.js         # 入口（ESM）：状态管理 / 刷新链路 / 设置面板
├── style.css        # 主题适配样式
├── icon.svg
└── ref/             # 开发参考文档（KuGouMusicApi、EchoMusic 插件文档等）
```



## 版本历史

| 版本 | 说明 |
|------|------|
| 1.6.0 | 诊断响应体 PII 脱敏增强；全部功能整合进插件设置面板 |
| 1.5.0 | 修复 RSA 明文右侧补零缺失导致的 20006，刷新链路全线打通 |
| 1.4.x | 设备身份直读宿主（guid/mid/mac/dev/dfid），dev 大小写与宿主对齐 |
| 1.3.0 | 直连 `login_by_token` 签名请求 + token 回写宿主 |
| 1.1.0 | 诊断卡片、手动刷新不再被登录态守卫拦截 |
| 1.0.0 | 首个版本：自动 + 手动双线刷新、过期时间显示 |

## 免责声明

本插件仅供学习研究，刷新的登录状态仅用于本人账号在 EchoMusic 中的正常使用。请遵守当地法律法规与酷狗服务条款，勿用于商业或违法用途。音乐平台不易，请支持正版。

## 致谢
- GLM-5.3-Flash
- [MakcRe/KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)
- [hoowhoami/EchoMusic](https://github.com/hoowhoami/EchoMusic)
- [插件开发文档](https://echomusic.cc.cd/develop/plugin-dev/)
