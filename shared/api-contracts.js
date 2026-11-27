// 写接口声明表（纯数据）。新增写端点/订单 action 必须登记，否则 tests/api-contracts.test.cjs 报红。
// ⚠️ roles 为按语义填的建议值——契约测试只校验「登记完整性」，不校验 roles 正确性。
export const WRITE_CONTRACTS = {
  '/api/login':                  { method:'POST', roles:['*'], effect:'session' },
  '/api/logout':                 { method:'POST', roles:['*'], effect:'session' },
  '/api/change-password':        { method:'POST', roles:['*'], effect:'account' },
  '/api/customers':              { method:'POST', roles:['admin'], effect:'customer' },
  '/api/state':                  { method:'PUT',  roles:['*'], effect:'state', versioned:true },
  '/api/state/changes':          { method:'POST', roles:['*'], effect:'state', versioned:true },
  '/api/session':                { method:'GET',  roles:['*'], effect:'read' },
  '/api/finance/records':        { method:'GET',  roles:['admin','finance'], effect:'read' },
  '/api/reports/attribution':    { method:'GET',  roles:['admin','finance','operations'], effect:'read' },
  '/api/payment-proofs/*':       { method:'GET',  roles:['*'], effect:'read' },
  '/api/supplier-settlements/*': { method:'*', roles:['admin','finance','supplier'], effect:'settlement' },
  '/api/suppliers/*':            { method:'*', roles:['admin','operations','supplier'], effect:'supplier' },
  '/api/supplier-tasks/*':       { method:'*', roles:['admin','operations','supplier'], effect:'supplier' },
};

// 订单 action 清单
export const ORDER_ACTIONS = {
  create:                   { roles:['distributor'], effect:'order' },
  import:                   { roles:['distributor'], effect:'order' },
  correct_collection:       { roles:['admin'], effect:'order' },
  set_fulfillment_source:   { roles:['operations'], effect:'order' },
  review_order:             { roles:['operations'], effect:'order' },
  guarantee_shipping:       { roles:['operations'], effect:'order' },
  release_verified_credit_hold:{ roles:['operations','admin'], effect:'order' },
  payment_review:           { roles:['operations'], effect:'order' },
  apply_cod_shortfall_balance:{ roles:['operations'], effect:'order' },
  submit_payment:           { roles:['distributor'], effect:'order' },
  submit_supplement:        { roles:['distributor'], effect:'order' },
  report_refund_issue:      { roles:['operations','distributor'], effect:'order' },
  request_cancel:           { roles:['distributor'], effect:'order' },
  decide_cancel:            { roles:['operations'], effect:'order' },
  cancel_refund:            { roles:['operations'], effect:'order' },
  shipment:                 { roles:['operations'], effect:'order' },
  delivery:                 { roles:['operations'], effect:'order' },
  refund:                   { roles:['finance'], effect:'order' },
  confirm_refund:           { roles:['finance'], effect:'order' },
  finance_reconcile:        { roles:['finance'], effect:'order' },
  finance_cancel_reconcile: { roles:['finance'], effect:'order' },
  finance_refund:           { roles:['finance'], effect:'order' },
  delete_rejected:          { roles:['admin','operations'], effect:'order' },
};
