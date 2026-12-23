# ADR 0011: An account's own daily limit may pass the provider's figure, once confirmed

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Ravindra Dave

## Context
PLAN.md §7.2 made the daily limit a hard ceiling: the strictest of the app default, the account's limit and the provider preset's figure always won, and nothing could raise it. Three things made that wrong in practice:

- The preset figures are for ordinary accounts. Google Workspace allows 2,000 a day where the Gmail preset says 500; Microsoft 365 allows far more than the Outlook preset.
- Two of the figures (Outlook 300, Yahoo 500) are not published by the provider at all. They are Postloom's own caution.
- Accounts could not be edited, so the pause message "raise the limit in Senders & accounts" led nowhere, and the app default (450) capped every account even when its own limit was set higher.

A limit that is too high is not harmless: a provider may refuse mail or lock the account. A limit must never rise by accident, by a restored backup, or by a renderer that skips the question.

## Options considered
1. **Keep the hard ceiling.** Safe, but Workspace and Microsoft 365 users cannot send what they are allowed to, and the only escape is "Something else", which loses the provider's settings.
2. **Drop the provider figure whenever the account has its own limit.** Simple, but one mistyped number removes the safety net silently.
3. **Let the account's own limit pass the provider's figure only after an explicit confirmation that names the figure, recorded by the main process.** One extra step, in the one case that carries risk.

## Decision
Option 3.

**Resolution** (`resolveDailyLimitWithSource` in `packages/core/src/settings/sending.ts`):

1. The account's own limit, if it has one; otherwise the app default from Settings. The account's limit replaces the app default in either direction: it is the more specific setting.
2. Never more than the provider preset's figure, unless the account has its own limit **and** a confirmation is recorded for it that covers that limit.

The app default alone can never pass a provider's figure.

**Confirmation.** In the Edit dialog, asking for more than the preset's figure shows a second step that states the figure ("Gmail's published limit is about 500 emails a day") or, where `dailyLimitIsOurs` is set, says that the provider publishes none and the figure is Postloom's own. Saving needs a second, explicit click.

**Enforced in the main process.** `accounts:update` refuses a limit above the preset's figure unless the request carries `confirmLimitAboveProvider` or an earlier confirmation already covers it. On acceptance it records `{ limit, presetLimit, confirmedAt }` per account under the app setting `accountLimitsAbovePreset`. A limit that reaches the database any other way (connecting with a limit, a restored backup from before the confirmation, a hand-edited file) has no record and stays capped at the preset's figure. Lowering the limit later needs nothing; raising it above what was confirmed asks again. Removing the account removes the record.

The record lives in the existing key-value settings table, so no migration is needed. It is included in backups, so a restore keeps the confirmation together with the limit it belongs to.

**One place works it out.** `accountDailyLimit` in `apps/desktop/src/main/limits.ts` is the only caller of the resolution in the app. The Senders page, the check before a send, and every start or resume of a send ask it.

**A send reads the limit when it starts or carries on, not when it was created.** Before this, a send kept the limit it was created with, so changing the account did nothing for a send paused at the limit. The count that the limit is compared against was always shared per account and day (`daily_usage`), so a live limit is consistent with it. The wait between emails stays as frozen in the send. `resolved_settings_json.dailyLimit` now records what applied when the send was created, for the report only.

## Consequences
- Workspace and Microsoft 365 users can raise their limit, with one deliberate confirmation.
- The app default no longer caps an account that has its own limit. The Settings hint says so.
- A running send is not affected by an edit until it next starts or carries on.
- If a preset's figure changes in a later version, existing confirmations still cover their accounts. Revisit if a provider lowers a published limit sharply.
- The confirmation is per account, not per provider: changing what an account's provider is means connecting a new account, which starts unconfirmed.
