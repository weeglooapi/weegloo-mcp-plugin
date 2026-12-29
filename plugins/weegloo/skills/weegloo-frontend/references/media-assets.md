# Bulk assets — Media, an asset Content, and the loader

Read this **before writing the loader** of a game, a simulation, a 3D scene, or any page that loads
more than a handful of binary files (models, textures, audio, sprite sheets, video, level data). It
assumes the spine (`SKILL.md`, *Web 5*): why these files are Media and not ZIP entries, and why a
Media URL is never pasted into code, are there, not here.

## What stays in the ZIP

Only what the browser needs before its first Weegloo read, or what a library resolves next to its
own script:

- `index.html`, the JS and CSS bundles, the favicon and web manifest, a few small UI images;
- files a library fetches **relative to its own script** — a decoder's `.wasm` (Draco, Basis / KTX2),
  a worker, a `.wasm` the bundle imports. Leave them where the library looks, or point the library at
  the CDN path it documents.

Everything else the page loads is an asset.

## Model — one Content per file

The wrapper ContentType that `weegloo-create-content-type` describes (*Model relationships as
Refer*): a `Refer → Media` beside the fields the code finds things by. No field is localized.

| Field | Type | Why |
|---|---|---|
| `key` | ShortText, required, `unique` | what the code asks for — `player-model`, `sfx-jump`. Short ASCII, never renamed; the code knows no Media id and no URL |
| `kind` | ShortText, `in: [...]` | `model` / `texture` / `audio` / … — what the loader switches on |
| `group` | ShortText | the scene, level or pack a file belongs to, so a page loads one group and not the whole game |
| `file` | `Refer → Media`, required | the file |

Per-asset settings the loader needs (a scale, a loop flag, a label) are more fields here. A
`manifest.json` inside the ZIP that lists the same things is the redeploy coming back.

## Register the files (you, during the chat)

The files are the ones the project already holds — the user's attachments, `public/` / `assets/` in
the repo — and, where the user supplied none, the art you made for this product (spine, *Web 5*). In
this order, each step one batch of independent calls:

1. **Upload** each file with the `weegloo-upload` MCP — `CreateUpload` with `spaceId`, an absolute
   `filePath` and the `uploadToken` from `cma_IssueUploadToken`.
2. **`cma_CreateMedia`** per Upload. Any file type is accepted; send its real `contentType`
   (`model/gltf-binary` for a `.glb`, `image/ktx2`, `audio/ogg`, `application/octet-stream` when
   nothing fits better).
3. **Wait until every Media is `Published`** — Weegloo publishes it by itself once the file is
   processed (rule `weegloo-media-lifecycle`). A row pointing at a Media that is still processing
   saves without error, and the file never loads.
4. **Create the asset rows**, `file` → the Media's `sys.id`, and **publish them**
   (`weegloo-cda-publish`).

A feature where players upload their own files is something else: the Upload REST API in product
code (`weegloo-upload-api`).

## Read them (the page, at run time)

On the delivery plane, with the token the page already has: CDA with a read-only
DeliveryAccessToken, or the SpaceAccessToken the page carries for Realtime — whose role then also
needs `Read` on this ContentType and on Media, and nothing more. A signed-in member's page reads
ACDA. Which one a product uses is `weegloo-service-architecture`'s decision.

Two reads per group, both projected:

1. **The asset rows** — `…/content-types/{assetTypeId}/contents`, filtered by
   `fields.group.{locale}[eq]=<group>` with the header `X-Weegloo-Advanced-Search: true`,
   `select=sys.id,sys.createdAt,fields.key,fields.kind,fields.file`, `limit=100`; follow `links.next`
   while there is one.
2. **Their Media, by id** — `…/medias?sys.id[in]=<ids>` with `select=sys.id,sys.createdAt,fields.file`,
   one request per 100 rows. Never a search over the Media list (rule `weegloo-api-endpoints` →
   *Media — read by `sys.id` only*).

```js
// group → Map(key → { kind, url }).
// cdaList(): the page's own CDA helper — Bearer token, no Accept header, returns every item by
// following links.next. LOCALE: the Space's default locale code; a filter key needs that segment
// even on a field that is not localized.
async function loadAssetIndex(group) {
  const rows = await cdaList(`/content-types/${ASSET_TYPE_ID}/contents`, {
    [`fields.group.${LOCALE}[eq]`]: group,
    select: 'sys.id,sys.createdAt,fields.key,fields.kind,fields.file',
    limit: 100,
  }, { 'X-Weegloo-Advanced-Search': 'true' });

  const urlById = new Map();
  for (let i = 0; i < rows.length; i += 100) {
    const ids = rows.slice(i, i + 100).map((row) => row.fields.file.sys.id);
    const medias = await cdaList('/medias', {
      'sys.id[in]': ids.join(','),
      select: 'sys.id,sys.createdAt,fields.file',
      limit: 100,
    });
    for (const media of medias) urlById.set(media.sys.id, media.fields.file.url);
  }

  return new Map(rows.map((row) => [
    row.fields.key,
    { kind: row.fields.kind, url: urlById.get(row.fields.file.sys.id) },
  ]));
}

function assetUrl(index, key) {
  const asset = index.get(key);
  if (!asset?.url) throw new Error(`asset "${key}" is missing or not published`);
  return asset.url;
}
```

- **The shapes above are the delivery ones:** a field is the value itself (`row.fields.key`) and the
  Media's URL is `fields.file.url`. A management read, or `locale=*`, returns per-locale buckets
  instead (`weegloo-default-locale`).
- **Read a group when its scene starts and keep the index for the session** — not every group at
  boot, and never on a timer (rule `weegloo-minimal-load`). A file's URL changes only when the file
  is replaced.

## Replacing a file — no deploy

- **In the Weegloo Console:** open the Media, upload another file into it, save. The Media keeps its
  `sys.id`, so every asset row still points at it; Weegloo processes the new file and publishes the
  Media again, and the page gets the new URL the next time it reads the index. A person who may edit
  the Space's Media does this alone — no build, no ZIP, no CDN purge of the site.
- **A Media that shows `Changed` is still serving the old file** — publish it (rule
  `weegloo-media-lifecycle`).
- **From the chat** it is `cma_UpdateOneMedia` with a new Upload — a full replacement, so resend the
  title and description too.
- **Never "replace" a file by creating a second Media, or by deleting the old one.** A second Media
  leaves every row on the old file; a deleted one leaves a `Refer` that resolves to nothing.
- **A new asset** is one more Media and one more published row — also no deploy, as long as the code
  asks for assets by `key` and `group`.

Say so in the completion message, in one line: the game's files live in the Space's Media and can be
swapped in the Console without redeploying the site. Name the files you made yourself.

## Traps

- **A model made of several files breaks.** A `.gltf` with its `.bin` and textures, an `.obj` with
  its `.mtl`, a sprite atlas `.json` with its `.png` find each other by relative path, and as Media
  each file has an unrelated URL. Pack the model into one file (`.glb`), or resolve the siblings
  through the loader's URL hook from the asset index (three.js `LoadingManager.setURLModifier`).
- **Media is another origin than the page.** The media host answers
  `Access-Control-Allow-Origin: *`, so `fetch()` and an engine's own loaders work. An `<img>`,
  `<video>` or `<audio>` element the page itself creates and draws into WebGL, a canvas or Web Audio
  needs `crossOrigin = 'anonymous'` set **before** `src`, or the texture upload throws
  `SecurityError`.
- **A texture takes the plain file URL.** The `/style1`…`/style10` segment returns a resized WebP
  copy — right for a thumbnail in a menu, wrong for a normal map or an exact-size texture.
- **An unpublished row, or one whose Media is still processing, is simply absent** from a delivery
  read — no error, the key is just not there. That is why `assetUrl()` fails by key name instead of
  drawing nothing.
- **Plan limits still apply, to different things:** one file may not exceed the plan's upload limit
  (`WGL429004`), and an Organization holds a plan-set number of Media (`WGL429001`). Handle either as
  the plan-limit rule says — explain, link the pricing page, ask. Do not move the files back into the
  ZIP to get past it.
