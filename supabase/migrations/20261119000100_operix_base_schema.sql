-- =============================================================================
-- Operix base schema (portable): ops-hub's tables, generated from its Drizzle
-- migrations 0000-0036 by supabase/tools/generate-base-schema.mjs.
-- Runs on any PostgreSQL 15+ (Supabase included) after the portability shim.
-- Do not edit by hand; change the RBAC migration or add a new migration.
-- =============================================================================

-- Functions come before the tables they read (pg_dump order): validate bodies
-- when they are first called, not at creation. Transaction-local.
set local check_function_bodies = false;
--
-- PostgreSQL database dump
--

-- Dumped from database version 16.15
-- Dumped by pg_dump version 16.15

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

--
-- Name: bosta_connected_tenants(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bosta_connected_tenants() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT organization_id FROM public.bosta_connections WHERE active
$$;

--
-- Name: current_tenant_id(); Type: FUNCTION; Schema: public; Owner: -
--

--
-- Name: find_api_key_by_hash(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_api_key_by_hash(p_key_hash text) RETURNS TABLE(id uuid, organization_id uuid, name text, key_hash text, key_prefix text, scopes jsonb, ip_allowlist jsonb, created_by uuid, created_at timestamp with time zone, last_used_at timestamp with time zone, revoked_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  UPDATE public.api_keys
     SET last_used_at = now()
   WHERE key_hash = p_key_hash
     AND revoked_at IS NULL
  RETURNING
    api_keys.id,
    api_keys.organization_id,
    api_keys.name,
    api_keys.key_hash,
    api_keys.key_prefix,
    api_keys.scopes,
    api_keys.ip_allowlist,
    api_keys.created_by,
    api_keys.created_at,
    api_keys.last_used_at,
    api_keys.revoked_at;
$$;

--
-- Name: addresses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.addresses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    line1 text NOT NULL,
    line2 text,
    city text,
    governorate_code text,
    raw_governorate text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alerts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    kind text NOT NULL,
    severity text DEFAULT 'warning'::text NOT NULL,
    message text NOT NULL,
    triggered_at timestamp with time zone DEFAULT now() NOT NULL,
    acknowledged_at timestamp with time zone
);

--
-- Name: api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    key_hash text NOT NULL,
    key_prefix text NOT NULL,
    scopes jsonb NOT NULL,
    ip_allowlist jsonb,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone
);

--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint NOT NULL,
    organization_id uuid NOT NULL,
    actor_type text NOT NULL,
    actor_id text,
    action text NOT NULL,
    object_type text NOT NULL,
    object_id text,
    before jsonb,
    after jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_log_id_seq OWNED BY public.audit_log.id;

--
-- Name: automation_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.automation_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    automation_id uuid NOT NULL,
    status text DEFAULT 'ok'::text NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    ran_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: automations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.automations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    trigger_event text NOT NULL,
    conditions jsonb DEFAULT '{}'::jsonb NOT NULL,
    actions jsonb DEFAULT '[]'::jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: bin_stock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bin_stock (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    bin_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    quantity integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: bins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    location_id uuid NOT NULL,
    zone text,
    code text NOT NULL,
    capacity integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: bosta_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bosta_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    api_key text NOT NULL,
    webhook_secret text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    last_synced_at timestamp with time zone,
    last_sync_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: bundle_components; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bundle_components (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    bundle_product_id uuid NOT NULL,
    component_variant_id uuid NOT NULL,
    quantity integer NOT NULL,
    CONSTRAINT bundle_components_quantity_positive CHECK ((quantity > 0))
);

--
-- Name: carrier_scorecards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.carrier_scorecards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    carrier text NOT NULL,
    governorate_code text NOT NULL,
    service text DEFAULT 'standard'::text NOT NULL,
    period_start timestamp with time zone NOT NULL,
    period_end timestamp with time zone NOT NULL,
    on_time_rate integer DEFAULT 0 NOT NULL,
    first_attempt_rate integer DEFAULT 0 NOT NULL,
    exception_rate integer DEFAULT 0 NOT NULL,
    cost_per_shipment_minor integer DEFAULT 0 NOT NULL,
    claims integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    type text NOT NULL,
    name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    max_attachment_bytes integer DEFAULT 10485760 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    carrier text NOT NULL,
    shipment_id uuid,
    type text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    description text NOT NULL,
    evidence jsonb DEFAULT '[]'::jsonb NOT NULL,
    waived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone
);

--
-- Name: cod_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cod_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    task_id uuid NOT NULL,
    channel text NOT NULL,
    outcome text NOT NULL,
    response text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: cod_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cod_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    channel text DEFAULT 'whatsapp'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    outcome text,
    due_at timestamp with time zone NOT NULL,
    assigned_to uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone
);

--
-- Name: connectors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connectors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    last_success_at timestamp with time zone,
    last_error text,
    token_expires_at timestamp with time zone,
    error_count integer DEFAULT 0 NOT NULL,
    success_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: consents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    channel text NOT NULL,
    purpose text NOT NULL,
    granted boolean DEFAULT false NOT NULL,
    source text NOT NULL,
    granted_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    last_message_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: customer_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    merged_into_id uuid,
    tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    phone text NOT NULL,
    full_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    email text
);

--
-- Name: cycle_counts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cycle_counts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    location_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    classification text DEFAULT 'C'::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    expected_qty integer DEFAULT 0 NOT NULL,
    counted_qty integer,
    adjustment_id uuid,
    approved_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    counted_at timestamp with time zone
);

--
-- Name: dlq_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dlq_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    source text NOT NULL,
    payload jsonb NOT NULL,
    error text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'dead'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    replayed_at timestamp with time zone
);

--
-- Name: exceptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exceptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    reason_code text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    metadata jsonb,
    owner_id uuid,
    due_at timestamp with time zone NOT NULL,
    resolution text,
    overdue_notified_at timestamp with time zone
);

--
-- Name: kpi_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kpi_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    date text NOT NULL,
    metric text NOT NULL,
    value integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: landed_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.landed_costs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    po_id uuid NOT NULL,
    po_line_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    allocation_basis text DEFAULT 'value'::text NOT NULL,
    allocated_cost_minor integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    channel text NOT NULL,
    customer_id uuid,
    product_interest text,
    stage text DEFAULT 'new'::text NOT NULL,
    assignee_id uuid,
    order_id uuid,
    lost_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    type text NOT NULL,
    name text NOT NULL,
    code text,
    governorate_code text,
    address text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    capacity integer,
    CONSTRAINT locations_capacity_nonnegative CHECK (((capacity IS NULL) OR (capacity >= 0)))
);

--
-- Name: macros; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.macros (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    ar text NOT NULL,
    en text NOT NULL,
    variables jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    active boolean DEFAULT true NOT NULL
);

--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid,
    template_key text NOT NULL,
    channel text DEFAULT 'email'::text NOT NULL,
    recipient text NOT NULL,
    body text NOT NULL,
    sent_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: order_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    event_type text NOT NULL,
    from_status text,
    to_status text,
    note text,
    customer_visible boolean DEFAULT false NOT NULL,
    actor_type text,
    actor_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: order_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    sku text NOT NULL,
    quantity integer NOT NULL,
    unit_price_minor integer NOT NULL,
    currency text NOT NULL
);

--
-- Name: order_number_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_number_counters (
    organization_id uuid NOT NULL,
    next_number integer DEFAULT 1 NOT NULL
);

--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_number text NOT NULL,
    customer_id uuid NOT NULL,
    address_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    channel text DEFAULT 'manual'::text NOT NULL,
    external_order_id text,
    idempotency_key text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    idempotency_body_hash text,
    subtotal_minor integer DEFAULT 0 NOT NULL,
    discount_minor integer DEFAULT 0 NOT NULL,
    shipping_fee_minor integer DEFAULT 0 NOT NULL,
    tax_minor integer DEFAULT 0 NOT NULL,
    total_minor integer DEFAULT 0 NOT NULL
);

--
-- Name: outbox_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outbox_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL
);

--
-- Name: pack_errors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pack_errors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    detail text NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pack_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pack_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    packed_by uuid NOT NULL,
    packed_at timestamp with time zone DEFAULT now() NOT NULL,
    photo_url text NOT NULL,
    handed_over_at timestamp with time zone,
    sealed boolean DEFAULT true NOT NULL
);

--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    method text NOT NULL,
    amount_minor integer NOT NULL,
    currency text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pick_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pick_batches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pick_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pick_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    line_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    quantity integer NOT NULL,
    picked_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pick_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pick_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    order_id uuid NOT NULL,
    order_line_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    sku text NOT NULL,
    quantity integer NOT NULL,
    picked_quantity integer DEFAULT 0 NOT NULL,
    picked_by uuid,
    picked_at timestamp with time zone
);

--
-- Name: po_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.po_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    po_id uuid NOT NULL,
    event text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: po_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.po_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    po_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    quantity integer NOT NULL,
    unit_cost_minor integer DEFAULT 0 NOT NULL,
    received_qty integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: processed_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.processed_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    consumer text NOT NULL,
    event_id uuid NOT NULL,
    processed_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    kind text DEFAULT 'simple'::text NOT NULL,
    name_ar text NOT NULL,
    name_en text NOT NULL,
    description_ar text,
    description_en text,
    images jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    category text,
    brand text,
    tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_hazardous boolean DEFAULT false NOT NULL
);

--
-- Name: purchase_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchase_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    number text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    total_minor integer DEFAULT 0 NOT NULL,
    expected_at timestamp with time zone,
    created_by uuid,
    approved_by uuid,
    sent_at timestamp with time zone,
    acknowledged_at timestamp with time zone,
    closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: receipt_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipt_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    expected_qty integer,
    received_qty integer DEFAULT 0 NOT NULL,
    damaged_qty integer DEFAULT 0 NOT NULL,
    substitution_sku text,
    released_bin_id uuid,
    released_qty integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    po_id uuid,
    location_id uuid NOT NULL,
    status text DEFAULT 'received'::text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: refunds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refunds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    return_id uuid,
    amount_minor integer NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    status text DEFAULT 'pending_approval'::text NOT NULL,
    requested_by uuid,
    approved_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_at timestamp with time zone
);

--
-- Name: return_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.return_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    return_id uuid NOT NULL,
    order_line_id uuid NOT NULL,
    quantity integer NOT NULL,
    amount_minor integer DEFAULT 0 NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: returns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.returns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    status text DEFAULT 'requested'::text NOT NULL,
    reason_code text NOT NULL,
    disposition text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    exchange_variant_id uuid,
    exchange_quantity integer DEFAULT 0 NOT NULL,
    exchange_location_id uuid
);

--
-- Name: risk_scores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_scores (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    tier text NOT NULL,
    reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    points integer DEFAULT 0 NOT NULL
);

--
-- Name: segment_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.segment_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    segment_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.segments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    definition jsonb DEFAULT '{}'::jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: settlement_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settlement_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    file_hash text NOT NULL,
    carrier text NOT NULL,
    line_count integer DEFAULT 0 NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: settlement_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settlement_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    file_id uuid NOT NULL,
    tracking_number text NOT NULL,
    order_id uuid,
    amount_minor integer DEFAULT 0 NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    deduction_type text,
    deduction_minor integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shipment_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shipment_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    shipment_id uuid NOT NULL,
    carrier_status text NOT NULL,
    status text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    location text,
    description text,
    raw text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shipment_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shipment_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    shipment_id uuid,
    idempotency_key text NOT NULL,
    request_body text,
    response_body text,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shipments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shipments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    order_id uuid NOT NULL,
    sequence integer DEFAULT 1 NOT NULL,
    carrier text NOT NULL,
    carrier_shipment_id text,
    tracking_number text,
    status text DEFAULT 'label_created'::text NOT NULL,
    service_level text,
    label_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shopify_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopify_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    shop_domain text NOT NULL,
    webhook_secret text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    auth_type text,
    client_id text,
    client_secret text,
    admin_token text,
    token text,
    token_expires_at timestamp with time zone,
    token_scopes text,
    last_test_at timestamp with time zone,
    last_test_error text
);

--
-- Name: shopify_order_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopify_order_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    shopify_order_id text NOT NULL,
    shopify_order_name text,
    status text NOT NULL,
    error_code text,
    error_detail text,
    order_id uuid,
    payload jsonb NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shopify_product_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopify_product_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    product_id uuid NOT NULL,
    shopify_product_id text NOT NULL,
    shopify_updated_at timestamp with time zone,
    synced_at timestamp with time zone NOT NULL,
    shopify_hash text
);

--
-- Name: shopify_product_syncs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopify_product_syncs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    status text NOT NULL,
    fetched integer DEFAULT 0 NOT NULL,
    created_products integer DEFAULT 0 NOT NULL,
    updated_products integer DEFAULT 0 NOT NULL,
    created_variants integer DEFAULT 0 NOT NULL,
    updated_variants integer DEFAULT 0 NOT NULL,
    problems jsonb DEFAULT '[]'::jsonb NOT NULL,
    error text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: shopify_variant_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopify_variant_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    shopify_variant_id text NOT NULL,
    inventory_item_id text,
    synced_at timestamp with time zone NOT NULL
);

--
-- Name: stock_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_balances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    location_id uuid NOT NULL,
    bucket text NOT NULL,
    quantity integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: stock_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_movements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    location_id uuid,
    bucket text DEFAULT 'on_hand'::text NOT NULL,
    delta integer NOT NULL,
    reason text NOT NULL,
    reference text,
    actor_type text,
    actor_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: stock_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_reservations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    location_id uuid NOT NULL,
    quantity integer NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    order_id uuid
);

--
-- Name: supplier_scorecards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.supplier_scorecards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    period_start timestamp with time zone NOT NULL,
    period_end timestamp with time zone NOT NULL,
    ack_time_hours integer DEFAULT 0 NOT NULL,
    otif_rate integer DEFAULT 0 NOT NULL,
    fill_rate integer DEFAULT 0 NOT NULL,
    damage_rate integer DEFAULT 0 NOT NULL,
    cost_variance_minor integer DEFAULT 0 NOT NULL,
    claim_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: supplier_skus; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.supplier_skus (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    supplier_sku text NOT NULL,
    pack_size integer DEFAULT 1 NOT NULL,
    is_backup boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: suppliers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.suppliers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    contact_name text,
    contact_email text,
    contact_phone text,
    lead_time_days integer DEFAULT 0 NOT NULL,
    actual_lead_time_days integer DEFAULT 0 NOT NULL,
    moq integer DEFAULT 1 NOT NULL,
    payment_terms_days integer DEFAULT 0 NOT NULL,
    documents_checklist jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_backup boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: tenant_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    key text NOT NULL,
    value jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    allow_negative_stock boolean DEFAULT false NOT NULL,
    timezone text DEFAULT 'Africa/Cairo'::text NOT NULL,
    default_currency text DEFAULT 'EGP'::text NOT NULL,
    country_code text DEFAULT 'EG'::text NOT NULL
);

--
-- Name: ticket_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    ticket_id uuid NOT NULL,
    channel text DEFAULT 'internal'::text NOT NULL,
    direction text DEFAULT 'inbound'::text NOT NULL,
    body text NOT NULL,
    internal boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    customer_id uuid,
    order_id uuid,
    shipment_id uuid,
    type text DEFAULT 'general'::text NOT NULL,
    priority text DEFAULT 'normal'::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    owner_id uuid,
    sla_due_at timestamp with time zone NOT NULL,
    escalated boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone
);

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    full_name text,
    password_hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: variants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.variants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    product_id uuid NOT NULL,
    sku text NOT NULL,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    images jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    barcode text,
    weight_grams integer,
    dimensions jsonb DEFAULT '{}'::jsonb NOT NULL,
    price_minor integer,
    currency text DEFAULT 'EGP'::text NOT NULL,
    CONSTRAINT variants_price_nonnegative CHECK (((price_minor IS NULL) OR (price_minor >= 0))),
    CONSTRAINT variants_weight_nonnegative CHECK (((weight_grams IS NULL) OR (weight_grams >= 0)))
);

--
-- Name: webhook_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    subscription_id uuid NOT NULL,
    event_type text NOT NULL,
    event_id text NOT NULL,
    payload text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    response_status integer,
    response_body text,
    error text,
    next_attempt_at timestamp with time zone,
    delivered_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: webhook_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    events text NOT NULL,
    secret text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log ALTER COLUMN id SET DEFAULT nextval('public.audit_log_id_seq'::regclass);

--
-- Name: addresses addresses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.addresses
    ADD CONSTRAINT addresses_pkey PRIMARY KEY (id);

--
-- Name: alerts alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alerts
    ADD CONSTRAINT alerts_pkey PRIMARY KEY (id);

--
-- Name: api_keys api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);

--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);

--
-- Name: automation_runs automation_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.automation_runs
    ADD CONSTRAINT automation_runs_pkey PRIMARY KEY (id);

--
-- Name: automations automations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.automations
    ADD CONSTRAINT automations_pkey PRIMARY KEY (id);

--
-- Name: bin_stock bin_stock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bin_stock
    ADD CONSTRAINT bin_stock_pkey PRIMARY KEY (id);

--
-- Name: bins bins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bins
    ADD CONSTRAINT bins_pkey PRIMARY KEY (id);

--
-- Name: bosta_connections bosta_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bosta_connections
    ADD CONSTRAINT bosta_connections_pkey PRIMARY KEY (id);

--
-- Name: bundle_components bundle_components_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bundle_components
    ADD CONSTRAINT bundle_components_pkey PRIMARY KEY (id);

--
-- Name: carrier_scorecards carrier_scorecards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.carrier_scorecards
    ADD CONSTRAINT carrier_scorecards_pkey PRIMARY KEY (id);

--
-- Name: channels channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channels
    ADD CONSTRAINT channels_pkey PRIMARY KEY (id);

--
-- Name: claims claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_pkey PRIMARY KEY (id);

--
-- Name: cod_attempts cod_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_attempts
    ADD CONSTRAINT cod_attempts_pkey PRIMARY KEY (id);

--
-- Name: cod_tasks cod_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_tasks
    ADD CONSTRAINT cod_tasks_pkey PRIMARY KEY (id);

--
-- Name: connectors connectors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connectors
    ADD CONSTRAINT connectors_pkey PRIMARY KEY (id);

--
-- Name: consents consents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consents
    ADD CONSTRAINT consents_pkey PRIMARY KEY (id);

--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);

--
-- Name: customer_profiles customer_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles
    ADD CONSTRAINT customer_profiles_pkey PRIMARY KEY (id);

--
-- Name: customers customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);

--
-- Name: cycle_counts cycle_counts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cycle_counts
    ADD CONSTRAINT cycle_counts_pkey PRIMARY KEY (id);

--
-- Name: dlq_entries dlq_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dlq_entries
    ADD CONSTRAINT dlq_entries_pkey PRIMARY KEY (id);

--
-- Name: exceptions exceptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exceptions
    ADD CONSTRAINT exceptions_pkey PRIMARY KEY (id);

--
-- Name: kpi_snapshots kpi_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kpi_snapshots
    ADD CONSTRAINT kpi_snapshots_pkey PRIMARY KEY (id);

--
-- Name: landed_costs landed_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.landed_costs
    ADD CONSTRAINT landed_costs_pkey PRIMARY KEY (id);

--
-- Name: leads leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (id);

--
-- Name: locations locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);

--
-- Name: macros macros_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.macros
    ADD CONSTRAINT macros_pkey PRIMARY KEY (id);

--
-- Name: memberships memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_pkey PRIMARY KEY (id);

--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

--
-- Name: order_events order_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_events
    ADD CONSTRAINT order_events_pkey PRIMARY KEY (id);

--
-- Name: order_lines order_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_lines
    ADD CONSTRAINT order_lines_pkey PRIMARY KEY (id);

--
-- Name: order_number_counters order_number_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_number_counters
    ADD CONSTRAINT order_number_counters_pkey PRIMARY KEY (organization_id);

--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

--
-- Name: outbox_events outbox_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_pkey PRIMARY KEY (id);

--
-- Name: pack_errors pack_errors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pack_errors
    ADD CONSTRAINT pack_errors_pkey PRIMARY KEY (id);

--
-- Name: pack_records pack_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pack_records
    ADD CONSTRAINT pack_records_pkey PRIMARY KEY (id);

--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);

--
-- Name: pick_batches pick_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_batches
    ADD CONSTRAINT pick_batches_pkey PRIMARY KEY (id);

--
-- Name: pick_events pick_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_events
    ADD CONSTRAINT pick_events_pkey PRIMARY KEY (id);

--
-- Name: pick_lines pick_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_lines
    ADD CONSTRAINT pick_lines_pkey PRIMARY KEY (id);

--
-- Name: po_events po_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_events
    ADD CONSTRAINT po_events_pkey PRIMARY KEY (id);

--
-- Name: po_lines po_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_lines
    ADD CONSTRAINT po_lines_pkey PRIMARY KEY (id);

--
-- Name: processed_events processed_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processed_events
    ADD CONSTRAINT processed_events_pkey PRIMARY KEY (id);

--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);

--
-- Name: purchase_orders purchase_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_orders
    ADD CONSTRAINT purchase_orders_pkey PRIMARY KEY (id);

--
-- Name: receipt_lines receipt_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_lines
    ADD CONSTRAINT receipt_lines_pkey PRIMARY KEY (id);

--
-- Name: receipts receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_pkey PRIMARY KEY (id);

--
-- Name: refunds refunds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_pkey PRIMARY KEY (id);

--
-- Name: return_lines return_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.return_lines
    ADD CONSTRAINT return_lines_pkey PRIMARY KEY (id);

--
-- Name: returns returns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.returns
    ADD CONSTRAINT returns_pkey PRIMARY KEY (id);

--
-- Name: risk_scores risk_scores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scores
    ADD CONSTRAINT risk_scores_pkey PRIMARY KEY (id);

--
-- Name: segment_members segment_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segment_members
    ADD CONSTRAINT segment_members_pkey PRIMARY KEY (id);

--
-- Name: segments segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_pkey PRIMARY KEY (id);

--
-- Name: settlement_files settlement_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settlement_files
    ADD CONSTRAINT settlement_files_pkey PRIMARY KEY (id);

--
-- Name: settlement_lines settlement_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settlement_lines
    ADD CONSTRAINT settlement_lines_pkey PRIMARY KEY (id);

--
-- Name: shipment_events shipment_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_events
    ADD CONSTRAINT shipment_events_pkey PRIMARY KEY (id);

--
-- Name: shipment_requests shipment_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_requests
    ADD CONSTRAINT shipment_requests_pkey PRIMARY KEY (id);

--
-- Name: shipments shipments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipments
    ADD CONSTRAINT shipments_pkey PRIMARY KEY (id);

--
-- Name: shopify_connections shopify_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_connections
    ADD CONSTRAINT shopify_connections_pkey PRIMARY KEY (id);

--
-- Name: shopify_order_imports shopify_order_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_order_imports
    ADD CONSTRAINT shopify_order_imports_pkey PRIMARY KEY (id);

--
-- Name: shopify_product_links shopify_product_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_product_links
    ADD CONSTRAINT shopify_product_links_pkey PRIMARY KEY (id);

--
-- Name: shopify_product_syncs shopify_product_syncs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_product_syncs
    ADD CONSTRAINT shopify_product_syncs_pkey PRIMARY KEY (id);

--
-- Name: shopify_variant_links shopify_variant_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_variant_links
    ADD CONSTRAINT shopify_variant_links_pkey PRIMARY KEY (id);

--
-- Name: stock_balances stock_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_balances
    ADD CONSTRAINT stock_balances_pkey PRIMARY KEY (id);

--
-- Name: stock_movements stock_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_pkey PRIMARY KEY (id);

--
-- Name: stock_reservations stock_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_reservations
    ADD CONSTRAINT stock_reservations_pkey PRIMARY KEY (id);

--
-- Name: supplier_scorecards supplier_scorecards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_scorecards
    ADD CONSTRAINT supplier_scorecards_pkey PRIMARY KEY (id);

--
-- Name: supplier_skus supplier_skus_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_skus
    ADD CONSTRAINT supplier_skus_pkey PRIMARY KEY (id);

--
-- Name: suppliers suppliers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_pkey PRIMARY KEY (id);

--
-- Name: tenant_settings tenant_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_settings
    ADD CONSTRAINT tenant_settings_pkey PRIMARY KEY (id);

--
-- Name: tenants tenants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT tenants_pkey PRIMARY KEY (id);

--
-- Name: tenants tenants_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT tenants_slug_unique UNIQUE (slug);

--
-- Name: ticket_messages ticket_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_messages
    ADD CONSTRAINT ticket_messages_pkey PRIMARY KEY (id);

--
-- Name: tickets tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_pkey PRIMARY KEY (id);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: variants variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variants
    ADD CONSTRAINT variants_pkey PRIMARY KEY (id);

--
-- Name: webhook_deliveries webhook_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_pkey PRIMARY KEY (id);

--
-- Name: webhook_subscriptions webhook_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_subscriptions
    ADD CONSTRAINT webhook_subscriptions_pkey PRIMARY KEY (id);

--
-- Name: addresses_tenant_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX addresses_tenant_customer_idx ON public.addresses USING btree (organization_id, customer_id);

--
-- Name: alerts_tenant_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX alerts_tenant_kind_idx ON public.alerts USING btree (organization_id, kind);

--
-- Name: api_keys_key_hash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX api_keys_key_hash_key ON public.api_keys USING btree (key_hash);

--
-- Name: api_keys_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_keys_tenant_created_idx ON public.api_keys USING btree (organization_id, created_at);

--
-- Name: audit_log_object_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_object_idx ON public.audit_log USING btree (object_type, object_id);

--
-- Name: audit_log_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_tenant_created_idx ON public.audit_log USING btree (organization_id, created_at);

--
-- Name: automation_runs_tenant_automation_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX automation_runs_tenant_automation_idx ON public.automation_runs USING btree (organization_id, automation_id);

--
-- Name: automations_tenant_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX automations_tenant_key_key ON public.automations USING btree (organization_id, key);

--
-- Name: bin_stock_tenant_bin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bin_stock_tenant_bin_idx ON public.bin_stock USING btree (organization_id, bin_id);

--
-- Name: bin_stock_tenant_bin_variant_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bin_stock_tenant_bin_variant_key ON public.bin_stock USING btree (organization_id, bin_id, variant_id);

--
-- Name: bins_location_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bins_location_code_key ON public.bins USING btree (location_id, code);

--
-- Name: bins_tenant_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bins_tenant_location_idx ON public.bins USING btree (organization_id, location_id);

--
-- Name: bosta_connections_tenant_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bosta_connections_tenant_uq ON public.bosta_connections USING btree (organization_id);

--
-- Name: bundle_components_bundle_variant_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bundle_components_bundle_variant_key ON public.bundle_components USING btree (bundle_product_id, component_variant_id);

--
-- Name: bundle_components_tenant_bundle_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bundle_components_tenant_bundle_idx ON public.bundle_components USING btree (organization_id, bundle_product_id);

--
-- Name: carrier_scorecards_tenant_carrier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX carrier_scorecards_tenant_carrier_idx ON public.carrier_scorecards USING btree (organization_id, carrier);

--
-- Name: channels_tenant_type_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX channels_tenant_type_name_key ON public.channels USING btree (organization_id, type, name);

--
-- Name: claims_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_tenant_status_idx ON public.claims USING btree (organization_id, status);

--
-- Name: cod_attempts_tenant_task_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cod_attempts_tenant_task_idx ON public.cod_attempts USING btree (organization_id, task_id);

--
-- Name: cod_tasks_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cod_tasks_tenant_created_idx ON public.cod_tasks USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: cod_tasks_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cod_tasks_tenant_order_idx ON public.cod_tasks USING btree (organization_id, order_id);

--
-- Name: cod_tasks_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cod_tasks_tenant_status_idx ON public.cod_tasks USING btree (organization_id, status);

--
-- Name: connectors_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX connectors_tenant_idx ON public.connectors USING btree (organization_id, name);

--
-- Name: consents_tenant_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX consents_tenant_customer_idx ON public.consents USING btree (organization_id, customer_id);

--
-- Name: conversations_tenant_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conversations_tenant_customer_idx ON public.conversations USING btree (organization_id, customer_id);

--
-- Name: customer_profiles_tenant_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_profiles_tenant_customer_idx ON public.customer_profiles USING btree (organization_id, customer_id);

--
-- Name: customers_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_tenant_created_idx ON public.customers USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: customers_tenant_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX customers_tenant_email_key ON public.customers USING btree (organization_id, lower(email)) WHERE (email IS NOT NULL);

--
-- Name: customers_tenant_phone_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX customers_tenant_phone_key ON public.customers USING btree (organization_id, phone);

--
-- Name: cycle_counts_tenant_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cycle_counts_tenant_location_idx ON public.cycle_counts USING btree (organization_id, location_id);

--
-- Name: cycle_counts_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cycle_counts_tenant_status_idx ON public.cycle_counts USING btree (organization_id, status);

--
-- Name: dlq_entries_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dlq_entries_tenant_created_idx ON public.dlq_entries USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: dlq_entries_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dlq_entries_tenant_status_idx ON public.dlq_entries USING btree (organization_id, status);

--
-- Name: exceptions_tenant_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exceptions_tenant_due_idx ON public.exceptions USING btree (organization_id, status, due_at);

--
-- Name: exceptions_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exceptions_tenant_order_idx ON public.exceptions USING btree (organization_id, order_id);

--
-- Name: exceptions_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exceptions_tenant_status_idx ON public.exceptions USING btree (organization_id, status);

--
-- Name: kpi_snapshots_tenant_date_metric_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX kpi_snapshots_tenant_date_metric_key ON public.kpi_snapshots USING btree (organization_id, date, metric);

--
-- Name: landed_costs_tenant_po_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX landed_costs_tenant_po_idx ON public.landed_costs USING btree (organization_id, po_id);

--
-- Name: leads_tenant_assignee_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_tenant_assignee_idx ON public.leads USING btree (organization_id, assignee_id);

--
-- Name: leads_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_tenant_created_idx ON public.leads USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: leads_tenant_stage_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_tenant_stage_idx ON public.leads USING btree (organization_id, stage);

--
-- Name: locations_tenant_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX locations_tenant_code_key ON public.locations USING btree (organization_id, code);

--
-- Name: locations_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX locations_tenant_created_idx ON public.locations USING btree (organization_id, created_at);

--
-- Name: macros_tenant_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX macros_tenant_key_key ON public.macros USING btree (organization_id, key);

--
-- Name: memberships_tenant_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX memberships_tenant_user_idx ON public.memberships USING btree (organization_id, user_id);

--
-- Name: memberships_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX memberships_user_idx ON public.memberships USING btree (user_id);

--
-- Name: notifications_tenant_order_template_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX notifications_tenant_order_template_key ON public.notifications USING btree (organization_id, order_id, template_key);

--
-- Name: order_events_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_tenant_order_idx ON public.order_events USING btree (organization_id, order_id, created_at);

--
-- Name: order_lines_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_lines_tenant_order_idx ON public.order_lines USING btree (organization_id, order_id);

--
-- Name: orders_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_tenant_created_idx ON public.orders USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: orders_tenant_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_tenant_customer_idx ON public.orders USING btree (organization_id, customer_id);

--
-- Name: orders_tenant_idempotency_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_tenant_idempotency_key_key ON public.orders USING btree (organization_id, idempotency_key);

--
-- Name: orders_tenant_order_number_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_tenant_order_number_key ON public.orders USING btree (organization_id, order_number);

--
-- Name: orders_tenant_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_tenant_status_created_idx ON public.orders USING btree (organization_id, status, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: orders_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_tenant_status_idx ON public.orders USING btree (organization_id, status);

--
-- Name: outbox_events_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX outbox_events_tenant_idx ON public.outbox_events USING btree (organization_id, created_at);

--
-- Name: outbox_events_unpublished_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX outbox_events_unpublished_idx ON public.outbox_events USING btree (published_at, created_at);

--
-- Name: pack_errors_tenant_worker_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pack_errors_tenant_worker_idx ON public.pack_errors USING btree (organization_id, worker_id);

--
-- Name: pack_records_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pack_records_tenant_order_idx ON public.pack_records USING btree (organization_id, order_id);

--
-- Name: pack_records_tenant_packer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pack_records_tenant_packer_idx ON public.pack_records USING btree (organization_id, packed_by);

--
-- Name: payments_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payments_tenant_order_idx ON public.payments USING btree (organization_id, order_id);

--
-- Name: pick_batches_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pick_batches_tenant_status_idx ON public.pick_batches USING btree (organization_id, status);

--
-- Name: pick_events_tenant_worker_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pick_events_tenant_worker_idx ON public.pick_events USING btree (organization_id, worker_id, picked_at);

--
-- Name: pick_lines_tenant_batch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pick_lines_tenant_batch_idx ON public.pick_lines USING btree (organization_id, batch_id);

--
-- Name: po_events_tenant_po_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX po_events_tenant_po_idx ON public.po_events USING btree (organization_id, po_id);

--
-- Name: po_lines_tenant_po_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX po_lines_tenant_po_idx ON public.po_lines USING btree (organization_id, po_id);

--
-- Name: processed_events_consumer_event_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX processed_events_consumer_event_key ON public.processed_events USING btree (consumer, event_id);

--
-- Name: products_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_tenant_created_idx ON public.products USING btree (organization_id, created_at);

--
-- Name: products_tenant_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_tenant_kind_idx ON public.products USING btree (organization_id, kind);

--
-- Name: purchase_orders_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_orders_tenant_created_idx ON public.purchase_orders USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: purchase_orders_tenant_number_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX purchase_orders_tenant_number_key ON public.purchase_orders USING btree (organization_id, number);

--
-- Name: purchase_orders_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_orders_tenant_status_idx ON public.purchase_orders USING btree (organization_id, status);

--
-- Name: receipt_lines_tenant_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_lines_tenant_receipt_idx ON public.receipt_lines USING btree (organization_id, receipt_id);

--
-- Name: receipts_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_tenant_created_idx ON public.receipts USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: receipts_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_tenant_status_idx ON public.receipts USING btree (organization_id, status);

--
-- Name: refunds_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_tenant_order_idx ON public.refunds USING btree (organization_id, order_id);

--
-- Name: refunds_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_tenant_status_idx ON public.refunds USING btree (organization_id, status);

--
-- Name: return_lines_tenant_return_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX return_lines_tenant_return_idx ON public.return_lines USING btree (organization_id, return_id);

--
-- Name: returns_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX returns_tenant_created_idx ON public.returns USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: returns_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX returns_tenant_order_idx ON public.returns USING btree (organization_id, order_id);

--
-- Name: returns_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX returns_tenant_status_idx ON public.returns USING btree (organization_id, status);

--
-- Name: risk_scores_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_scores_tenant_order_idx ON public.risk_scores USING btree (organization_id, order_id);

--
-- Name: segment_members_tenant_segment_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX segment_members_tenant_segment_idx ON public.segment_members USING btree (organization_id, segment_id);

--
-- Name: segments_tenant_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX segments_tenant_key_key ON public.segments USING btree (organization_id, key);

--
-- Name: settlement_files_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX settlement_files_tenant_idx ON public.settlement_files USING btree (organization_id, organization_id);

--
-- Name: settlement_lines_tenant_file_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX settlement_lines_tenant_file_idx ON public.settlement_lines USING btree (organization_id, file_id);

--
-- Name: shipment_events_tenant_shipment_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shipment_events_tenant_shipment_idx ON public.shipment_events USING btree (organization_id, shipment_id, occurred_at);

--
-- Name: shipment_requests_tenant_shipment_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shipment_requests_tenant_shipment_idx ON public.shipment_requests USING btree (organization_id, shipment_id);

--
-- Name: shipments_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shipments_tenant_created_idx ON public.shipments USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: shipments_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shipments_tenant_order_idx ON public.shipments USING btree (organization_id, order_id);

--
-- Name: shipments_tenant_order_sequence_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shipments_tenant_order_sequence_key ON public.shipments USING btree (organization_id, order_id, sequence);

--
-- Name: shipments_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shipments_tenant_status_idx ON public.shipments USING btree (organization_id, status);

--
-- Name: shopify_connections_tenant_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_connections_tenant_uq ON public.shopify_connections USING btree (organization_id);

--
-- Name: shopify_order_imports_order_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_order_imports_order_uq ON public.shopify_order_imports USING btree (organization_id, shopify_order_id);

--
-- Name: shopify_order_imports_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shopify_order_imports_status_idx ON public.shopify_order_imports USING btree (organization_id, status);

--
-- Name: shopify_product_links_product_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_product_links_product_uq ON public.shopify_product_links USING btree (organization_id, product_id);

--
-- Name: shopify_product_links_shopify_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_product_links_shopify_uq ON public.shopify_product_links USING btree (organization_id, shopify_product_id);

--
-- Name: shopify_product_syncs_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shopify_product_syncs_tenant_idx ON public.shopify_product_syncs USING btree (organization_id, started_at);

--
-- Name: shopify_variant_links_shopify_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_variant_links_shopify_uq ON public.shopify_variant_links USING btree (organization_id, shopify_variant_id);

--
-- Name: shopify_variant_links_variant_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shopify_variant_links_variant_uq ON public.shopify_variant_links USING btree (organization_id, variant_id);

--
-- Name: stock_balances_tenant_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_balances_tenant_variant_idx ON public.stock_balances USING btree (organization_id, variant_id);

--
-- Name: stock_balances_variant_location_bucket_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX stock_balances_variant_location_bucket_key ON public.stock_balances USING btree (variant_id, location_id, bucket);

--
-- Name: stock_movements_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_tenant_created_idx ON public.stock_movements USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: stock_movements_tenant_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_tenant_location_idx ON public.stock_movements USING btree (organization_id, location_id);

--
-- Name: stock_movements_tenant_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_movements_tenant_variant_idx ON public.stock_movements USING btree (organization_id, variant_id);

--
-- Name: stock_reservations_tenant_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_reservations_tenant_order_idx ON public.stock_reservations USING btree (organization_id, order_id) WHERE (order_id IS NOT NULL);

--
-- Name: stock_reservations_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_reservations_tenant_status_idx ON public.stock_reservations USING btree (organization_id, status, expires_at);

--
-- Name: stock_reservations_tenant_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_reservations_tenant_variant_idx ON public.stock_reservations USING btree (organization_id, variant_id, location_id);

--
-- Name: supplier_scorecards_tenant_supplier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX supplier_scorecards_tenant_supplier_idx ON public.supplier_scorecards USING btree (organization_id, supplier_id);

--
-- Name: supplier_skus_tenant_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX supplier_skus_tenant_variant_idx ON public.supplier_skus USING btree (organization_id, variant_id);

--
-- Name: suppliers_tenant_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX suppliers_tenant_name_key ON public.suppliers USING btree (organization_id, name);

--
-- Name: tenant_settings_tenant_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tenant_settings_tenant_key_key ON public.tenant_settings USING btree (organization_id, key);

--
-- Name: ticket_messages_tenant_ticket_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_messages_tenant_ticket_idx ON public.ticket_messages USING btree (organization_id, ticket_id);

--
-- Name: tickets_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_tenant_created_idx ON public.tickets USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: tickets_tenant_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_tenant_priority_idx ON public.tickets USING btree (organization_id, priority);

--
-- Name: tickets_tenant_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_tenant_status_idx ON public.tickets USING btree (organization_id, status);

--
-- Name: users_email_lower_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_key ON public.users USING btree (lower(email));

--
-- Name: variants_tenant_barcode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX variants_tenant_barcode_key ON public.variants USING btree (organization_id, barcode) WHERE (barcode IS NOT NULL);

--
-- Name: variants_tenant_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX variants_tenant_product_idx ON public.variants USING btree (organization_id, product_id);

--
-- Name: variants_tenant_sku_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX variants_tenant_sku_key ON public.variants USING btree (organization_id, sku);

--
-- Name: webhook_deliveries_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_deliveries_status_idx ON public.webhook_deliveries USING btree (organization_id, status);

--
-- Name: webhook_deliveries_subscription_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_deliveries_subscription_idx ON public.webhook_deliveries USING btree (organization_id, subscription_id);

--
-- Name: webhook_deliveries_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_deliveries_tenant_created_idx ON public.webhook_deliveries USING btree (organization_id, created_at DESC NULLS LAST, id DESC NULLS LAST);

--
-- Name: webhook_deliveries_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_deliveries_tenant_idx ON public.webhook_deliveries USING btree (organization_id);

--
-- Name: webhook_subscriptions_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_subscriptions_tenant_idx ON public.webhook_subscriptions USING btree (organization_id);

--
-- Name: addresses addresses_customer_id_customers_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.addresses
    ADD CONSTRAINT addresses_customer_id_customers_id_fk FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;

--
-- Name: addresses addresses_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.addresses
    ADD CONSTRAINT addresses_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: alerts alerts_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alerts
    ADD CONSTRAINT alerts_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: api_keys api_keys_created_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: api_keys api_keys_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: automation_runs automation_runs_automation_id_automations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.automation_runs
    ADD CONSTRAINT automation_runs_automation_id_automations_id_fk FOREIGN KEY (automation_id) REFERENCES public.automations(id) ON DELETE CASCADE;

--
-- Name: automation_runs automation_runs_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.automation_runs
    ADD CONSTRAINT automation_runs_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: automations automations_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.automations
    ADD CONSTRAINT automations_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: bin_stock bin_stock_bin_id_bins_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bin_stock
    ADD CONSTRAINT bin_stock_bin_id_bins_id_fk FOREIGN KEY (bin_id) REFERENCES public.bins(id) ON DELETE CASCADE;

--
-- Name: bin_stock bin_stock_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bin_stock
    ADD CONSTRAINT bin_stock_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: bin_stock bin_stock_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bin_stock
    ADD CONSTRAINT bin_stock_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: bins bins_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bins
    ADD CONSTRAINT bins_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE CASCADE;

--
-- Name: bins bins_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bins
    ADD CONSTRAINT bins_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: bosta_connections bosta_connections_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bosta_connections
    ADD CONSTRAINT bosta_connections_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: bundle_components bundle_components_bundle_product_id_products_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bundle_components
    ADD CONSTRAINT bundle_components_bundle_product_id_products_id_fk FOREIGN KEY (bundle_product_id) REFERENCES public.products(id) ON DELETE CASCADE;

--
-- Name: bundle_components bundle_components_component_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bundle_components
    ADD CONSTRAINT bundle_components_component_variant_id_variants_id_fk FOREIGN KEY (component_variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: bundle_components bundle_components_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bundle_components
    ADD CONSTRAINT bundle_components_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: carrier_scorecards carrier_scorecards_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.carrier_scorecards
    ADD CONSTRAINT carrier_scorecards_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: channels channels_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channels
    ADD CONSTRAINT channels_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: claims claims_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: cod_attempts cod_attempts_task_id_cod_tasks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_attempts
    ADD CONSTRAINT cod_attempts_task_id_cod_tasks_id_fk FOREIGN KEY (task_id) REFERENCES public.cod_tasks(id) ON DELETE CASCADE;

--
-- Name: cod_attempts cod_attempts_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_attempts
    ADD CONSTRAINT cod_attempts_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: cod_tasks cod_tasks_assigned_to_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_tasks
    ADD CONSTRAINT cod_tasks_assigned_to_users_id_fk FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: cod_tasks cod_tasks_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cod_tasks
    ADD CONSTRAINT cod_tasks_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: connectors connectors_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connectors
    ADD CONSTRAINT connectors_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: consents consents_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consents
    ADD CONSTRAINT consents_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: conversations conversations_channel_id_channels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_id_channels_id_fk FOREIGN KEY (channel_id) REFERENCES public.channels(id) ON DELETE CASCADE;

--
-- Name: conversations conversations_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: customer_profiles customer_profiles_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles
    ADD CONSTRAINT customer_profiles_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: customers customers_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: cycle_counts cycle_counts_approved_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cycle_counts
    ADD CONSTRAINT cycle_counts_approved_by_users_id_fk FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: cycle_counts cycle_counts_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cycle_counts
    ADD CONSTRAINT cycle_counts_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE RESTRICT;

--
-- Name: cycle_counts cycle_counts_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cycle_counts
    ADD CONSTRAINT cycle_counts_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: cycle_counts cycle_counts_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cycle_counts
    ADD CONSTRAINT cycle_counts_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: dlq_entries dlq_entries_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dlq_entries
    ADD CONSTRAINT dlq_entries_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: exceptions exceptions_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exceptions
    ADD CONSTRAINT exceptions_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: exceptions exceptions_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exceptions
    ADD CONSTRAINT exceptions_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: exceptions exceptions_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exceptions
    ADD CONSTRAINT exceptions_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: kpi_snapshots kpi_snapshots_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kpi_snapshots
    ADD CONSTRAINT kpi_snapshots_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: landed_costs landed_costs_po_id_purchase_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.landed_costs
    ADD CONSTRAINT landed_costs_po_id_purchase_orders_id_fk FOREIGN KEY (po_id) REFERENCES public.purchase_orders(id) ON DELETE CASCADE;

--
-- Name: landed_costs landed_costs_po_line_id_po_lines_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.landed_costs
    ADD CONSTRAINT landed_costs_po_line_id_po_lines_id_fk FOREIGN KEY (po_line_id) REFERENCES public.po_lines(id) ON DELETE CASCADE;

--
-- Name: landed_costs landed_costs_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.landed_costs
    ADD CONSTRAINT landed_costs_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: landed_costs landed_costs_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.landed_costs
    ADD CONSTRAINT landed_costs_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: leads leads_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: locations locations_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: macros macros_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.macros
    ADD CONSTRAINT macros_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: memberships memberships_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: memberships memberships_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: notifications notifications_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: order_events order_events_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_events
    ADD CONSTRAINT order_events_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: order_events order_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_events
    ADD CONSTRAINT order_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: order_lines order_lines_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_lines
    ADD CONSTRAINT order_lines_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: order_lines order_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_lines
    ADD CONSTRAINT order_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: order_lines order_lines_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_lines
    ADD CONSTRAINT order_lines_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: order_number_counters order_number_counters_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_number_counters
    ADD CONSTRAINT order_number_counters_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: orders orders_address_id_addresses_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_address_id_addresses_id_fk FOREIGN KEY (address_id) REFERENCES public.addresses(id) ON DELETE RESTRICT;

--
-- Name: orders orders_customer_id_customers_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_customer_id_customers_id_fk FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE RESTRICT;

--
-- Name: orders orders_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: outbox_events outbox_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: pack_errors pack_errors_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pack_errors
    ADD CONSTRAINT pack_errors_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: pack_records pack_records_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pack_records
    ADD CONSTRAINT pack_records_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: payments payments_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: payments payments_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: pick_batches pick_batches_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_batches
    ADD CONSTRAINT pick_batches_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: pick_events pick_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_events
    ADD CONSTRAINT pick_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: pick_lines pick_lines_batch_id_pick_batches_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_lines
    ADD CONSTRAINT pick_lines_batch_id_pick_batches_id_fk FOREIGN KEY (batch_id) REFERENCES public.pick_batches(id) ON DELETE CASCADE;

--
-- Name: pick_lines pick_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pick_lines
    ADD CONSTRAINT pick_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: po_events po_events_po_id_purchase_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_events
    ADD CONSTRAINT po_events_po_id_purchase_orders_id_fk FOREIGN KEY (po_id) REFERENCES public.purchase_orders(id) ON DELETE CASCADE;

--
-- Name: po_events po_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_events
    ADD CONSTRAINT po_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: po_lines po_lines_po_id_purchase_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_lines
    ADD CONSTRAINT po_lines_po_id_purchase_orders_id_fk FOREIGN KEY (po_id) REFERENCES public.purchase_orders(id) ON DELETE CASCADE;

--
-- Name: po_lines po_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_lines
    ADD CONSTRAINT po_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: po_lines po_lines_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.po_lines
    ADD CONSTRAINT po_lines_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: processed_events processed_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.processed_events
    ADD CONSTRAINT processed_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: products products_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: purchase_orders purchase_orders_approved_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_orders
    ADD CONSTRAINT purchase_orders_approved_by_users_id_fk FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: purchase_orders purchase_orders_created_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_orders
    ADD CONSTRAINT purchase_orders_created_by_users_id_fk FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: purchase_orders purchase_orders_supplier_id_suppliers_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_orders
    ADD CONSTRAINT purchase_orders_supplier_id_suppliers_id_fk FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON DELETE RESTRICT;

--
-- Name: purchase_orders purchase_orders_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_orders
    ADD CONSTRAINT purchase_orders_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: receipt_lines receipt_lines_receipt_id_receipts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_lines
    ADD CONSTRAINT receipt_lines_receipt_id_receipts_id_fk FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;

--
-- Name: receipt_lines receipt_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_lines
    ADD CONSTRAINT receipt_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: receipt_lines receipt_lines_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_lines
    ADD CONSTRAINT receipt_lines_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: receipts receipts_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE RESTRICT;

--
-- Name: receipts receipts_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: refunds refunds_approved_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_approved_by_users_id_fk FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: refunds refunds_requested_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_requested_by_users_id_fk FOREIGN KEY (requested_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: refunds refunds_return_id_returns_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_return_id_returns_id_fk FOREIGN KEY (return_id) REFERENCES public.returns(id) ON DELETE SET NULL;

--
-- Name: refunds refunds_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: return_lines return_lines_return_id_returns_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.return_lines
    ADD CONSTRAINT return_lines_return_id_returns_id_fk FOREIGN KEY (return_id) REFERENCES public.returns(id) ON DELETE CASCADE;

--
-- Name: return_lines return_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.return_lines
    ADD CONSTRAINT return_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: returns returns_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.returns
    ADD CONSTRAINT returns_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: risk_scores risk_scores_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scores
    ADD CONSTRAINT risk_scores_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: segment_members segment_members_segment_id_segments_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segment_members
    ADD CONSTRAINT segment_members_segment_id_segments_id_fk FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;

--
-- Name: segment_members segment_members_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segment_members
    ADD CONSTRAINT segment_members_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: segments segments_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: settlement_files settlement_files_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settlement_files
    ADD CONSTRAINT settlement_files_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: settlement_lines settlement_lines_file_id_settlement_files_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settlement_lines
    ADD CONSTRAINT settlement_lines_file_id_settlement_files_id_fk FOREIGN KEY (file_id) REFERENCES public.settlement_files(id) ON DELETE CASCADE;

--
-- Name: settlement_lines settlement_lines_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settlement_lines
    ADD CONSTRAINT settlement_lines_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shipment_events shipment_events_shipment_id_shipments_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_events
    ADD CONSTRAINT shipment_events_shipment_id_shipments_id_fk FOREIGN KEY (shipment_id) REFERENCES public.shipments(id) ON DELETE CASCADE;

--
-- Name: shipment_events shipment_events_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_events
    ADD CONSTRAINT shipment_events_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shipment_requests shipment_requests_shipment_id_shipments_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_requests
    ADD CONSTRAINT shipment_requests_shipment_id_shipments_id_fk FOREIGN KEY (shipment_id) REFERENCES public.shipments(id) ON DELETE CASCADE;

--
-- Name: shipment_requests shipment_requests_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipment_requests
    ADD CONSTRAINT shipment_requests_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shipments shipments_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipments
    ADD CONSTRAINT shipments_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;

--
-- Name: shipments shipments_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipments
    ADD CONSTRAINT shipments_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_connections shopify_connections_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_connections
    ADD CONSTRAINT shopify_connections_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_order_imports shopify_order_imports_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_order_imports
    ADD CONSTRAINT shopify_order_imports_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;

--
-- Name: shopify_order_imports shopify_order_imports_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_order_imports
    ADD CONSTRAINT shopify_order_imports_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_product_links shopify_product_links_product_id_products_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_product_links
    ADD CONSTRAINT shopify_product_links_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;

--
-- Name: shopify_product_links shopify_product_links_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_product_links
    ADD CONSTRAINT shopify_product_links_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_product_syncs shopify_product_syncs_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_product_syncs
    ADD CONSTRAINT shopify_product_syncs_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_variant_links shopify_variant_links_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_variant_links
    ADD CONSTRAINT shopify_variant_links_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: shopify_variant_links shopify_variant_links_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopify_variant_links
    ADD CONSTRAINT shopify_variant_links_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE CASCADE;

--
-- Name: stock_balances stock_balances_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_balances
    ADD CONSTRAINT stock_balances_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE RESTRICT;

--
-- Name: stock_balances stock_balances_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_balances
    ADD CONSTRAINT stock_balances_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: stock_balances stock_balances_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_balances
    ADD CONSTRAINT stock_balances_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: stock_movements stock_movements_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE RESTRICT;

--
-- Name: stock_movements stock_movements_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: stock_movements stock_movements_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: stock_reservations stock_reservations_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_reservations
    ADD CONSTRAINT stock_reservations_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE RESTRICT;

--
-- Name: stock_reservations stock_reservations_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_reservations
    ADD CONSTRAINT stock_reservations_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: stock_reservations stock_reservations_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_reservations
    ADD CONSTRAINT stock_reservations_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE RESTRICT;

--
-- Name: supplier_scorecards supplier_scorecards_supplier_id_suppliers_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_scorecards
    ADD CONSTRAINT supplier_scorecards_supplier_id_suppliers_id_fk FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON DELETE CASCADE;

--
-- Name: supplier_scorecards supplier_scorecards_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_scorecards
    ADD CONSTRAINT supplier_scorecards_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: supplier_skus supplier_skus_supplier_id_suppliers_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_skus
    ADD CONSTRAINT supplier_skus_supplier_id_suppliers_id_fk FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON DELETE CASCADE;

--
-- Name: supplier_skus supplier_skus_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_skus
    ADD CONSTRAINT supplier_skus_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: supplier_skus supplier_skus_variant_id_variants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_skus
    ADD CONSTRAINT supplier_skus_variant_id_variants_id_fk FOREIGN KEY (variant_id) REFERENCES public.variants(id) ON DELETE CASCADE;

--
-- Name: suppliers suppliers_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: tenant_settings tenant_settings_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_settings
    ADD CONSTRAINT tenant_settings_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: ticket_messages ticket_messages_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_messages
    ADD CONSTRAINT ticket_messages_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: ticket_messages ticket_messages_ticket_id_tickets_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_messages
    ADD CONSTRAINT ticket_messages_ticket_id_tickets_id_fk FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;

--
-- Name: tickets tickets_order_id_orders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_order_id_orders_id_fk FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;

--
-- Name: tickets tickets_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: tickets tickets_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: variants variants_product_id_products_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variants
    ADD CONSTRAINT variants_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;

--
-- Name: variants variants_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variants
    ADD CONSTRAINT variants_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: webhook_deliveries webhook_deliveries_subscription_id_webhook_subscriptions_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_subscription_id_webhook_subscriptions_id_fk FOREIGN KEY (subscription_id) REFERENCES public.webhook_subscriptions(id) ON DELETE CASCADE;

--
-- Name: webhook_deliveries webhook_deliveries_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: webhook_subscriptions webhook_subscriptions_tenant_id_tenants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_subscriptions
    ADD CONSTRAINT webhook_subscriptions_tenant_id_tenants_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- PostgreSQL database dump complete
--
