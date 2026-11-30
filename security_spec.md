# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants

1. **Global Deny-by-Default**: Any collection or document path not explicitly matched is denied (`allow read, write: if false`).
2. **Strict PII Isolation (Split Collection)**: Raw buyer PII (`buyer_name`, `buyer_phone`, `buyer_cpf`, `buyer_email`) MUST reside exclusively in `/orders/{orderId}/private/pii` and MUST only be readable/listable/modifiable/deletable by verified administrators (`isAdmin()`). Public collections (`/campaigns`, `/tickets`) and non-PII order summaries (`/orders`, `/phone_lookups`) MUST NEVER contain CPF, email, or raw phone numbers.
3. **No Global Order Scraping**: `allow list` on `/orders` is strictly restricted to `isAdmin()`. Buyers look up their own order IDs strictly via `/phone_lookups/{phoneHash}/entries` using the 64-character SHA-256 digest of their phone number.
4. **Atomic Ticket-Order Coupling**: A ticket reservation in `/tickets/{ticketId}` CANNOT be created unless its parent `/campaigns/{campaign_id}` exists AND its associated `/orders/{order_id}` exists in the same atomic batch (`existsAfter`).
5. **No Double-Selling**: Ticket document IDs are deterministically formatted as `{campaign_id}_{number}`. Existing reserved/paid tickets CANNOT have their `order_id`, `campaign_id`, or `number` overwritten.
6. **Terminal State Locking**: Once an order or ticket reaches `status == 'paid'`, non-admin clients CANNOT modify it.
7. **Temporal Integrity**: All `createdAt`, `updatedAt`, and `paidAt` fields MUST strictly equal `request.time`. Client-forged timestamps are rejected.
8. **Admin Identity Hardening**: Admin privileges require `request.auth != null`, `request.auth.token.email_verified == true`, and either the bootstrapped owner email (`onegretedesign@gmail.com`) or existence in `/admins/{request.auth.uid}`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)

1. **Shadow Field Injection on Order Create**:
   ```json
   {
     "path": "/orders/ord_attack001",
     "op": "create",
     "auth": null,
     "payload": {
       "campaign_id": "camp_part_negra",
       "buyer_display_name": "Evil U.",
       "phone_hash": "a665a45920422f9d417e4867efdc4fb8a04a1f3fff1fa07e998e86f7f7a27ae3",
       "phone_last4": "9999",
       "selected_numbers": [1],
       "unit_price": 30,
       "total_amount": 30,
       "status": "pending",
       "paymentId": "",
       "mp_status": "",
       "mp_status_detail": "",
       "payment_method_id": "",
       "isAdmin": true
     }
   }
   ```
2. **Direct Order Creation as Paid (State Shortcutting)**:
   ```json
   {
     "path": "/orders/ord_attack002",
     "op": "create",
     "auth": null,
     "payload": {
       "campaign_id": "camp_part_negra",
       "buyer_display_name": "Free Rider",
       "phone_hash": "a665a45920422f9d417e4867efdc4fb8a04a1f3fff1fa07e998e86f7f7a27ae3",
       "phone_last4": "1234",
       "selected_numbers": [5],
       "unit_price": 30,
       "total_amount": 30,
       "status": "paid",
       "paymentId": "fake_999",
       "mp_status": "approved",
       "mp_status_detail": "accredited",
       "payment_method_id": "pix"
     }
   }
   ```
3. **Unauthenticated PII Read Attack**:
   ```json
   {
     "path": "/orders/ord_legit001/private/pii",
     "op": "get",
     "auth": null
   }
   ```
4. **Email Spoofing Attack (Unverified Admin Email)**:
   ```json
   {
     "path": "/orders/ord_legit001/private/pii",
     "op": "get",
     "auth": { "uid": "spoof_uid", "token": { "email": "onegretedesign@gmail.com", "email_verified": false } }
   }
   ```
5. **Global Order List Scraping by Non-Admin**:
   ```json
   {
     "path": "/orders",
     "op": "list",
     "auth": { "uid": "random_user", "token": { "email": "attacker@example.com", "email_verified": true } }
   }
   ```
6. **ID Poisoning (Oversized / Invalid Characters in Path ID)**:
   ```json
   {
     "path": "/orders/../../../etc/passwd$invalid_id_with_special_chars_and_huge_length",
     "op": "create",
     "auth": null
   }
   ```
7. **Orphaned Ticket Creation Without Order Batch**:
   ```json
   {
     "path": "/tickets/camp_part_negra_42",
     "op": "create",
     "auth": null,
     "payload": {
       "campaign_id": "camp_part_negra",
       "number": 42,
       "status": "reserved",
       "order_id": "ord_nonexistent"
     }
   }
   ```
8. **Total Amount Tampering on Order Update**:
   ```json
   {
     "path": "/orders/ord_legit001",
     "op": "update",
     "auth": null,
     "payload": {
       "total_amount": 0.01,
       "paymentId": "123456"
     }
   }
   ```
9. **Terminal State Mutation on Already-Paid Order**:
   ```json
   {
     "path": "/orders/ord_paid001",
     "op": "update",
     "auth": null,
     "payload": {
       "status": "pending",
       "mp_status": "pending"
     }
   }
   ```
10. **Forged Timestamp Injection (`createdAt != request.time`)**:
    ```json
    {
      "path": "/campaigns/camp_hack",
      "op": "create",
      "auth": { "uid": "admin_uid", "token": { "email": "onegretedesign@gmail.com", "email_verified": true } },
      "payload": {
        "title": "Backdated Campaign",
        "createdAt": "2020-01-01T00:00:00Z"
      }
    }
    ```
11. **Oversized Array / Denial-of-Wallet Exhaustion (`selected_numbers.size() > 100`)**:
    ```json
    {
      "path": "/orders/ord_dos001",
      "op": "create",
      "auth": null,
      "payload": {
        "selected_numbers": [1, 2, "... 500 items ..."]
      }
    }
    ```
12. **Self-Assigned Admin Escalation**:
    ```json
    {
      "path": "/admins/attacker_uid",
      "op": "create",
      "auth": { "uid": "attacker_uid", "token": { "email": "attacker@example.com", "email_verified": true } },
      "payload": {
        "email": "attacker@example.com",
        "role": "admin"
      }
    }
    ```
