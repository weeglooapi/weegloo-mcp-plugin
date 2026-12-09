# Apple — ServiceLogin console setup

Read this **only when** the chosen provider is Apple (`apple`). It assumes the spine (`SKILL.md`):
the wire protocol, the SDK, `callbackUrl`, `exchangeToken` and the ACMA/ACDA token boundary are there,
not here.

## Apple's URLs (deploy-independent — hand them over with the credentials ask)

In the Services ID's **Sign in with Apple** web configuration (**Register Website URLs**), the first
line goes into **Domains and Subdomains** and the second into **Return URLs**, with the real
`{spaceId}` substituted:

```diff
+ auth.weegloo.com
+ https://auth.weegloo.com/v1/spaces/{spaceId}/login/oauth2/code/apple
```

The primary App ID's Sign in with Apple configuration takes one more, its **Server-to-Server
Notification Endpoint** (what it does: **Account deletion** below). The App ID is created first,
so hand this over in the same ask, not afterwards:

```diff
+ https://cma.weegloo.com/v1/spaces/{spaceId}/service-login/apple/notification/service-users/unregister
```

The leading `+ ` is **not part of any value**.

- Apple requires at least one domain besides the Return URL, and no verification file. **Enter the
  domain as a bare host and the Return URL with `https://`**, as the form says. The domain is
  `auth.weegloo.com`, **not** the product's own site: the browser reaches Apple through Weegloo,
  never through your app.
- The `/code/` segment is required — it is the **Apple → Weegloo** callback, **not** the browser entry
  URL (`…/login/oauth2/apple`) (spine pitfall **A**).
- **Nothing is saved until the last Save.** Closing the configuration window with **Done** saves
  nothing; the user must then click **Continue** and **Save** on the Services ID page (on an existing
  App ID, likewise the page's own **Save**). Unsaved, sign-in fails **on Apple's page, before any
  login form**: `invalid_client` when the Services ID has no Sign in with Apple configuration,
  `invalid_request` / *Invalid web redirect url* when the Return URL for this Space is missing. Either
  error means the Apple side is unsaved, not that the Weegloo values are wrong.

## Walk the user through it — five blocking inputs

The five values come from the user's **own Apple Developer account** and only the user can produce
them. So when you reach this step, **stop and ask** — and **don't ask bare**. Hand the user the
illustrated walkthrough, which carries a screenshot of every step:

```diff
+ https://docs.weegloo.com/manual/service-users/service-login/apple
```

**Send the link and the facts below — do not retype Apple's menu path.** The page has the clicks in
pictures and is kept current; a path pasted from memory goes stale the next time Apple rearranges its
console. What the page cannot know is *your* values and *this* integration's constraints:

- **The setup needs the Account Holder or Admin role** and a **primary App ID with Sign in with Apple
  enabled** — the Services ID and the private key are both tied to that App ID.
- **The Services ID's Description is what members see** on Apple's sign-in screen ("Use your Apple
  Account to sign in to *Description*"), so suggest the product's name. Apple accepts **unaccented
  English letters only**: Korean, Japanese and accented letters (é, ü) are refused as *Invalid
  description.*, so a non-English product needs its English name there.
- **Send back five values**, each into the `providers` entry:

  | From Apple | Field |
  |---|---|
  | the **Services ID** identifier | `clientId` |
  | the downloaded **`.p8` file's text**, pasted whole | `clientSecret` |
  | the private key's **Key ID** (10 characters, shown under the key name) | `keyId` |
  | the **Team ID** (10 characters, shown next to the team name at the top right of the developer account) | `teamId` |
  | the primary App ID's **Bundle ID**, without the Team ID prefix | `bundleId` |

- **`clientSecret` is the private key itself** — not a client-secret JWT generated from it. Weegloo
  signs that JWT on each sign-in; a wrong value saves fine and then fails at sign-in.
- **Apple lets the `.p8` be downloaded only once**, so say so *before* they create the key. Clicking
  **Done** without downloading still leaves that one download on the key's page; once it is used and
  the file lost, it is revoke, create a new key, and update the `ServiceLogin` with the new Key ID
  and file.

## Account deletion — Apple's server-to-server notification endpoint

When a member deletes their Apple Account or stops using Sign in with Apple for the app, Apple can
notify Weegloo, which then removes that `ServiceUser`. That is the notification endpoint handed over
above, registered on the **primary App ID's** Sign in with Apple configuration (one URL per App ID
group).

- That URL keeps the member's content. **`…/unregister/with-entities`** deletes it with them — choose
  it when the member's rows are private personal data, and say which one you registered.
- The notification is matched to the `bundleId` above — a different App ID's Bundle ID makes Weegloo
  refuse every notification.
- **Developers based in the Republic of Korea must register this endpoint** when they register or
  modify a Services ID, from 2026-01-01 ([Apple's notice](https://developer.apple.com/news/?id=j9zukcr6)).
  For them it is not optional.
- This does not replace the in-app deletion path the app stores require (`weegloo-service-login`).

Then create the `ServiceLogin`: the `providers` entry's **`registrationId`** is `apple`, with the five
values above, plus `defaultRole` and `callbackUrl` per the spine. **Do not** finish with only the
`ServiceUserRole` created and the values written off as "add later" — a role with no `ServiceLogin` is
**blocked-pending-input**, so end the turn by *asking for the five values*, not by reporting Apple
sign-in as done.
