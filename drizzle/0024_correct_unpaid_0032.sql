-- Targeted correction of an unshipped, unfunded legacy automatic credit approval.
-- @destructive: 订单 SO-261110-0032 幂等修正，DROP 临时 repair 表
CREATE TABLE repair_unpaid_0032 AS
SELECT h.order_no,h.lines_snapshot AS before_state,a.version AS root_version
FROM order_headers h,app_state a
WHERE h.order_no='SO-261110-0032' AND h.distributor='张飞虎' AND h.version=2 AND a.id=1
AND json_extract(h.lines_snapshot,'$[0].paymentStatus')='已付款'
AND json_extract(h.lines_snapshot,'$[0].orderReviewStatus')='已确认'
AND json_extract(h.lines_snapshot,'$[0].paymentReview')='balance_credit'
AND ABS(json_extract(h.lines_snapshot,'$[0].creditDebt')-133.86)<0.001
AND NOT EXISTS(SELECT 1 FROM json_each(h.lines_snapshot) j WHERE
 COALESCE(json_extract(j.value,'$.cod'),0)<>0 OR COALESCE(json_extract(j.value,'$.refundBalanceUsed'),0)<>0 OR COALESCE(json_extract(j.value,'$.paidAmount'),0)<>0
 OR COALESCE(json_extract(j.value,'$.paymentProofKey'),'')<>'' OR COALESCE(json_extract(j.value,'$.trackingNo'),'')<>''
 OR COALESCE(json_extract(j.value,'$.cancellationStatus'),'')<>'' OR COALESCE(json_extract(j.value,'$.guaranteeStatus'),'')<>''
 OR json_extract(j.value,'$.fulfillmentStatus')<>'已锁库')
AND NOT EXISTS(SELECT 1 FROM supplier_tasks t WHERE t.order_no=h.order_no AND t.status<>'已撤回');
--> statement-breakpoint
UPDATE app_state SET payload=(SELECT json_set(b.payload,'$.orders',json((SELECT json_group_array(json(CASE WHEN json_extract(j.value,'$.orderNo')='SO-261110-0032'
THEN json_set(json_remove(j.value,'$.paymentReviewedAt','$.paymentReviewedBy'),'$.paymentStatus','待付款','$.creditDebt',0,'$.paymentDue',CASE WHEN CAST(j.key AS INTEGER)=(SELECT MIN(source_index) FROM order_lines WHERE order_no='SO-261110-0032') THEN 133.86 ELSE 0 END,'$.paymentMethod','','$.paymentReview','','$.fulfillmentStatus','待锁库','$.status','待提交付款资料')
ELSE j.value END)) FROM json_each(b.payload,'$.orders') j))) FROM business_state b WHERE b.id=1),
version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by='system:correct-unpaid-0032'
WHERE id=1 AND version=(SELECT root_version FROM repair_unpaid_0032)
AND EXISTS(SELECT 1 FROM order_headers h JOIN repair_unpaid_0032 r ON r.order_no=h.order_no WHERE h.version=2 AND h.lines_snapshot=r.before_state);
--> statement-breakpoint
INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail)
SELECT r.order_no,'correct_unfunded_payment','system:correct-unpaid-0032','system',a.updated_at,r.before_state,h.lines_snapshot,'旧逻辑无凭证、实际抵扣0却自动挂账133.86；恢复待付款133.86，解除未付款库存锁定，订单审核结果保留'
FROM repair_unpaid_0032 r JOIN order_headers h ON h.order_no=r.order_no JOIN app_state a ON a.id=1
WHERE a.updated_by='system:correct-unpaid-0032' AND a.version=r.root_version+1;
--> statement-breakpoint
DELETE FROM financial_order_records WHERE order_no='SO-261110-0032' AND EXISTS(SELECT 1 FROM app_state a JOIN repair_unpaid_0032 r ON a.version=r.root_version+1 WHERE a.updated_by='system:correct-unpaid-0032');
--> statement-breakpoint
DROP TABLE repair_unpaid_0032;
