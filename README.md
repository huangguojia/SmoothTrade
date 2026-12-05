# SmoothTrade

> make trade smooth —— 跨境贸易利润与结算一体化 ERP

SmoothTrade 是一套面向跨境分销/代发业务的多角色 ERP：把「SKU 与定价 → 报价 → 订单 → 采购/直发 → 结算 → 利润归因」串成一条账，让每一笔成交都能归到渠道、算清利润、对得上账。

> 说明：代码内部的产品标识与界面文案目前仍沿用早期代号 **ProfitFlow**，品牌统一改名（SmoothTrade）留作后续单独一次提交处理。

## 功能模块

| 模块 | 能力 |
| --- | --- |
| 品类与定价 | SKU、属性、多品类费率（手续费/加价率）、价格版本与生效时间 |
| 报价 | 报价单生成、历史版本、多币种与汇率锁定 |
| 订单 | 订单头/行拆分、组合订单审核、并发写入保护（StatePatch + CAS）、事件留痕 |
| 供应商 | 供应商档案、采购价、直发任务、账期与结算条款 |
| 结算 | 应付账单、付款凭证、结算分摊、代收货款（COD）额度与风控 |
| 财务 | 对账、利润账本、历史重建与勾稽 |
| 数据归因 | 渠道/活动归因、终端客户复购识别、归因报表 |
| 权限 | 管理员、运营、财务、分销商和供应商五个角色。公司自营和外部供应商使用同一工作台，按供应商分别管理货盘、采购入库、库存、发货和结算 |
| 导入导出 | SKU 批量导入、订单与结算数据导出 |

各岗位职责、已交付功能、验收标准和后续建议见[产品需求跟踪](docs/产品需求.md)。

## 技术架构

- **后端**：Cloudflare Workers 风格单入口（`worker/index.js`）+ 路由模块；持久层为 D1（SQLite），文件走 R2
- **前端**：无框架的原生 ES 模块（`src/app.js` + 分模块脚本），零构建依赖的 CSS 设计令牌体系
- **数据**：`drizzle/0001..0027` 顺序 SQL 迁移，含触发器与迁移记账护栏
- **构建**：`scripts/build.mjs` 把 worker 与前端资源拼接成单文件产物
- **运行**：`scripts/prod-server.mjs` 可在任意 Node 22+ 机器上以 `node:sqlite` + 本地文件存储运行；也可部署到 Cloudflare（`.openai/hosting.json` 为托管绑定配置）

```
.
├── worker/          # API 入口与领域模块（订单、供应商、结算、财务）
├── src/             # 前端：index.html、app.js、模块脚本、样式
├── shared/          # 前后端共用常量与工具
├── drizzle/         # 27 个顺序 SQL 迁移
├── db/schema.ts     # 表结构定义
├── scripts/         # 构建、测试、迁移守卫、本地/生产运行器、运维脚本
└── tests/           # 业务与契约测试（node --test 风格，54 个用例文件）
```

## 本地运行

```bash
npm run dev     # 迁移 + 演示数据 → http://127.0.0.1:8787
```

`dev-server.mjs` 会用 `node:sqlite` 建内存库、按序执行全部迁移并导入演示数据，内置演示账号（admin / operations / finance / distributor），仅用于本地开发。

## 测试

```bash
npm test          # 业务 + 契约测试
npm run test:adapters   # D1/R2 适配层测试
npm run db:guard  # 迁移顺序与破坏性变更护栏
npm run build     # 生成 dist/
```

## 生产运行

```bash
npm run build
npm start         # node:sqlite 落盘 + 本地文件存储，默认 8787
```

一级门户的钥匙功能使用独立的服务端密钥。Node 持久化运行器会在数据目录生成 `.portal-password-key`，迁移时请通过受限的密钥备份恢复同一把密钥。多实例或 Cloudflare Worker 部署使用同一个私密绑定 `PF_PORTAL_PASSWORD_KEY`，值为 32 个随机字节的 64 位十六进制编码。遗失密钥后，已有账号仍可登录，一级须为需要再次交付密码的下级生成新密码。

部署细节（反向代理、证书、备份与升级流程）见私有运维文档，不随本仓库公开。

## 约定

代码约定、迁移纪律（不可改历史迁移、破坏性变更需声明）、前端设计令牌与高度链陷阱等，见内部 `CONVENTIONS.md`（不随本仓库公开）。

## License

暂未指定，保留所有权利。
