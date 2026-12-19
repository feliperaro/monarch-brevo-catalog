# Brevo app: internal API calls seen per page (Chrome, read-only, 2026-12-19)
Auth: cookie only. contacts-api-v2 /lists/get-lists → 200 with cookies, 403 without; crm-backend-api /companies → 403 without. API key also 403 (earlier probe).
Static JS (no login, python spike): 92 files, 25 internal API hosts.

/contact/list: contacts-api /contact/backend/settings, /settings/get-attributes, /contacts/lists_and_segments, /segment/properties; views-manager-service /view/listing/visible|hidden; segments-api /segment/count, /lists, /events/status, /all-contact-owners, /events/unified, /unified_object/paths/contact/associations, /query, /paginated_count; contacts-api-v2 /v3/app/objects/contact/attributes; events-management-http /categories
/contact/list-listing: contacts-api-v2 /lists/get-folders, /lists/get-lists; contact-service-api /v1/consent-groups/status
/contact/segment: contacts-api /contact/backend/settings/segment; segments-api /segment/folder/listing, /segment/listing
/companies: crm-backend-api /crm/backend/companies, /accounts, /attributes, /attributes/rules, /pipeline/details, /organization-info, /organization/config, /account-settings, /plan-manager-info, /object-config/attribute-group-view
/crm/deals,/tasks (onboarding): crm-backend-api /tasktypes, /contact-attributes, /pipeline/pipeline-template, /feature-accessibility; billing /billing/api/organization/currency
/tickets: ai-support-saas-api-tickets /api/v1/userInfo
/objects: unified-objects /app/objects/plan, /view, /user/info
/campaigns/listing: email-campaigns-backend /email-campaign/api/campaigns, /config; marketing-common-api /client/info, /upgrade-flags; folder-engine /folders/layers; tag-engine /tags; campaign-common-api /getTotalUsersConfig
/contact/forms-app: forms-api /forms-api/forms, /account
/marketing-reports/statistics: marketing-report-statistics /campaigns/statistics, /calendar; agent-insight /api/agent/organization, /chats
/templates/listing: email-campaigns-backend /email-template/api/templates; whatsapp-api /whatsapp-campaign/api/client/info; marketing-campaign-api /client/toggle-features; editor-api /localization/languages
/automation/automations: workflow-apis /v1/workflow/metaInfo, /v1/sidebar/contactCount; automation-engine-http-public /processing-details
/meetings: meetings-api /users/expert/, /plan/
/ecommerce: analytics-api /settings, /v1/ecommerce-onboarding
/settings/advanced: account-management-backend /api/settings, /api/settings/list-timezone; account-app /account/apps/information
shared: sidebar-backend /sidebar/api/v2/credit, /header/info, /v4/brevo/listing; notifications-banner-api; marketing-notification /marketing/notification-list, /user-privilege
