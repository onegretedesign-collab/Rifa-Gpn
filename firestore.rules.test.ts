import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8'));

test('firestore.rules starts with rules_version 2 and default-deny safety net', () => {
  assert.match(rulesContent, /rules_version\s*=\s*'2';/);
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('every collection in firebase-blueprint.json has an explicit match block in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.length >= 6);
  assert.match(rulesContent, /match \/admins\/\{uid\}/);
  assert.match(rulesContent, /match \/campaigns\/\{campaignId\}/);
  assert.match(rulesContent, /match \/tickets\/\{ticketId\}/);
  assert.match(rulesContent, /match \/orders\/\{orderId\}/);
  assert.match(rulesContent, /match \/private\/\{docId\}/);
  assert.match(rulesContent, /match \/phone_lookups\/\{phoneHash\}\/entries\/\{orderId\}/);
});

test('Dirty Dozen #3 & #4: PII vault requires verified admin email and blocks unverified email spoofing', () => {
  assert.match(rulesContent, /function isVerifiedUser\(\)\s*\{\s*return isSignedIn\(\) && request\.auth\.token\.email_verified == true;\s*\}/);
  assert.match(rulesContent, /match \/private\/\{docId\}[\s\S]*allow get: if isValidId\(orderId\) && docId == 'pii' && isAdmin\(\);/);
  assert.match(rulesContent, /match \/private\/\{docId\}[\s\S]*allow list: if isAdmin\(\);/);
  assert.match(rulesContent, /match \/private\/\{docId\}[\s\S]*allow update: if false;/);
});

test('Dirty Dozen #1, #2, #5, #6, #7, #8, #9, #10, #11, #12 invariants are enforced in rules', () => {
  // #1 Shadow fields: hasOnly enforced on every entity blueprint
  assert.match(rulesContent, /function isValidCampaign[\s\S]*data\.keys\(\)\.hasOnly/);
  assert.match(rulesContent, /function isValidTicket[\s\S]*data\.keys\(\)\.hasOnly/);
  assert.match(rulesContent, /function isValidOrder[\s\S]*data\.keys\(\)\.hasOnly/);
  assert.match(rulesContent, /function isValidOrderPii[\s\S]*data\.keys\(\)\.hasOnly/);
  assert.match(rulesContent, /function isValidPhoneLookupEntry[\s\S]*data\.keys\(\)\.hasOnly/);

  // #2 State shortcutting: orders create forces status == 'pending' and empty paymentId
  assert.match(rulesContent, /incoming\(\)\.status == 'pending'[\s\S]*incoming\(\)\.paymentId == ''/);

  // #5 Global order scraping blocked
  assert.match(rulesContent, /match \/orders\/\{orderId\}[\s\S]*allow list: if isAdmin\(\);/);

  // #6 ID Poisoning Guard
  assert.match(rulesContent, /function isValidId\(id\)[\s\S]*id\.size\(\) <= 128[\s\S]*\^\[a-zA-Z0-9_\\\\-\]\+\$/);

  // #7 Atomicity Guarantee (existsAfter / getAfter)
  assert.match(rulesContent, /existsAfter\(\/databases\/\$\(database\)\/documents\/orders\/\$\(incoming\(\)\.order_id\)\)/);
  assert.match(rulesContent, /existsAfter\(\/databases\/\$\(database\)\/documents\/orders\/\$\(orderId\)\/private\/pii\)/);

  // #8 & #9 Immutable total_amount and terminal state lock (existing().status == 'pending')
  assert.match(rulesContent, /incoming\(\)\.total_amount == existing\(\)\.total_amount/);
  assert.match(rulesContent, /existing\(\)\.status == 'pending'/);

  // #10 Temporal integrity
  assert.match(rulesContent, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesContent, /incoming\(\)\.updatedAt == request\.time/);

  // #11 Bounded selected_numbers array
  assert.match(rulesContent, /data\.selected_numbers\.size\(\) >= 1 && data\.selected_numbers\.size\(\) <= 100/);

  // #12 Self-assigned admin escalation blocked
  assert.match(rulesContent, /match \/admins\/\{uid\}[\s\S]*allow create, update, delete: if false;/);
});
