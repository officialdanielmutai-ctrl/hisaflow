# eTIMS Lite Field Map (`*222*5#` & eCitizen)

> **Status:** Draft field mapping based on KRA eTIMS Lite (USSD `*222*5#` and eCitizen portal) workflow. Real-run screenshots and field-order verification on a live taxpayer account are **pending** and should be attached here once captured.

## 1. Eligibility & Gate
- Only organisations with `TaxRegistration.etimsMode = 'LITE'` use this workflow.
- If `vatRegistered = true` and `etimsMode = 'LITE'`, HisaFlow warns the owner that KRA invoice numbers must be entered manually after issuing on KRA.

## 2. Format Rules (Strict Sanitization)
When formatting sale values for copy/paste into USSD `*222*5#` or eCitizen:
- **Amounts & Quantities:** Plain numbers only — no currency symbol (`KES`), no thousands commas (e.g. `1250.00`, not `KES 1,250.00`).
- **Buyer PIN:** Uppercase alphanumeric, trimmed (optional for B2C / walk-in).
- **Item Name:** Trimmed, single-line plain text.
- **Tax Category Code:** KRA OSCU tax type (`A` Exempt, `B` Standard 16%, `C` Zero-rated, `D` Non-VAT, `E` Reduced 8%), mapped from the line snapshot.

## 3. USSD (`*222*5#`) & eCitizen Field Order

| Step | Field | Source in HisaFlow Sale Export | Format |
| --- | --- | --- | --- |
| 1 | Action | `Issue Invoice` | Select in `*222*5#` / eCitizen |
| 2 | Customer PIN (optional) | `buyerPin` | `P051234567X` or blank for walk-in |
| 3 | Item Description | `lines[i].itemName` | Plain text |
| 4 | Quantity | `lines[i].quantity` | Plain decimal (`2` or `1.5`) |
| 5 | Unit Price (Tax-inclusive or exclusive per org) | `lines[i].unitPrice` | Plain 2dp (`625.00`) |
| 6 | Tax Type | `lines[i].taxCategoryCode` | `A` / `B` / `C` / `D` / `E` |
| 7 | Total Payable | `totals.grossAmount` | Plain 2dp (`1250.00`) |

## 4. Recording the KRA Outcome in HisaFlow
After KRA issues the receipt/invoice number:
1. Open `/tax/etims-lite` on mobile or desktop.
2. Enter `kraInvoiceNo` (required) and optional `kraCreditNoteNo` (if reversing).
3. Submit `POST /tax/etims-lite/sales/:saleId/issued` (or `/invoices/:invoiceId/issued`).
4. HisaFlow records `kraStatus = ISSUED_KRA`, `kraRecordedById`, `kraRecordedAt`, and writes an `AuditLog` entry.
