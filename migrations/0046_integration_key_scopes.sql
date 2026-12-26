-- Additive: allows API keys to hold the product and ERP read scopes.
ALTER TABLE integration_api_keys DROP CONSTRAINT IF EXISTS integration_api_keys_scopes_check;
ALTER TABLE integration_api_keys ADD CONSTRAINT integration_api_keys_scopes_check CHECK (
  cardinality(scopes) > 0 AND scopes <@ ARRAY['users:read','orders:read','production:read','customers:read',
    'warehouse:read','machines:read','attendance:read','products:read','erp:read','mcp:access']::text[]
);
