import { real, integer, sqliteTable, text, primaryKey, index } from "drizzle-orm/sqlite-core";
export const appState=sqliteTable("app_state",{id:integer("id").primaryKey(),payload:text("payload").notNull(),version:integer("version").notNull().default(1),updatedAt:text("updated_at").notNull(),updatedBy:text("updated_by").notNull()});
export const sessions=sqliteTable("sessions",{tokenHash:text("token_hash").primaryKey(),username:text("username").notNull(),role:text("role").notNull(),distributorId:text("distributor_id"),expiresAt:text("expires_at").notNull(),createdAt:text("created_at").notNull()});
export const auditEvents=sqliteTable("audit_events",{id:integer("id").primaryKey({autoIncrement:true}),occurredAt:text("occurred_at").notNull(),username:text("username").notNull(),role:text("role").notNull(),action:text("action").notNull(),objectId:text("object_id"),detail:text("detail").notNull().default("")});
export const loginAttempts=sqliteTable("login_attempts",{attemptKey:text("attempt_key").primaryKey(),failures:integer("failures").notNull().default(0),lockedUntil:text("locked_until"),updatedAt:text("updated_at").notNull()});
export const orderEvents=sqliteTable("order_events",{id:integer("id").primaryKey({autoIncrement:true}),orderNo:text("order_no").notNull(),action:text("action").notNull(),username:text("username").notNull(),role:text("role").notNull(),occurredAt:text("occurred_at").notNull(),beforeState:text("before_state").notNull(),afterState:text("after_state").notNull(),detail:text("detail").notNull().default("")});
export const orderGuaranteeEvents=sqliteTable("order_guarantee_events",{id:integer("id").primaryKey({autoIncrement:true}),orderNo:text("order_no").notNull(),distributor:text("distributor").notNull(),eventType:text("event_type").notNull(),source:text("source").notNull(),amountCents:integer("amount_cents").notNull(),username:text("username").notNull(),occurredAt:text("occurred_at").notNull(),note:text("note").notNull().default("")});

export const financialOrderRecords = sqliteTable('financial_order_records', {
  orderKey:text('order_key').primaryKey(),orderNo:text('order_no').notNull(),distributor:text('distributor').notNull(),
  sourceVersion:integer('source_version').notNull(),ruleVersion:integer('rule_version').notNull(),eligible:integer('eligible').notNull(),
  receivable:integer('receivable_cents').notNull(),settled:integer('settled_cents').notNull(),remaining:integer('remaining_cents').notNull(),
  productCost:integer('product_cost_cents').notNull(),logistics:integer('logistics_cents').notNull(),fees:integer('fee_cents').notNull(),
  profit:integer('profit_cents'),provenance:text('provenance').notNull(),updatedAt:text('updated_at').notNull(),
},table=>[index('idx_financial_orders_distributor').on(table.distributor,table.eligible)]);
export const financialRebuilds=sqliteTable('financial_rebuilds',{
  sourceVersion:integer('source_version').notNull(),ruleVersion:integer('rule_version').notNull(),distributor:text('distributor').notNull(),summary:text('summary').notNull(),createdAt:text('created_at').notNull(),
},table=>[primaryKey({columns:[table.sourceVersion,table.ruleVersion,table.distributor]})]);
export const inventorySourceRecords=sqliteTable('inventory_source_records',{
  recordKey:text('record_key').primaryKey(),orderNo:text('order_no').notNull(),recordType:text('record_type').notNull(),occurredAt:text('occurred_at').notNull(),detail:text('detail').notNull(),
},table=>[index('idx_inventory_source_order').on(table.orderNo,table.occurredAt)]);
export const customerCodEvents=sqliteTable('customer_cod_events',{
  eventId:text('event_id').primaryKey(),customerId:text('customer_id').notNull(),occurredAt:text('occurred_at').notNull(),username:text('username').notNull(),reason:text('reason').notNull(),detail:text('detail').notNull(),
},table=>[index('idx_customer_cod_events').on(table.customerId,table.occurredAt)]);

export const categoryFeeRules=sqliteTable('category_fee_rules',{
 category:text('category').primaryKey(),operation:real('operation').notNull(),logistics:real('logistics').notNull(),currency:text('currency').notNull().default('USD'),updatedAt:text('updated_at').notNull(),updatedBy:text('updated_by').notNull(),
});
export const categoryFeeEvents=sqliteTable('category_fee_events',{
 eventId:text('event_id').primaryKey(),category:text('category').notNull(),occurredAt:text('occurred_at').notNull(),username:text('username').notNull(),detail:text('detail').notNull(),
},table=>[index('idx_category_fee_events').on(table.category,table.occurredAt)]);

export const fxRateCache=sqliteTable('fx_rate_cache',{pair:text('pair').primaryKey(),payload:text('payload').notNull()});
export const orderFxLocks=sqliteTable('order_fx_locks',{orderKey:text('order_key').primaryKey(),orderNo:text('order_no').notNull(),distributor:text('distributor').notNull(),lockedAt:text('locked_at').notNull(),username:text('username').notNull(),snapshot:text('snapshot').notNull()});

export const quoteHistory=sqliteTable('quote_history',{
 seq:integer('seq').primaryKey({autoIncrement:true}),id:text('id').notNull().unique(),distributorId:text('distributor_id').notNull(),kind:text('kind').notNull(),title:text('title').notNull(),customer:text('customer').notNull(),quoteNumber:text('quote_number').notNull(),parentId:text('parent_id'),payload:text('payload').notNull(),createdAt:text('created_at').notNull(),createdBy:text('created_by').notNull(),
},table=>[index('idx_quote_history_owner_seq').on(table.distributorId,table.seq)]);
export const skuAttributes=sqliteTable('sku_attributes',{sku:text('sku').primaryKey(),specType:text('spec_type').notNull().default(''),classifications:text('classifications').notNull().default('[]'),updatedAt:text('updated_at').notNull(),updatedBy:text('updated_by').notNull()});

export const channelPrepaidCutover=sqliteTable('channel_prepaid_cutover',{
  id:integer('id').primaryKey(),startsAt:integer('starts_at').notNull(),
});
