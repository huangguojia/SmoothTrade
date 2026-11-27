-- Upgrade only already acknowledged, unchanged, review-backed bills.
-- No changes to amounts, order data, payment records or locked settlement batches.
UPDATE supplier_bills
SET status='已确认',version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by='system:single-review',mutation_id='single-review-v1'
WHERE status='待核对' AND proposed IS NULL AND review_note=''
 AND pricing_source IN ('review_locked','operator_confirmed')
 AND EXISTS(SELECT 1 FROM supplier_tasks t WHERE t.id=supplier_bills.task_id AND t.supplier_id=supplier_bills.supplier_id AND t.payload=supplier_bills.task_snapshot AND t.status NOT IN ('待放行','已撤回'))
 AND NOT EXISTS(SELECT 1 FROM supplier_bill_payments p WHERE p.task_id=supplier_bills.task_id)
 AND NOT EXISTS(SELECT 1 FROM supplier_settlement_items i WHERE i.task_id=supplier_bills.task_id AND i.active=1)
 AND NOT EXISTS(SELECT 1 FROM supplier_bill_events e WHERE e.task_id=supplier_bills.task_id AND e.action='return')
 AND EXISTS(SELECT 1 FROM supplier_bill_events e WHERE e.task_id=supplier_bills.task_id AND e.action='acknowledge'
   AND e.created_at=supplier_bills.updated_at
   AND json_valid(e.detail)
   AND json_extract(e.detail,'$.currency')=supplier_bills.currency
   AND json_extract(e.detail,'$.origin')=supplier_bills.origin
   AND json_extract(e.detail,'$.items')=supplier_bills.items
   AND json_extract(e.detail,'$.goods')=supplier_bills.goods_cents
   AND json_extract(e.detail,'$.shipping')=supplier_bills.shipping_cents
   AND json_extract(e.detail,'$.other')=supplier_bills.other_cents
   AND json_extract(e.detail,'$.total')=supplier_bills.total_cents
   AND json_extract(e.detail,'$.proposed') IS NULL
 )
 AND EXISTS(SELECT 1 FROM app_state a,json_each(a.payload,'$.orders') o JOIN supplier_tasks t ON t.order_no=json_extract(o.value,'$.orderNo') WHERE a.id=1 AND t.id=supplier_bills.task_id)
 AND NOT EXISTS(SELECT 1 FROM app_state a,json_each(a.payload,'$.orders') o JOIN supplier_tasks t ON t.order_no=json_extract(o.value,'$.orderNo') WHERE a.id=1 AND t.id=supplier_bills.task_id AND (json_extract(o.value,'$.cancellationStatus') IN ('待运营审核','待退款','已取消','已退款') OR json_extract(o.value,'$.fulfillmentStatus')='已取消' OR json_extract(o.value,'$.orderReviewStatus')='已取消' OR json_extract(o.value,'$.orderStatus') IN ('取消待退款','已取消')));
--> statement-breakpoint
INSERT OR IGNORE INTO supplier_bill_events(id,task_id,action,username,detail,created_at)
 SELECT 'single-review-v1:'||task_id,task_id,'remove_duplicate_review','system:single-review',json_object('reason','运营审核已锁定金额，供应商确认无差异，取消重复核价','previousStatus','待核对','status','已确认','previousVersion',version-1,'version',version,'currency',currency,'total',total_cents),updated_at
 FROM supplier_bills WHERE mutation_id='single-review-v1' AND status='已确认';
