# `Token` access — the access Script, subscription tokens and kicks

Read this **only when** a namespace's `access.policy` is `Token`: private rooms, invite-only or paid
channels, "members of team X only". It assumes the spine (`SKILL.md`) — connecting, the `realtime`
role map and the SDK basics are there, not here.

## How a join is decided

1. The client subscribes with `subscriptionToken` — `true`, or `{ accessData: { … } }`.
2. The SDK posts `{ channels, data }` (`data` = the `accessData`; at most 20 channels) to
   `https://realtime.weegloo.com/v1/spaces/{spaceId}/realtimes/{realtimeId}/subscription-tokens`
   with the **same** token it connects with.
3. Weegloo runs the namespace's access Script with the payload below.
4. The Script `Return`s the channels it allows. **The token names only channels that were both
   requested and returned** — returning a channel nobody asked for grants nothing, and returning
   none refuses them all (`WGL403019`; the SDK ends each channel with `unsubscribed` code `1`,
   `error.code` `FORBIDDEN`).

Channels of one namespace with the same `accessData` share one request, so the Script runs about once
per group of channels, not once per channel.

## The contract

The namespace names its Script in `access` (`cma_CreateRealtimeNamespace` / `cma_UpdateOneRealtimeNamespace`):

```jsonc
"access": {
  "policy": "Token",
  "script": { "sys": { "type": "Refer", "id": "<scriptId>", "targetType": "Script" } },
  "runAs": "Author"                  // or "Caller" — see Writing the Script
}
```

```jsonc
// payload — read as { /payload/… }
{
  "channels": ["room:42"],         // the requested channels of this namespace
  "data": { "room": "42" },        // accessData — CLIENT-SUPPLIED: a selector, never an identity
  "userId": "<ServiceUser id>"     // from the token; a SpaceAccessToken caller has
                                   // "spaceAccessTokenId" here instead of "userId"
}

// Return.value
{ "channels": ["room:42"], "hidden": [] }
// hidden (optional) ⊆ channels: joined invisibly — no presence entry, no count, no join/leave push
```

| Code | Cause |
|---|---|
| `WGL403019` | none of the requested channels allowed |
| `WGL403012` | the Organization's Script executions are used up — every `Token` channel refuses every subscription until they reset or the plan is upgraded |
| `WGL422143` | the namespace is not `Token` — subscribe without a subscription token |
| `WGL422144` | the Script's result has no `channels` list |
| `WGL422145` | the Script failed, or `Return`ed with `isError: true` |
| `WGL422149` | `hidden` is not a list of channel names |

On namespace create and update the Script must exist in the Space (`WGL404001`) and **whoever saves
the namespace** must be allowed to execute it (`WGL403001`) — checked then, never when a member joins.

## Writing the Script

**Build the allowed channel names from data you verified — never echo `{ /payload/channels }`.**

Example — rooms backed by a membership ContentType (`roomMember`: a `room` id and a `memberId` holding
the member's ServiceUser id; rows written by the room's owner or an admin, never by the member
joining):

```jsonc
"statements": [
  { "type": "ResourceCount", "resource": "Content", "name": "member",
    "contentType": { "sys": { "id": "roomMember" } },
    "where": { "fields.room": "{ /payload/data/room }", "fields.memberId": "{ /payload/userId }" } },
  { "type": "If", "condition": { ">": [ "{ /member }", 0 ] },
    "then": [ { "type": "Return", "value": { "channels": [ "room:{ /payload/data/room }" ] } } ] },
  { "type": "Return", "value": { "channels": [] } }
]
```

The client passes `accessData: { room }` per room, so every request carries one room. A client asking
for `room:99` while sending `{ room: '42' }` gets nothing: the Script returns `room:42`, which was not
requested.

- **`userId` is the only identity.** `data` comes from the client — use it to say *which* room, then
  check that `userId` belongs there.
- **Same data, same answer.** A subscription token lives 10 minutes and the SDK renews it before it
  runs out, so the Script runs again about every 10 minutes per subscription group — each run counted
  in the Organization's Script executions; once those run out, nobody can join (`WGL403012`). Check
  standing membership; never use up a one-time code or write on every run.
- **`access.runAs`** — `Author` (default): `:self` and attribution are the namespace's creator
  (`sys.createdBy`) — not whoever saved it last, and not checked again when the Script runs.
  `Caller`: they are the joining member, so `"where": { "createdBy": ":self" }` finds rows that member
  created. `Caller` applies to member tokens only; a SpaceAccessToken caller always runs as `Author`.
  Either way the Script's reads use its author's authority (`weegloo-script`).
- A SpaceAccessToken caller has no member id: a `Token` namespace can then only check something in
  `data`, such as a room password. Private rooms belong behind member sign-in.

## Taking someone out at once — `channel-kicks`

Deleting a membership row stops **new** subscription tokens, but one already issued keeps working for
up to 10 minutes. To end access now, kick as well:

```http
POST https://realtime.weegloo.com/v1/spaces/{spaceId}/realtimes/{realtimeId}/channel-kicks
Authorization: Bearer <a token whose role grants realtime Edit>

{ "channel": "room:42", "userIds": ["<ServiceUser id>"], "reason": "removed by the owner" }
```

`204` takes those members out of the channel and refuses their joins to it for 10 minutes — the
longest a subscription token lives, by which time the access Script no longer allows them. The member
sees `unsubscribed` `2000` with the reason `removed by the channel`, and a join during the block
`unsubscribed` `403`, reason `kicked`.

- `userIds`: at most 100, ServiceUser ids only — a SpaceAccessToken connection cannot be kicked from
  one channel. `reason`: optional, at most 256 characters, and never shown to the member — tell them in
  the app if they should know why.
- A channel whose prefix is no namespace of the Realtime is `WGL404001`. A channel can block only so
  many users at once — past that, `WGL422150`: kick again once earlier blocks have ended. `WGL429010`:
  the Organization's storage for channel state is full, so the kick could not be saved. `WGL503003`:
  send the same request again later.
- It needs **`realtime.Edit`** on a management token — an admin UI signed in with the console login
  (`weegloo-user-login`). A member's own token cannot kick. **Never give a public SpaceAccessToken
  `realtime.Edit`**: anyone holding it could kick anyone.
