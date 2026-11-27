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

本轮通过 56 个业务测试文件、16 项文件存储适配器测试及 27 个迁移文件的静态检查。浏览器中已使用五个测试账号登录，实际走通运营首页至订单审核，核对分销商商品价格及财务汇率确认入口。生产历史数据对账、生产备份恢复演练和运营财务签字仍待上线环境验收。
