---
name: weegloo-webhook
description: Weegloo Webhook: fire an action when a Space event happens. Subscribes to topics (Content.Create, Content.Publish, ...) with optional filters, then does EXACTLY ONE of two things - POST to an external URL, or run a Script in the Space. To call an external API and write the result back into Content/Media, use a Script (weegloo-script). Covers topics/filters, url-XOR-script, headers/secrets, basic auth, Transformation, runAs (HookOwner|EventUser, attribution only). Use when the product must react to content events: notify an external system, or trigger server-side automation on create/update/publish. 웹훅, 콘텐츠 이벤트 알림, 발행 시 자동 실행, 이벤트 자동화.
---

# Weegloo — Webhook (event → URL or Script)

A **Webhook** reacts to **Space events**. On a matching event it performs **exactly one** action:

1. **Call an external URL** — POST (or another method) a Transformation-shaped body to your endpoint, or
2. **Run a Script** — hand the triggering resource to a **Script** you created in the Space
   (`weegloo-script`).

> **To call an external API and store the result, write a `Script`** — it does the `Http` call *and*
> the `ResourceCreate`/`Patch` / Media-ingest. Trigger it from this Webhook (`script` field) or call
> it directly from the frontend via `/execute`. A Webhook itself only *triggers*; it does not write
> anything back on the URL path. See **`weegloo-script`** → *the external-API job pattern*.

## When to use

- React to content changes: notify Slack/an external service on `Content.Publish`, sync to a search
  index on `Content.Save`, etc.
- **Event-driven automation**: run a Script automatically when a row is created/updated (instead of
  the frontend calling the Script's `/execute`).
- External API call that stores its result in the Space → author a **`weegloo-script`** (trigger it
  here or call `/execute` directly).

> **A Webhook reacts to an event, not to a clock.** "Every night", "every 15 minutes", a daily digest,
> a periodic sync — those are a **`weegloo-scheduler`** (a cron entry that runs one Script). Do not
> approximate a schedule by subscribing to unrelated events, and do not subscribe to an event just to
> check whether something is due.

> Base URLs, vendor JSON, OpenAPI discovery: `weegloo-api-endpoints`. Role for job Content and the
> Script `Execute` permission: `weegloo-space-role` / `weegloo-script`.

## Resource fields (CMA `Webhook`)

| Field | Notes |
|-------|-------|
| `name` | 1–64 chars |
| `activate` | boolean; `false` = nothing fires |
| `topics` | array of `"{resource}.{action}"` — resource ∈ **Content / ContentType / Media / Comment** (only these four are ever emitted — a topic naming any other resource validates but never fires); action ∈ **Create, Save, Delete, Publish, Unpublish, Archive, Unarchive** (e.g. `"Content.Create"`). **`*` wildcards** are allowed on either side: `Content.*`, `*.Publish`, and `*.*` are all valid subscriptions |
| `filters` | narrow which events fire — keys `sys.id` (a specific item), `sys.contentType.sys.id` (**Content topics only** — silently ignored on ContentType/Media/Comment triggers), `sys.createdBy.sys.id`, `sys.updatedBy.sys.id` (last editor); operators **`EQ`, `NE`, `IN`, `NOT_IN`, `REGEX`, `NOT_REGEX`** |
| `url` | external endpoint — **mutually exclusive with `script`** |
| `script` | `Refer` → a Script to run instead of the URL — **mutually exclusive with `url`** |
| `headers` | 0–30 `WebhookHeader`s; mark auth/keys as **`secret: true`** (encrypted at rest). **`Content-Length` is rejected at save** — the platform sets it |
| `basicAuth` | optional Basic auth for the URL path: `{ "username", "password" }`. `password` is never returned — on PUT send `username` alone to keep it, omit or `null` to remove; on PATCH set it with `add`, not `replace` |
| `transformation` | **required** object that shapes the outbound URL request (its members all default, so `{}` suffices): `method` (GET/POST/PUT/DELETE/PATCH, default POST), `contentType`, `body` (JSON-Pointer templating like `{ /payload/sys/id }`), `includeBody` (default `true`) |
| `runAs` | **`HookOwner`** (default; the webhook's creator) or **`EventUser`** (the user who caused the change) |

**Exactly one of `url` and `script`.** Setting both, or neither, is rejected — **`WGL400042`** on create/PUT, **`WGL422061`** on PATCH.

## Path A — call an external URL

Classic outbound delivery: on a matching event, Weegloo builds a payload from the triggering entity,
applies **`transformation`** (method, content type, JSON-Pointer body templating), adds `headers`
(keys as **secret**), and POSTs to `url`. Delivery is **at-most-once**. This path does **not** write
anything back into the Space — it only notifies the external system.

## Path B — run a Script (`script` Refer)

Set **`script`** (and leave `url` unset) to run a Script on the event instead of an HTTP call. This
is the **event → external call → follow-up work** pattern: the Script can call a third-party API
**and then act on the result** (write a field, create a record, ingest Media, update a counter) — all
in one ordered, server-side run. *Example:* on `Content.Publish`, a Script POSTs the item to a search
index, then `ResourcePatch`es an `indexedAt` value back onto it. (Full patterns: `weegloo-script`.)

- The Script runs **fire-and-forget** — the Webhook does **not** keep the Script's return value. (If
  you need the result back, have the Script write it into Content/Media, or call the Script from the
  frontend via `/execute`, which answers with its `Return` value — `weegloo-script`.)
- The **triggering resource becomes the Script's `payload`** (read it as `{ /payload/... }`).
- **`runAs` is attribution only, not authorization.** It sets who the resource writes are attributed
  to (`HookOwner` = the webhook's creator; `EventUser` = the user who caused the change). Under
  `EventUser`, triggers that carry **no** user — **`ContentType` and `Comment` events** — do **not** fall
  back to the creator: the Script is **not executed**, and the attempt is recorded as a skipped **422**
  call in the webhook call history. Use **`HookOwner`** if you need those events to fire.
- **Permissions.** Creating/editing the Webhook requires the caller's role to hold the Space's
  **webhook-settings** permission (`SETTING_WEBHOOK`, on the role's flat `settings` list — not a Content
  permission; see `weegloo-space-role`) — there is no Script-`Execute` check performed at
  webhook-save time. **A `SpaceAccessToken` cannot manage Webhooks at all**, even with `SETTING_WEBHOOK`
  on its bound role — webhook settings are outside that token's scope, so author Webhooks from a console
  session or a Personal Access Token (**`weegloo-space-access-token`**). When the Webhook fires, the linked Script runs **fire-and-forget with its
  author's delegated authority** (its inner ops are not re-checked per statement), so the **Script's
  author** must hold the unconditional Content/Media permissions the Script needs — see `weegloo-script`.
- **The link blocks deleting the Script.** While a Webhook still references it, deleting that Script
  fails. Delete the Webhook first, or repoint its `script` at another one.

## Topics & filters

- Subscribe to the **minimum** topics you need. For a "do work once per new row" flow, use a single
  topic (usually **`Content.Create`**); adding `Content.Publish` on the same Webhook double-fires.
- Filter to one ContentType (`sys.contentType.sys.id` `EQ` `<id>`) so unrelated content doesn't
  trigger it.
- **Loop protection covers Script chains only.** A Script's write with `propagateEvents: true` fires
  the next Webhook one generation deeper, and the platform stops that chain after 3 generations — at
  most 4 Script runs in one chain. A write that comes back from **outside** — a URL
  Webhook's receiver writing to the same Space over CMA, or a `url` pointed at
  `script.weegloo.com/…/execute` — starts at generation 0 every time, so **nothing stops that loop**:
  give the receiver its own stop condition (skip the write when the row already holds what it would
  write). Script executions are one Organization-wide monthly allowance, so such a loop can stop
  every Script and Scheduler in the Organization.

## Endpoints (CMA)

`GET|POST /v1/spaces/{spaceId}/webhooks` · `GET|PUT|PATCH|DELETE /v1/spaces/{spaceId}/webhooks/{webhookId}`
(PUT full replace; PATCH RFC-6902). Monitoring/call-record endpoints also exist. These are for
**application code** — as the agent, use the `cma_*` Webhook MCP tools, not hand-called CMA HTTP.

## Related

- **`weegloo-script`** — the Script that does the work a Webhook triggers (or the frontend calls directly).
- **`weegloo-scheduler`** — the time-driven sibling: a cron entry that runs one Script on a schedule.
- **`weegloo-space-role`** — Script `Execute` grant; async-job Content `createdBy :self` split.
- **`weegloo-create-content-type`** / **`weegloo-default-locale`** — job/result ContentType fields, locale buckets.
- **`weegloo-api-endpoints`** — base URLs, vendor JSON, OpenAPI discovery.
