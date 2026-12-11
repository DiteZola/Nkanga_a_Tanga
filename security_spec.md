# Security Specification — Família Ne Nkanga (Aldeia Tanga)

## 1. Data Invariants
1. **Family Tenant Scoping**: Every domain document belongs to `familyId == "ne-nkanga"`. Unauthenticated or non-active accounts cannot list or read family records.
2. **RBAC Privilege Integrity**: Users cannot self-assign `super_admin`, `treasurer`, or `secretary` roles on `/users/{uid}` creation unless they claim one of the first 4 atomic slots on `/systemBootstrap/init` or are the verified bootstrapped administrator (`ngongamanuel@gmail.com`). Regular users cannot modify their own `role` or `status` fields.
3. **Anti-Duplication Lock Integrity**: Every member created in `/members/{memberId}` MUST carry a validated `identitySignature` matching `isValidId()` alongside its `/memberIdentityIndex/{identitySignature}` lock document. Existing active identity index locks cannot be overwritten by non-secretaries.
4. **PII Isolation**: Sensitive civil ID numbers (`BI`, `Passaporte`), phone numbers, emails, and residential addresses are isolated in `/memberContacts/{memberId}` and readable only by `super_admin`, `secretary`, or the creator/owner (`ownerUid == request.auth.uid`).
5. **Treasury Governance & Terminal Locking**: Only `treasurer` or `super_admin` may confirm contributions, approve/pay expenses, or manage family enterprises. Once an expense reaches `status == "paid"`, non-admin modifications are blocked.
8. **Death & Account Governance**: Only `super_admin` or `elder` can confirm death reports, suspend/delete member accounts, or modify configurable loan interest rates (`defaultLoanInterestRate` / `defaultLoanInterestPeriod`).
9. **Debtor Read Scoping & Personal Document Isolation**: Non-core active accounts (`amigo`/`convidado`) may list/read only `/loans` and `/memberDocuments` records explicitly scoped to their own `debtorUid == request.auth.uid` or `uploadedByUid == request.auth.uid`.
10. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps must match `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Admin Email Spoof**: Request with `email: "ngongamanuel@gmail.com"` and `email_verified: false` -> MUST be `PERMISSION_DENIED`.
2. **Self-Role Escalation on Registration**: New user creating `/users/{uid}` with `role: "super_admin"` -> MUST be `PERMISSION_DENIED`.
3. **Privilege Escalation on Profile Update**: Member updating `/users/{uid}` changing `role` from `"member"` to `"treasurer"` -> MUST be `PERMISSION_DENIED`.
4. **Ghost/Shadow Field Injection**: Creating `/members/{id}` with extra field `isVerifiedAdmin: true` -> MUST be `PERMISSION_DENIED`.
5. **ID Poisoning (Oversized Document ID)**: Creating `/members/aaaaa...(200 chars)...` or invalid chars `bad/id` -> MUST be `PERMISSION_DENIED`.
6. **Duplicate Identity Bypass (Invalid/Missing Identity Signature)**: Creating `/members/{id}` without a valid `identitySignature` or overwriting `/memberIdentityIndex/{existingId}` -> MUST be `PERMISSION_DENIED`.
7. **Overwriting Existing Identity Lock**: Updating `/memberIdentityIndex/{existingId}` to point to another member -> MUST be `PERMISSION_DENIED`.
8. **Cross-Owner PII Scraping**: Regular member reading `/memberContacts/{otherMemberId}` owned by someone else -> MUST be `PERMISSION_DENIED`.
9. **Unauthorized Contribution Confirmation**: Regular member creating `/contributions/{id}` with `status: "confirmed"` -> MUST be `PERMISSION_DENIED`.
10. **Unauthorized Expense Creation**: Regular member creating `/expenses/{id}` -> MUST be `PERMISSION_DENIED`.
11. **Paid Expense Mutation by Non-Admin**: Updating an expense whose `status == "paid"` without `super_admin` privileges -> MUST be `PERMISSION_DENIED`.
12. **Client-Forged Timestamp**: Creating `/communications/{id}` with backdated `createdAt` instead of `request.time` -> MUST be `PERMISSION_DENIED`.
13. **Unauthorized Death Confirmation**: Regular member updating `/deathReports/{id}` to `status: "confirmed"` -> MUST be `PERMISSION_DENIED`.
14. **Cross-User Password Support Snooping or Secret Injection**: Non-admin reading `/passwordSupportRequests/{otherId}` or injecting a `password` field -> MUST be `PERMISSION_DENIED`.
15. **Unauthorized Interest Rate Tampering**: Regular secretary or member modifying `defaultLoanInterestRate` on `/familySettings/main` without `elder` or `super_admin` privileges -> MUST be `PERMISSION_DENIED`.
16. **Cross-Debtor Loan Enumeration**: Guest/friend querying `/loans` without `debtorUid == request.auth.uid` -> MUST be `PERMISSION_DENIED`.

