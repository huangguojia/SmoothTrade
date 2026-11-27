-- Explicit owner confirmation on 2026-11-09: SO-261105-0014, 251 units at CNY 15, freight zero.
-- No changes to amounts, order data, payment records or locked settlement batches.
UPDATE supplier_bills
SET status='已确认',version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by='system:owner-confirmation',mutation_id='owner-confirm-so-261105-0014'
WHERE task_id='7ead089f-6ee1-4a3f-b52f-6f182f293a84' AND supplier_id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3' AND version=1 AND currency='CNY' AND origin='国内发货' AND goods_cents=376500 AND shipping_cents=0 AND other_cents=0 AND total_cents=376500 AND status='待核对' AND proposed IS NULL AND review_note=''
 AND pricing_source='legacy_manual' AND json_array_length(items)=11 AND (SELECT SUM(json_extract(value,'$.qty')) FROM json_each(items))=251 AND NOT EXISTS(SELECT 1 FROM json_each(items) WHERE json_extract(value,'$.unitCents')<>1500 OR json_extract(value,'$.totalCents')<>json_extract(value,'$.qty')*1500)
 AND EXISTS(SELECT 1 FROM supplier_tasks t WHERE t.id=supplier_bills.task_id AND t.order_no='SO-261105-0014' AND t.supplier_id=supplier_bills.supplier_id AND t.payload=supplier_bills.task_snapshot AND t.status NOT IN ('待放行','已撤回'))
 AND NOT EXISTS(SELECT 1 FROM supplier_bill_payments p WHERE p.task_id=supplier_bills.task_id)
 AND NOT EXISTS(SELECT 1 FROM supplier_settlement_items i WHERE i.task_id=supplier_bills.task_id AND i.active=1)
 AND NOT EXISTS(SELECT 1 FROM supplier_bill_events e WHERE e.task_id=supplier_bills.task_id AND e.action='return')
 AND EXISTS(SELECT 1 FROM supplier_bill_events e WHERE e.task_id=supplier_bills.task_id AND e.action='submit'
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
 SELECT 'owner-confirm-so-261105-0014:'||task_id,task_id,'owner_confirm_legacy_bill','system:owner-confirmation',json_object('reason','用户明确核定历史货款：251件×CNY15，运费0，总计CNY3765；保留历史定价来源','previousStatus','待核对','status','已确认','previousVersion',version-1,'version',version,'currency',currency,'total',total_cents),updated_at
 FROM supplier_bills WHERE mutation_id='owner-confirm-so-261105-0014' AND status='已确认';
