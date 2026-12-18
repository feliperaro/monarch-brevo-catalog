# Postman import: brevo

Generated 2026-12-18T00:11:24.010Z by `npm run import:postman` from the collection "API documentation" (base URL https://api.brevo.com/v3).
The collection's requests were compared with the catalog by method and path; only operations the OpenAPI specs do not have were added.

- requests read: 262
- added to the catalog: **21** (tagged `postman`, source type `postman`)
- skipped, already in the catalog (from the OpenAPI specs): 233
- skipped, DELETE with no id in the path (inconsistent documentation entry): 1
- skipped, named as a write but uses GET (inconsistent documentation entry): 2
- skipped, same operation as companies.getCompanyAttributes from the OpenAPI specs, documented at another path: 1
- skipped, on another API host (in-automate.sendinblue.com) with its own credential, not connected by this app: 3
- skipped, on another API host (in-automate.brevo.com) with its own credential, not connected by this app: 1

## Added

| Action | Request | Verb | Folder |
|---|---|---|---|
| `transactionalSMS.sendSmsMessageToAMobileNumber` | POST /transactionalSMS/sms | send | Transactional / Transactional SMS |
| `contacts.updateMultipleContacts` | POST /contacts/batch | create | Contact Management / Contacts |
| `reseller.addEmailAndOrSmsCreditsToA` | POST /reseller/children/{childIdentifier}/credits/add | create | Accounts and settings / Reseller / Credits |
| `reseller.removeEmailAndOrSmsCreditsFromA` | POST /reseller/children/{childIdentifier}/credits/remove | delete | Accounts and settings / Reseller / Credits |
| `reseller.associateADedicatedIpToTheChild` | POST /reseller/children/{childIdentifier}/ips/associate | create | Accounts and settings / Reseller / IP management |
| `reseller.dissociateADedicatedIpToTheChild` | POST /reseller/children/{childIdentifier}/ips/dissociate | create | Accounts and settings / Reseller / IP management |
| `reseller.getAllSenderDomainsForASpecificChild` | GET /reseller/children/{childIdentifier}/domains | read | Accounts and settings / Reseller / Domains |
| `reseller.createADomainForAChildAccount` | POST /reseller/children/{childIdentifier}/domains | create | Accounts and settings / Reseller / Domains |
| `reseller.updateTheSenderDomainOfResellersChildBased` | PUT /reseller/children/{childIdentifier}/domains/{domainName} | update | Accounts and settings / Reseller / Domains |
| `reseller.deleteTheSenderDomainOfTheResellerChild` | DELETE /reseller/children/{childIdentifier}/domains/{domainName} | delete | Accounts and settings / Reseller / Domains |
| `reseller.getAChildAccountsDetails` | GET /reseller/children/{childIdentifier} | read | Accounts and settings / Reseller / Child accounts |
| `reseller.updateInfoOfResellersChildBasedOnThe` | PUT /reseller/children/{childIdentifier} | update | Accounts and settings / Reseller / Child accounts |
| `reseller.deleteASingleResellerChildBasedOnThe` | DELETE /reseller/children/{childIdentifier} | delete | Accounts and settings / Reseller / Child accounts |
| `reseller.updateInfoOfResellersChildAccountStatusBased` | PUT /reseller/children/{childIdentifier}/accountStatus | update | Accounts and settings / Reseller / Child accounts |
| `reseller.getTheStatusOfAResellersChildAccount` | GET /reseller/children/{childIdentifier}/accountCreationStatus | read | Accounts and settings / Reseller / Child accounts |
| `reseller.getSessionTokenToAccessSendinblueSso` | GET /reseller/children/{childIdentifier}/auth | read | Accounts and settings / Reseller / Child accounts |
| `reseller.getTheListOfAllChildrenAccounts` | GET /reseller/children | read | Accounts and settings / Reseller / Child accounts |
| `reseller.createsAResellerChild` | POST /reseller/children | create | Accounts and settings / Reseller / Child accounts |
| `loyalty.createSubscriptionMember` | POST /loyalty/config/programs/{loyaltyProgramId}/subscriptions-members | create | Loyalty / Programs |
| `loyalty.deleteSubscriptionMember` | DELETE /loyalty/config/programs/{loyaltyProgramId}/subscriptions-members | delete | Loyalty / Programs |
| `loyalty.getSubscriptionInfo` | GET /loyalty/config/programs/{loyaltyProgramId}/contact/{contactId} | read | Loyalty / Programs |

## Skipped as inconsistent

| Request | Name | Reason |
|---|---|---|
| DELETE /whatsappCampaigns | Delete a WhatsApp campaign | DELETE with no id in the path (inconsistent documentation entry) |
| GET /whatsappCampaigns/template | Create a WhatsApp template | named as a write but uses GET (inconsistent documentation entry) |
| GET /companies/attributes | Get company attributes | same operation as companies.getCompanyAttributes from the OpenAPI specs, documented at another path |
| POST /api/v2/identifyUser | Identify the user | on another API host (in-automate.sendinblue.com) with its own credential, not connected by this app |
| POST /api/v2/trackEvent | Track event | on another API host (in-automate.brevo.com) with its own credential, not connected by this app |
| POST /api/v2/trackLink | Track link clicks | on another API host (in-automate.sendinblue.com) with its own credential, not connected by this app |
| POST /api/v2/trackPage | Track page views | on another API host (in-automate.sendinblue.com) with its own credential, not connected by this app |
| GET /loyalty/balance/programs/{}/create-order | Create balance order | named as a write but uses GET (inconsistent documentation entry) |
