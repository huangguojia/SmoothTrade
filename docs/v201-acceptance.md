# ProfitFlow v201 本地验收记录

依据《ProfitFlow 分销交易平台产品需求文档 v201》第 10 章。下表记录当前仓库可复现的检查。所有资金、订单与附件样本均为模拟数据。

| 编号 | 业务场景和核对结果 | 主要回归用例（位于 `tests/`） |
| --- | --- | --- |
| A01 报价转单 | 历史报价保留快照，转单前核对当前价格。赠品计入履约数量，客户报价隐藏内部成本。 | `quote-history.test.cjs`、`trial-create.test.cjs`、`quote-discounts.test.cjs`、`customer-quote.test.cjs` |
| A02 下单与权限 | 分销商只取得授权商品、本人价格及共享可用量。撤销品类权限后仍可查本人旧单。重复导入沿用原订单，付款附件校验所属分销商。 | `distributor-catalog.test.cjs`、`concurrent-order-business.test.cjs`、`normalized-order-review.test.cjs` |
| A03 审核与收款 | 无凭证可提交订单。运营确认费用后，未付余额继续待付。担保先发货与收款核实分别记录。 | `unpaid-order-review.test.cjs`、`combined-order-review.test.cjs`、`guaranteed-proof.test.cjs` |
| A04 库存 | 本仓 10 件、新单 2 件时，可用 10、锁定 0、待锁 2。锁库后可用 8，发货后仍为 8。直发和外部发货跳过本仓库存。 | `shared-inventory.test.cjs`、`inventory-source.test.cjs`、`supplier-routing.test.cjs` |
| A05 跨单抵扣 | 同一分销商的两张 30 美元订单并发审核，从 44 美元待返余额分别抵扣 30 和 14 美元，余款 16 美元。重复审核及另一分销商的余额也有核对。 | `concurrent-order-business.test.cjs`、`normalized-order-review.test.cjs` |
| A06 汇率 | 核对主源延迟、备用源与停报日、财务按单确认的 24 小时窗口。运营已看到的报价被替换时强制重新确认。纯美元订单可独立审核。 | `fx-resilience.test.cjs`、`fx-pending-order.test.cjs`、`fx-approval.test.cjs` |
| A07 经营统计 | 取消订单排除出经营汇总。待核款、部分付款和仅担保订单均不提前确认利润。 | `financial-reporting.test.cjs`、`unpaid-reporting.test.cjs` |
| A08 供应商结算 | 以订单日期归属自然月，校验签收、账单复核、到期日、币种、部分付款、凭证数量及重复付款。 | `supplier-settlements.test.cjs`、`supplier-settlement-proofs.test.cjs` |
| A09 并发与恢复 | 并发申请最后一件库存时最多一单锁库。在停止写入的模拟库备份后，恢复至独立目录，对比完整主单与明细、长备注、两份附件的 SHA-256 和元数据，以及两户分销商的余额与经营汇总。 | `concurrent-state.test.cjs`、`concurrent-order-business.test.cjs`、`recovery-reconciliation.test.cjs` |

在仓库根目录可运行以下命令复验。

```powershell
node scripts/test.mjs
node scripts/test-adapters.mjs
node scripts/migration-guard.mjs
node scripts/build.mjs
```

首轮通过 56 个业务测试文件、16 项文件存储适配器测试及 27 个迁移文件的静态检查。生产历史数据对账、生产备份恢复演练和运营财务签字仍待上线环境验收。

## 第二轮 · 五个角色完成一笔供应商直发交易

2026 年 11 月 27 日在本地浏览器用五个测试账号操作。报价单为 `Q-R2-20261127`，订单号为 `SO-261127-0002`，结算单为 `ST-20261127-549f01d9-6e29-4d76-945e-416df95c466a`。本例为分销商自行收款，金额均为美元。

| 环节 | 实际操作 | 核对结果 |
| --- | --- | --- |
| 报价与下单 | 分销商从英文报价历史转单。商品单价 45，数量 2，其中赠送 1 件。 | 对客报价 45。采购和发货均为 2 件，分销采购金额 30。 |
| 发货与付款审核 | 运营确认供应商及订单费用，再单独审核 35 的付款凭证。 | 商品 30、操作费 2、物流费 3。订单审核后等待核款，核款后才向供应商放行。 |
| 发货与签收 | 供应商核对货款并登记 UPS 模拟单号 `DEMO-TRACK-R2-01`，运营确认签收。 | 两件商品的供货价共 16，供应商运费 3。本仓可用数量始终为 0。 |
| 账期与对账 | 管理员设置签收即结，财务核对平台收款，供应商提交结算单，运营批准。 | 平台应收与实收均为 35，剩余应收 0。该单确认成本 19、利润 16。 |
| 付款与到账 | 财务分两笔登记付款 7 和 12，各附一份凭证，供应商逐笔确认到账。 | 结算单显示「已结清」，累计付款和已确认到账均为 19，剩余应付为 0。 |

在 840 × 901 的浏览器窗口中复测，鼠标点击第二行「试算」即可添加商品并启用英文报价。运营订单列表区分供应商发货、本仓锁库和签收后的履约完成。打开结算页或切回标签时会更新列表。其他角色修改了正在查看的结算单时，详情会提示重新载入，输入中的内容保留到操作者选择重新载入。

`node scripts/test.mjs --filter five-role-journey` 会在独立临时目录构建并启动站点，重新登录五个账号，执行上述业务接口，再核对库存、报价关联、两笔凭证、到账和重复提交。结算缓存及详情版本变化由 `supplier-settlement-cache.test.cjs` 覆盖。
