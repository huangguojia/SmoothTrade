-- Owner requested only these three unbatched YP bills to use calendar months by order date.
UPDATE supplier_bills
SET settlement_mode='monthly',settlement_days=0,settlement_payment_day=1,
 version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by='system:owner-terms',mutation_id='yp-monthly-three-v1'
WHERE supplier_id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3'
 AND ((task_id='391074bf-db07-422c-965e-e4c79301d83c' AND version=2)
 OR (task_id='7ead089f-6ee1-4a3f-b52f-6f182f293a84' AND version=2)
 OR (task_id='9f481113-411d-43e5-9220-ec87eed2541b' AND version=3))
 AND settlement_mode='days' AND settlement_days=0 AND settlement_payment_day=1
 AND status='已确认' AND proposed IS NULL
 AND EXISTS(SELECT 1 FROM supplier_settlement_terms s WHERE s.supplier_id=supplier_bills.supplier_id AND s.mode='monthly' AND s.payment_day=1 AND s.version=4)
 AND EXISTS(SELECT 1 FROM supplier_tasks t WHERE t.id=supplier_bills.task_id AND t.supplier_id=supplier_bills.supplier_id AND t.payload=supplier_bills.task_snapshot AND t.order_no IN ('SO-261105-0015','SO-261105-0014','SO-261029-0017') AND t.status NOT IN ('待放行','已撤回'))
 AND NOT EXISTS(SELECT 1 FROM supplier_bill_payments p WHERE p.task_id=supplier_bills.task_id)
 AND NOT EXISTS(SELECT 1 FROM supplier_settlement_items i WHERE i.task_id=supplier_bills.task_id AND i.active=1)
 AND EXISTS(SELECT 1 FROM app_state a,json_each(a.payload,'$.orders') o JOIN supplier_tasks t ON t.order_no=json_extract(o.value,'$.orderNo') WHERE a.id=1 AND t.id=supplier_bills.task_id)
 AND NOT EXISTS(SELECT 1 FROM app_state a,json_each(a.payload,'$.orders') o JOIN supplier_tasks t ON t.order_no=json_extract(o.value,'$.orderNo') WHERE a.id=1 AND t.id=supplier_bills.task_id AND (json_extract(o.value,'$.cancellationStatus') IN ('待运营审核','待退款','已取消','已退款') OR json_extract(o.value,'$.fulfillmentStatus')='已取消' OR json_extract(o.value,'$.orderReviewStatus')='已取消' OR json_extract(o.value,'$.orderStatus') IN ('取消待退款','已取消')));
--> statement-breakpoint
INSERT OR IGNORE INTO supplier_bill_events(id,task_id,action,username,detail,created_at)
SELECT 'yp-monthly-three-v1:'||b.task_id,b.task_id,'owner_correct_settlement_terms','system:owner-terms',
 json_object('reason','用户确认三笔历史账单统一为YP自然月结，按系统订单日期归属月份，次月1日到期；签收、货款确认且到期后才能申请',
 'previousMode','days','previousDays',0,'mode','monthly','paymentDay',1,'basis','order_date','previousVersion',b.version-1,'version',b.version,'total',b.total_cents,'currency',b.currency),b.updated_at
FROM supplier_bills b WHERE b.mutation_id='yp-monthly-three-v1' AND b.settlement_mode='monthly';
