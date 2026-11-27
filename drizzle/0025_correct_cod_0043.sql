-- Owner-confirmed correction: Zelle collected USD449; retain proof and require receipt review.
-- @destructive: 订单 SO-261113-0043 幂等修正，DROP 临时 repair 表
CREATE TABLE repair_cod_0043 AS
SELECT h.order_no,h.lines_snapshot before_state,a.version root_version,
 CAST(json_extract(a.payload,'$.collectionMethodConfig.Zelle.rate') AS REAL) rate,
 CAST(json_extract(a.payload,'$.collectionMethodConfig.Zelle.fixed') AS REAL) fixed
FROM order_headers h,app_state a
WHERE a.id=1 AND h.order_no='SO-261113-0043' AND h.distributor='阿钰' AND h.version=4
AND json_extract(a.payload,'$.collectionMethodConfig.Zelle.rate') IS NOT NULL
AND json_extract(a.payload,'$.collectionMethodConfig.Zelle.fixed') IS NOT NULL
AND json_extract(h.lines_snapshot,'$[0].paidAmount')=449
AND json_extract(h.lines_snapshot,'$[0].paymentStatus')='付款异常'
AND json_extract(h.lines_snapshot,'$[0].orderReviewStatus')='已确认'
AND json_extract(h.lines_snapshot,'$[0].paymentDue')=236.9
AND NOT EXISTS(SELECT 1 FROM json_each(h.lines_snapshot) j WHERE
 COALESCE(json_extract(j.value,'$.cod'),0)<>0
 OR COALESCE(json_extract(j.value,'$.refundBalanceUsed'),0)<>0
 OR COALESCE(json_extract(j.value,'$.trackingNo'),'')<>''
 OR COALESCE(json_extract(j.value,'$.cancellationStatus'),'')<>''
 OR COALESCE(json_extract(j.value,'$.guaranteeStatus'),'')<>''
 OR COALESCE(json_extract(j.value,'$.paymentProofKey'),'')=''
 OR json_extract(j.value,'$.fulfillmentStatus')<>'待锁库');
--> statement-breakpoint
UPDATE app_state SET payload=(SELECT json_set(b.payload,'$.orders',json((SELECT json_group_array(json(CASE WHEN json_extract(j.value,'$.orderNo')='SO-261113-0043'
THEN json_set(json_remove(j.value,'$.reviewedAt','$.reviewedBy','$.paymentReviewedAt','$.paymentReviewedBy'),
'$.cod',json('true'),'$.collectionMethod','Zelle','$.collectionAmount',449,
'$.feeRate',r.rate,'$.fixedFee',r.fixed,'$.collectionFee',round(449*r.rate/100+r.fixed,2),
'$.paidAmount',449,'$.paymentMethod','代收货款抵扣','$.paymentReview','','$.paymentDifference',0,
'$.paymentStatus','审核中','$.status','付款审核中','$.settlementStatus','待付款审核','$.refundStatus','待付款审核',
'$.refundAmount',0,'$.creditDebt',0,'$.reviewNote','','$.settlementRecordId','COD-SO-261113-0043-correction',
'$.paymentNote','订单类型校正：用户确认Zelle实际代收449.00美元；原凭证保留，待运营核实到账。')
ELSE j.value END)) FROM json_each(b.payload,'$.orders') j))) FROM business_state b,repair_cod_0043 r WHERE b.id=1),
version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by='system:correct-cod-0043'
WHERE id=1 AND version=(SELECT root_version FROM repair_cod_0043)
AND EXISTS(SELECT 1 FROM order_headers h JOIN repair_cod_0043 r ON r.order_no=h.order_no WHERE h.version=4 AND h.lines_snapshot=r.before_state);
--> statement-breakpoint
INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail)
SELECT r.order_no,'correct_collection_type','system:correct-cod-0043','system',a.updated_at,r.before_state,h.lines_snapshot,
'用户确认：非代收误录更正为Zelle代收449.00；适用比例费率='||r.rate||'%，固定费='||r.fixed||'；预计净待返='||round(449-round(449*r.rate/100+r.fixed,2)-236.9,2)||'；保留凭证，恢复待付款审核，未批准收款或放行发货'
FROM repair_cod_0043 r JOIN order_headers h ON h.order_no=r.order_no JOIN app_state a ON a.id=1
WHERE a.updated_by='system:correct-cod-0043' AND a.version=r.root_version+1;
--> statement-breakpoint
DELETE FROM financial_order_records WHERE order_no='SO-261113-0043' AND EXISTS(SELECT 1 FROM app_state a JOIN repair_cod_0043 r ON a.version=r.root_version+1 WHERE a.updated_by='system:correct-cod-0043');
--> statement-breakpoint
DROP TABLE repair_cod_0043;
