# Web

A live, logged-in web browser in Herdr's side panel. The panel shows a browser bar (back, forward,
reload, an address field, widen, open in Chrome, and a Chrome profile button) over the real page,
drawn from a headless Google Chrome that uses the cookies of the person's own Chrome profile. They
click, scroll, select, type and fill forms in it as in Chrome. Each Herdr tab has its own page, and
Cmd+click on an http(s) link in a terminal opens the panel on that tab's page and loads the link.

![Web](preview.png)

## What you see

The mod is one block, `web`, in the side panel's stack. Top to bottom, at full width:

- **The bar**, 36 px tall, `px 6`, `gap 2`, a 1 px `border` line under it. Left to right:
  - `←`, `→`, `↻`: buttons 26×24 px, radius 6, text 14 px in `muted`; hover `hover` background and
    `foreground` text. A disabled button is `dim` at opacity 0.4. `←` needs history behind,
    `→` history ahead, `↻` a page.
  - The address field fills the rest: a 26 px row with `px 4` around an `Input` 26 px tall, text
    12 px, placeholder `Address or search`.
  - `⤢` (widen) and `⤴` (open in Chrome), same buttons. `⤢` is enabled when the layout has a `panel`
    node; `⤴` when the page has an http(s) address.
  - A 4 px gap and the profile button: the profile's name and `▾` (10 px), max width 104 px,
    height 24, `px 7`, `gap 4`, radius 6, 1 px `border`, `raised` background, text 12 px `muted`,
    the name cut short before the `▾`. It shows only when Chrome lists profiles.
- **The profile menu**: a Popover under the button, right edges aligned (`anchor("top_right")`),
  4 px below it. 240 px wide, `p 5`, radius 10, 1 px `border`, `popover` background, `shadow_md`,
  text 12.5 px. A 24 px title row `Chrome profile` (11 px, `dim`), then one 30 px row per profile
  (`px 8`, `gap 8`, radius 7, `hover` on hover, at most 12 rows showing, the rest scroll, at most 50
  profiles), the current one with `✓` (11 px, `accent`) in a 12 px column at the right. Rows whose
  names repeat show the name (max 110 px) and a second key after it, 11 px `dim`: the account email,
  or the profile's folder when the row has no email or shares it. A 1 px `border` divider (`mx 7`,
  `my 4`), then the row `Bring logins from Chrome`.
- **The page area** fills the rest, background `#ffffff`, clipped. It holds the page's frames as up
  to 3 stacked images, newest on top, each at its frame's CSS size from the top left. Over them, as
  needed:
  - Loading: a 2 px `accent` segment at the top, 30% of the width (at least 24 px), sliding left to
    right every 1400 ms.
  - A tab with no page: a `background` panel over the area, `p 16`, `gap 16`, with
    `Type an address, or Cmd+click a link in the terminal.` (13 px, `muted`), then
    `Recent addresses` (11 px, `dim`, `px 8`, `pb 4`) and up to 8 rows (`px 8`, `py 5`, radius 6,
    12 px, `hover` on hover) showing each address without `http(s)://`, cut short.
  - A restart: a pill centered 10 px from the top (`px 10`, `py 4`, radius 6, `popover`, 1 px
    `border`, `shadow_md`, 12 px): `Switching profile… pages will reload.`,
    `Bringing logins from Chrome… pages will reload.`, `Adjusting sharpness… pages will reload.` or
    `The browser closed. Reopening…`. It stays until the next frame.
  - A failure: a `background` panel over the area, `p 16`, `gap 12`: `The browser didn't open.` or
    `Couldn't use this profile's logins.` (13 px), and a `Try again` button (28 px tall, `px 12`,
    radius 6, `solid` background, `solid_foreground` text, 12 px).
  - Strips at the bottom, 28 px each, `px 10`, `popover` background, a 1 px `border` line on top,
    12 px. While a login popup shows: `Login window` (`muted`) and a `Close window` button (22 px
    tall, `px 10`, radius 6, 1 px `input` border, `raised`). Above it, for 10 s after a finished
    download: `↓ <file name>` cut short, then `· Show in Finder` in `accent`; the whole strip
    highlights on hover.
- **Page dialog** (a Herdr dialog, modal, 420×200 px; 420×250 for a prompt): `popover` background,
  `p 18`, `gap 12`, 13 px. Title 15 px semibold: `This page says`, or `Leave this page?` for a
  beforeunload. The page's message in `muted`, scrolling when long. A prompt adds a field 32 px tall
  (`px 10`, radius 8, 1 px `accent` border, `background`, 12.5 px) with the default text selected.
  Buttons at the right, 32 px tall, `px 14`, radius 8, 12.5 px: the last one is primary (`solid`),
  the others `raised` with an `input` border. alert: `OK`. confirm and prompt: `Cancel`, `OK`.
  beforeunload: `Stay`, `Leave`.
- **Dropdown list** (a Herdr popup) under the clicked `<select>` at its width (160 to 420 px), height
  `min(320, options × 26 + 8)`; above the select when it doesn't fit below but fits above; kept
  inside the page area. `popover` background, `p 4`, 12.5 px. Rows 26 px (`px 6`, `gap 6`, radius 5):
  the keyboard's row on `selected`, disabled options `dim` at opacity 0.5, the selected option with
  `✓` (11 px, `accent`) in a 14 px column.
- **Right-click menu** (a Herdr popup) at the pointer, 200 px wide, height rows × 26 + separators ×
  9 + 8: placed as a dropdown list is for a zero-size rect at the press, so under the pointer, above
  it when it doesn't fit below but fits above, kept inside the page area. `popover` background,
  `p 4`, 12.5 px. Rows 26 px (`px 8`, radius 5): the keyboard's row on `selected` (none until ↑ or
  ↓), `hover` on enabled rows, disabled rows `dim` at opacity 0.5; a separator is a 1 px `border`
  line (`mx 6`, `my 4`). The rows, in order, each only when it applies: `Open link`,
  `Open link in Chrome`, `Copy link address` on a link; `Copy image address` on an image; `Cut` in a
  text field with text selected, `Copy` with text selected, `Paste` in a text field; then, after a
  separator when any came before, `Back` (disabled without history behind), `Forward` (disabled
  without history ahead) and `Reload`.

Root: a column with the theme's `background`, `foreground` text, 13 px.

## How it behaves

The Web shows no agent status. Everything here is about the shown Herdr tab's page.

- **Showing.** The page is live when the window is visible, the `panel` node is not hidden and the
  `panel-body` stack's active child is `web`. Otherwise the daemon pauses it. The view checks this
  on every render and every second.
- **Cmd+click** on an http(s) link in a terminal: the link handler writes the link for the clicked
  tab, selects `web` in `panel-body` and shows `panel`. The panel loads it on that tab's page. A host
  in `config.json`'s `exclude` (default `meet.google.com`, `zoom.us`, `teams.microsoft.com`, each
  with its subdomains; `*.x` means subdomains only) passes to the next handler. So does a
  `localhost`, `127.0.0.1`, `0.0.0.0` or `*.local` link from a terminal on another machine, and any
  link when the layout has no `web` block. A link older than 60 s is ignored when the panel starts.
- **Address field.** Enter loads what was typed: `http(s)://…` as is; `localhost…` or `host:port…`
  as `http://`; anything with a dot and no space as `https://`; anything else as
  `https://www.google.com/search?q=<encoded>`. Then the page takes the keyboard. The field follows
  the page's address unless it has the keyboard. Opening the panel on a tab with no page puts the
  keyboard in the field. A recent address opens on click.
- **Buttons.** `←` and `→` move through the page's history (never back to the blank start), `↻`
  reloads. `⤢` sets the `panel` node to weight 3 and remembers its px width; pressed again, it goes
  back to that width (368 px if none was saved). `⤴` opens the page in the person's Chrome
  (`open -a "Google Chrome" <url>`); under a login popup, the tab's own address.
- **Profile menu.** A press on the profile button opens it; a press outside or Esc closes it. Picking another
  profile switches every tab to that profile's logins: Chrome restarts and the open pages reload at
  their address and scroll. Before any pick, the Web pins Chrome's last used profile (else the first
  one listed). `Bring logins from Chrome` copies the cookies again if Chrome's file is newer than the
  last copy, restarting Chrome and reloading pages if it runs; if nothing is newer, a notification:
  `Nothing new in Chrome yet. It can take up to 30 s to save a login; try again in a moment.`
- **The page.** A left or right press on it gives it the keyboard and goes to the page; moves, drags
  (a left drag keeps following outside the area until release) and the wheel too. Scrolling moves the
  frames at once when the page's root scrolls, and snaps to the real frames 250 ms after the last
  wheel; a gesture an inner scroller takes is not moved. Typed text, Option-composed characters and
  dead keys type into the page. Cmd+C and Cmd+X copy the page's selection (Cmd+X then deletes it),
  Cmd+V pastes the clipboard's text. Cmd+A, Cmd+Z, Shift+Cmd+Z and Cmd with arrows or Backspace act
  as on a Mac text field. Keys bound in keys.json's `global` or shown layout section stay with
  Herdr, unless bound to `terminal`; so do Cmd shortcuts the page doesn't take.
- **Keys** (`mod:web`): `cmd-l` focuses and selects the address field, `cmd-r` reloads, `cmd-[`
  back, `cmd-]` forward. `pane.go` can give the Web the keyboard (`"focusable": true`): the page if
  the tab has one, else the address field.
- **Tabs.** Switching Herdr tabs swaps the page: the old one pauses, the new one shows as it was
  left. A tab with no page shows the empty state. A closed Herdr tab's page closes and is forgotten.
- **Frames.** The page streams JPEG frames while it changes, and 150 ms after the last one a sharp
  PNG still replaces it. While the panel doesn't have the keyboard and there was no input for 1 s,
  at most 10 frames per second reach the panel.
- **Loading.** The bar slides while the main frame loads. A network error shows Chrome's own error
  page with the address asked for.
- **Page dialogs.** Enter or the last button answers OK (Leave); Esc, the other button or closing
  the dialog answers Cancel (Stay). A dialog from a page that is not shown waits and opens when its
  tab is shown. A page's 4th dialog within 5 s, and every one for 10 s after, is answered Cancel
  without showing (never a beforeunload).
- **Dropdowns.** A click on a plain `<select>` opens the list right after the press. ↑ and ↓ move
  over enabled options, Enter or a click picks (picking the selected one changes nothing), Esc
  closes without a change. The page gets `input` and `change` events.
- **Copy buttons.** What a page copies itself reaches the Mac's clipboard: the text of
  `navigator.clipboard.writeText`, the first `text/plain` item of `navigator.clipboard.write`, and a
  trusted `copy` or `cut` event (`execCommand("copy")`): the page's own data when it prevented the
  default, else the selection. Only for the page on screen, within 5 s of a press or a key down the
  panel sent it; otherwise it stays only in the Web's own clipboard, which is what a page's own
  paste button reads. Script-made copy events count for nothing.
- **Right-click.** A right press on the page that the page leaves to the browser (its
  `contextmenu` is not prevented) opens the menu within 1 s of the press. `Open link` loads the link
  in this tab's page; `Open link in Chrome` opens it with `open -a "Google Chrome" <url>`;
  `Copy link address` and `Copy image address` copy the address; `Cut`, `Copy` and `Paste` do what
  Cmd+X, Cmd+C and Cmd+V do; `Back`, `Forward` and `Reload` do what the bar's buttons do. ↑ and ↓
  move over enabled rows, Enter or a click picks, Esc closes. A newer menu or a dropdown list
  replaces it, and the reverse.
- **File inputs.** The macOS file picker (Herdr's `pickFiles`, multiple when the input allows);
  Cancel leaves the input as it was.
- **Login popups.** A window the page opens with `window.open` that keeps its opener shows in place
  of the page, with the `Login window` strip. When it closes (by itself, `Close window`, or the page
  navigating), the page returns. One at a time; other new windows and `target="_blank"` links load
  in the page itself.
- **Downloads.** Saved to `~/Downloads` under a free name (`a.pdf`, `a (1).pdf`…). A notification
  `Download complete` (or `Download failed`) with the file name; the strip for 10 s, and a click on
  it reveals the file in Finder (`open -R`).
- **Failures.** If the daemon or Chrome fails, the failure panel shows. `Try again`, opening the
  panel again, a new link, or a profile pick retries. A lost connection is retried once, after 1 s,
  before the failure shows.
- **Restarts.** Chrome restarts on a profile switch, a refresh with new cookies, a scale change, or a
  crash (then it comes back when a page is next shown). Pages reload at their address and scroll.
- **Scale.** The page renders at the screen's backing scale × Herdr's zoom. When that changes (zoom,
  or another screen when the window becomes active), the new scale is tried in place; the screencast
  ignores it, so Chrome restarts at the new scale.
- **Hidden pages** are Chrome background tabs: slowed down, sound still playing.
- **Limits.** At most 6 live pages (the one seen longest ago closes first); a page unseen for 30 min
  closes; both keep its address and scroll and reopen it there; a page playing its own audio or video
  is never closed by them. Chrome quits 30 s after its last page; the daemon 30 s after its last
  connection.

## Built from

**Layout** (the person's own). Root `"link_handlers": ["web"]`. A column `panel` (`"size": {"px":
368}`, `"min": 280`, `"max": 1600`) holding a stack `panel-body` whose children include
`{"id": "web", "type": "block", "content": {"mod": "web"}}`. A button that toggles it, for example in
the better-tabs mod's `props.buttons`:
`{"id":"web","label":"Web","icon":"mods/web/globe.svg","group":"panels","action":{"type":"panel","container":"panel","stack":"panel-body","target":"web"}}`.
The ids `panel`, `panel-body` and `web` are fixed in the code.

**keys.json**: `"mod:web": {"cmd-l": "web.address", "cmd-r": "web.reload", "cmd-[": "web.back", "cmd-]": "web.forward"}`.

**The mod folder `mods/web/`:**

- `mod.json`: `{"place":"none","focusable":true,"link_handlers":[{"kind":"url","pattern":"^https?://"}]}`.
- `config.json`: `{"exclude":["meet.google.com","zoom.us","teams.microsoft.com"]}`.
- `package.json`: `"type": "module"`, dependency `ws` ^8.23 (the daemon's only one); scripts
  `test` = `node --test "test/unit/**/*.test.{js,mjs}"`, `test:integration` =
  `node --test --test-concurrency=1 "test/integration/**/*.test.{js,mjs}"`.
- `globe.svg`: the button's icon. 16×16, viewBox 24, `stroke="currentColor"`, width 2, round caps:
  a circle r 9 at the center, a horizontal line `M3 12h18`, and a lens-shaped meridian
  `M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z`.
- `main.js`: the view. One copy with no props is the panel. Copies opened as overlays get
  `props().role`: `"dialog"` (props `tab, type, message, defaultPrompt, token`), `"select"`
  (props `tab, token, options:[{label, disabled}], selected`) or `"menu"` (props `tab, token,
  items:[{label, disabled} | {separator: true}]`); they only draw and answer (`ui/overlays.js`),
  with no daemon and no loops. The panel writes a page's copy to the clipboard and runs a menu
  pick's row itself (`cx.write_to_clipboard`, `cx.read_from_clipboard`). The panel runs four
  loops: daemon events, the send pump, `nextCommand()`, and a 1 s timer (window visible and active,
  closed tabs, overlay answers, keyboard focus).
- `link.js`: `handleLink(click)`. Reads `config.json` (`readTextFile`), decides with
  `lib/route.js`, then `setShared("web.nav", {seq: Date.now(), tab, url})`,
  `run("layout.select", {stack: "panel-body", child: "web"})`, `run("layout.show", {id: "panel"})`,
  and returns `"handled"`; else `"pass"`.
- `lib/`: logic with no Herdr imports, tested in Node. `panel.js` (what to send, in order: profile,
  focus, show or hide, the link, user ops and answers, then forgets; tab memory; failure and
  restart state), `client.js` (daemon client over Herdr's `websocket` module: launch, connect,
  `hello`, requests with ids and a 30 s timeout, fire-and-forget input), `runtime.js` (wires
  `exec` and `cx.timer`), `input.js` (pointer, wheel and keys to ops, one move and one wheel in
  flight, wheel deltas summed meanwhile), `keys.js` (key translation; which keys Herdr keeps),
  `reply.js` (dialogs, select lists, the right-click menu, file picks and their answers),
  `menu.js` (the menu's rows and what each does), `clip.js` (whether a page's copy reaches the
  clipboard), `scroll.js` (optimistic scroll), `layers.js`, `extras.js`, `address.js`,
  `profile.js`, `rules.js`, `route.js`, `tabs.js`, `view-state.js`, `width.js`.
- `ui/`: `bar.js`, `page.js`, `empty.js`, `strip.js`, `overlays.js`, and `copy.js` with every
  string the person sees (listed under What you see and How it behaves).
- `daemon/`: the Node daemon (below).

**Herdr functions**: `props`, `checking`, `nextCommand`, `exec`, `settings` (zoom), `theme`,
`shared`/`setShared`, `layout`, `focused` (`.tab`), `spaces` and `machines` (closed tabs; a remote
machine's tabs are kept while it is not ready), `window` (`visible`, `active`), `keys`,
`openOverlay`/`closeOverlay`, `notify`, `pickFiles`, `home`, `run`; in `link.js` also `readTextFile`
and `appHome`. Elements: `View`, `div`, `image` from `gpui-kit`; `v_flex`, `h_flex`, `InputState`,
`Input`, `Popover`, `ScrollHandle` from `gpui-base`. Commands: `layout.select`, `layout.show`,
`layout.resize {id: "panel", weight: 3}` and `{id: "panel", px}`.

**Herdr state**: shared `web.nav` `{seq, tab, url}`; `web.profile` (the chosen profile dir);
`web.reply` `{seq, kind: "dialog"|"select"|"menu", tab, token, accept?, text?, index?}` (written by
the overlay copies, taken once per seq by the panel); `web.refresh` `{seq}` (the menu's refresh). The
panel's `localStorage`: `navSeq`, `tabs` (`{[tab]: {url, title, at}}`), `recent` (at most 8, newest
first), `narrowPx`.

**Programs the view runs**: `node <appHome>/mods/web/daemon/start.mjs` (20 s timeout; its last
stdout line is `{"port":…,"secret":"…"}`); `/usr/bin/osascript -l JavaScript -e
'ObjC.import("AppKit"); $.NSScreen.mainScreen.backingScaleFactor'` (5 s timeout; read at start and
when the window becomes active); `open -a "Google Chrome" <url>`; `open -R <path>`.

**The viewport**: the page area's size from `on_size_change` (window px) over Herdr's zoom, rounded,
is the page's CSS size; `dpr` = backing scale × zoom. Pointer points are `local_position / zoom`,
wheel deltas `-delta / zoom`. Each frame image is drawn at `w`×`h` (its pixels over `dpr`), so it
lands 1:1 on the screen.

**The daemon** (`daemon/`, Node, ES modules):

- `start.mjs`: reuses a running daemon (`daemon.json` and `ps` shows that pid runs `main.mjs`), else
  takes `start.lock` (a dir; stale after 15 s), spawns `node --disable-sigusr1 main.mjs` detached,
  without `NODE_*`/`DYLD_*` variables, stdout and stderr to `daemon.log` (cut at 1 MB), and waits up
  to 10 s for `daemon.json`. Prints one JSON line.
- `main.mjs`: refuses to run with the Node inspector open; makes the dirs (700); empties `.frames/`;
  kills a stale Chrome from `chrome.pid` only if its command line contains `herdr-web/profiles/`;
  a 32-byte random hex secret; the server; `daemon.json` `{pid, port, secret}` written mode 600
  through a temp file and a rename. Stops on SIGTERM, SIGINT, idle or a crash: removes
  `daemon.json`, closes the server, pages and Chrome, empties `.frames/`.
- `server.mjs`: `ws` server on `127.0.0.1`, OS port, `maxPayload` 262144. A connection needs the
  path exactly `/<secret>` (compared as SHA-256 digests with `timingSafeEqual`; else 401, the path
  never logged) and the peer check (else 403). Every op is validated; one connection's ops run in
  arrival order. A `hello` with a `view` that another connection has closes that one (code 4000).
  Exits 30 s after the last connection closes.
- `auth.mjs`: the peer check. `/usr/bin/lsappinfo info -only pid -app Herdr` gives Herdr's pid;
  `/usr/sbin/lsof -nP -iTCP@127.0.0.1:<port> -sTCP:ESTABLISHED -Fpn` must show this daemon on the
  server end and exactly one owner of the client end, that pid; its first `txt` file
  (`lsof -nP -a -p <pid> -d txt -Fn`) must be `/Applications/Herdr.app/Contents/MacOS/Herdr`.
- `browser.mjs`: the one Chrome. Start: list profiles, copy cookies if Chrome's file is newer,
  launch, check that `Storage.getCookies` returns cookies when the copy had rows (else delete the
  copy and fail `profile`). Restarts for `profile`, `refresh`, `scale`; reports `crash`. Stops 30 s
  after the page count reaches 0.
- `chrome.mjs`: spawns `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` with
  `--user-data-dir=<state>/profiles/<dir>`, the flags below, `--disk-cache-dir=<cache>`,
  `--force-device-scale-factor=<dpr>` when not 1, and `about:blank`; stdio
  `["ignore", "ignore", "pipe", "pipe", "pipe"]`: CDP as NUL-terminated JSON, written to fd 3 and
  read from fd 4. Probes with `Browser.getVersion`. Calls time out after 30 s. Close: `Browser.close`,
  SIGKILL after 2 s.
  Flags: `--headless=new --remote-debugging-pipe
  --disable-features=KeychainKeyProviderUserDataDirProtection --disable-background-networking
  --disable-component-update --disable-sync --disable-default-apps --disable-domain-reliability
  --disable-client-side-phishing-detection --metrics-recording-only --no-first-run
  --no-default-browser-check --disable-extensions --disable-breakpad --disk-cache-size=104857600
  --window-size=1280,2000 --disable-blink-features=AutomationControlled`.
- `profiles.mjs`: profiles from Chrome's `Local State` (`profile.info_cache`: `name`, and
  `user_name` as `email`; `Default` first; `profile.last_used`). The cookie copy: open
  `~/Library/Application Support/Google/Chrome/<dir>/Cookies` read-only, `node:sqlite` `backup()` to
  `Default/Cookies.tmp`, delete every Google account host's rows (`google.com`, `google.<cc>`,
  `google.co.<cc>`, `google.com.<cc>`, `youtube.com`, with subdomains), insert the previous copy's
  Google rows (read as BigInt, only if the `meta` version matches), `PRAGMA quick_check`, chmod
  600, rename over `Default/Cookies`; write `.synced-at`. Up to 3 tries.
- `pages.mjs`: one page per Herdr tab; at most 6 live; a 60 s sweep closes pages unseen for 30 min
  (never a shown one, never one where an unmuted `<audio>`/`<video>` with volume plays); a closed
  page keeps `{url, scrollY}` and reopens there, restoring the scroll at its first load event;
  restart hooks close and reopen pages; downloads.
- `page.mjs`: one tab's CDP target. See the CDP calls below.
- `front.mjs`: which tab of Chrome's window is in front (a blank parking tab when no page is shown).
- `popups.mjs`: a browser-level auto-attach that pauses new windows and hands each login popup to
  the page that opened it.
- `children.mjs`: out-of-process iframes and dedicated workers attach paused, get the user agent
  override and the same auto-attach, then resume.
- `inject.mjs`: the hooks every document gets (the `<select>` one, the clipboard one, the
  right-click one), the parsers of what they send, and the expression that applies an option.
- `frames.mjs`: frame files `<tag>-<n>.jpg|png` in `.frames/` (mode 600), the newest 16 per page,
  a new name every frame; image size from the JPEG or PNG header; the echo filter; the slow gate.
- `downloads.mjs`, `health.mjs`, `harden.mjs`, `paths.mjs`, `pipe.mjs`, `errors.mjs`.

**The protocol** (WebSocket text frames, JSON). Request `{id?, op, …}`; with an id the answer is
`{id, ok: true, …}` or `{id, ok: false, error: {code, message}}`, codes `bad_request`, `not_ready`,
`browser`, `profile`. `tab` is a string of 1 to 256 chars; `url` must be http(s). Ops: `hello
{view}` → `{profiles: [{dir, name, email?}], lastUsed, profile}`; `profile {dir}` → `{restarted}`;
`refresh` → `{copied}`; `show {tab, width, height, dpr, url?, nav?}` → the page's state (creates the
page: its saved state wins over `url`; `nav: true` loads `url` now); `hide`; `focus {on}`; `nav {tab,
url}`; `back`, `forward`, `reload`, `forget {tab}`; `mouse {tab, type, x, y, button, buttons,
clickCount, modifiers}`; `wheel {tab, x, y, dx, dy, modifiers}`; `key {tab, type, key, code, keyCode,
text?, unmodifiedText?, modifiers, commands?}`; `text {tab, text}`; `copy {tab}` → `{text}`; `dialog
{tab, accept, text?}`; `select {tab, token, index}`; `files {tab, token, paths}`; `closePopup {tab}`.
Viewport clamped to 100..4096 CSS px, `dpr` 1..4. Modifiers: Alt 1, Ctrl 2, Cmd 4, Shift 8. Events
(only for the tab a connection shows): `frame {tab, path, seq, w, h, sy, still}` (`path` under
`mods/web/.frames`), `state {tab, url, title, loading, canBack, canForward, maxY, popup}`, `dialog
{tab, type, message, defaultPrompt}`, `select {tab, token, options, selected, rect}`, `filechooser
{tab, token, multiple}`, `clip {tab, text}` (a page's own copy, at most 1 MiB of UTF-8), `menu {tab,
token, link, image, selection, editable}` (a right-click: http(s) addresses of at most 4096 chars or
null, the selection cut to 4096 chars or null), `download {name, path, state}`, `chrome {state,
reason?, code?}`.

**CDP calls that matter:**

- Router, once per Chrome: `Target.setAutoAttach {autoAttach: true, waitForDebuggerOnStart: true,
  flatten: true, filter: [{type: "page"}]}`; a paused window whose `openerId` is a page and
  `canAccessOpener` is true is adopted as its login popup; anything else gets
  `Runtime.runIfWaitingForDebugger`.
- Open: `Target.createTarget {url: "about:blank"}`, `Target.attachToTarget {flatten: true}`; then
  `Page.enable`, `Runtime.enable`, `Runtime.addBinding {name}` for `__herdrWebSelect`,
  `__herdrWebClip` and `__herdrWebMenu`, `Page.addScriptToEvaluateOnNewDocument` (the select, clip
  and menu hooks), `Page.setInterceptFileChooserDialog {enabled: true}`; the user agent probe
  (`Page.navigate` to `chrome://version/`, then
  `navigator.userAgentData.getHighEntropyValues([...])`), `Network.setUserAgentOverride {userAgent,
  userAgentMetadata}` with `HeadlessChrome` replaced by `Chrome` and the brand by `Google Chrome`;
  `WebAuthn.enable {enableUI: false}`; `Target.setAutoAttach {autoAttach: true,
  waitForDebuggerOnStart: true, flatten: true}` on the page session; `Page.navigate about:blank`;
  `Target.setDiscoverTargets {discover: true}`; `Page.getFrameTree`.
- Show: `Target.activateTarget`, `Emulation.setFocusEmulationEnabled {enabled: true}`,
  `Emulation.setDeviceMetricsOverride {width, height, deviceScaleFactor: 0, mobile: false}`,
  `Page.startScreencast {format: "jpeg", quality: 80, everyNthFrame: 1, maxWidth: ceil(width*dpr)+2,
  maxHeight: ceil(height*dpr)+2}`, `Page.screencastFrameAck` on every frame, before writing it;
  150 ms after the last delivered cast, `Page.captureScreenshot {format: "png", fromSurface: true,
  optimizeForSpeed: true}`.
- Hide: `Page.stopScreencast`, `Emulation.setFocusEmulationEnabled {enabled: false}`, and the
  parking tab in front (`Target.createTarget {url: "about:blank", background: true}` once, then
  `Target.activateTarget`).
- Input: `Input.dispatchMouseEvent` (`mouseWheel` with `deltaX`/`deltaY` for the wheel),
  `Input.dispatchKeyEvent` (`keyCode` fills `windowsVirtualKeyCode` and `nativeVirtualKeyCode`;
  `commands` such as `selectAll`, `undo`, `moveToBeginningOfLine`), `Input.insertText`.
- Navigation: `Page.navigate`, `Page.reload {ignoreCache: false}`, `Page.getNavigationHistory` and
  `Page.navigateToHistoryEntry`.
- State: `Page.frameNavigated`, `Page.navigatedWithinDocument`, `Page.frameStartedLoading`,
  `Page.frameStoppedLoading`, `Target.targetInfoChanged`; `Runtime.evaluate` of `[root scroll range,
  document.title]` (range 0 when the root's `overflow-y` is hidden or clip), again at most every
  500 ms while the wheel turns.
- Asks: `Page.javascriptDialogOpening` → `Page.handleJavaScriptDialog {accept, promptText}` on the
  session that raised it; `Runtime.bindingCalled` of the select hook → `Runtime.evaluate` of the
  apply expression in that `contextId`, of the clip and menu hooks → a `clip` or `menu` event;
  `Page.fileChooserOpened` → `DOM.setFileInputFiles {files, backendNodeId}`.
- Downloads: `Browser.setDownloadBehavior {behavior: "allowAndName", downloadPath:
  <state>/downloads, eventsEnabled: true}`, `Browser.downloadWillBegin`, `Browser.downloadProgress`;
  the file moves to `~/Downloads` by hard link (or an exclusive copy across volumes), never over an
  existing file.

**Paths**: state `~/Library/Application Support/herdr-web/` (700: `daemon.json`, `daemon.log`,
`chrome.pid`, `start.lock/`, `profiles/<dir>/` as Chrome's user data dir with `Default/Cookies` and
`.synced-at`, `downloads/`); cache `~/Library/Caches/herdr-web/` (100 MB); frames
`~/.config/herdr-app/mods/web/.frames/` (700, files 600, gitignored), which the view reads as
`mods/web/.frames/<file>`.

## Watch out

- **Folder and home are fixed.** The daemon writes frames to `~/.config/herdr-app/mods/web/.frames`,
  and the view loads `<appHome>/mods/web/daemon/start.mjs` and opens overlays of mod `web`. Herdr's
  `image()` only reads inside its home. Rename the mod and the panel stays blank.
- **Write `mod.json` first** in a new mod folder. If Herdr sees the other files first, it docks the
  mod into the layout. Add `link_handlers` to `mod.json` last: from then on Herdr sends link clicks
  to the mod.
- **Never `Browser.setWindowBounds`.** Headless Chrome keeps a window at least 500 CSS px wide, and a
  window resize that lands after the override puts the cast back at the window's size. Size each
  surface with `Emulation.setDeviceMetricsOverride` and `deviceScaleFactor: 0`, and set the scale
  with `--force-device-scale-factor`.
- **Screencast max size.** Below the surface's pixel size, Chrome rescales every frame by a fraction
  of a pixel and the page blurs. Chrome ceils the surface (841 px for 700 × 1.2).
- **Frame size.** A frame's CSS size is its own pixels over `dpr`; a cast says 368.333 where a still
  says 368. Layers within 1 CSS px are the same size; a bigger change starts a new stack. With one
  layer the panel blinks white; keep 3.
- **image() caches by path.** Every frame needs a new file name. Keep the newest 16 files per page
  and delete the older ones, so the layers on screen still have theirs.
- **The echo.** After a still, Chrome sends one more cast with the old pixels. Drop a cast whose
  SHA-1 matches the last cast while a still is on top.
- **Stale sizes.** The first casts of a tab back from the background, or of a page that another new
  tab pushed back, can come at the window's shape (401 CSS px for 800; 403×602 px). Drop casts more
  than 2 CSS px off the viewport; after 400 ms send the override again, take a still and accept what
  comes.
- **Tab order.** Create a page's tab in front (`background: true` gave a stale first width), then
  activate the shown page again, or the parking tab when none is shown, and send its override again.
  Close a shown page only after parking, or Chrome activates a hidden neighbour and stops
  throttling it.
- **Hidden means background.** Focus emulation off plus another tab in front makes Chrome throttle
  the page (measured about 0.8% CPU for the Chrome tree with the panel closed), and its sound keeps
  playing. Never `--mute-audio`.
- **Login popups** are windows of their own: never activate one (that crashed Chrome in a probe),
  park the main window's tabs behind it instead. Set the popup up while it is paused (user agent,
  `WebAuthn.enable`, child auto-attach), then resume it, so its first request already says Chrome.
- **Passkeys.** Without `WebAuthn.enable {enableUI: false}` on every surface, a pending passkey
  request blocks the page's input. Log a failure once per daemon, not once per page.
- **The user agent.** Headless Chrome says `HeadlessChrome`, also in cross-site iframes and
  workers, which are targets of their own: auto-attach them paused, override, auto-attach their
  children, and always resume (bound each step to 2 s). Service workers are not covered. Add
  `--disable-blink-features=AutomationControlled`, or `navigator.webdriver` is true.
- **JS dialogs block replies.** While a dialog is open, `Page.navigate` (beforeunload),
  `Runtime.evaluate`, the metrics override and focus emulation don't answer. Never await
  navigation, history or reload; bound reads with 1 s; the answer arrives as a later op on the same
  ordered connection.
- **Dead targets.** Chrome never answers a call on a session whose target went away. Fail pending
  calls of that session at `Target.detachedFromTarget`.
- **Herdr's confirm and prompt mods** can't return Cancel or the typed text. The dialogs are this
  mod's own overlays, answering through shared state. Esc must answer at once, and closing without a
  button must answer Cancel, or the page waits forever.
- **Selects.** Headless Chrome draws no open `<select>` list. The hook catches a trusted left
  `mousedown` on a single-choice select and calls the binding. Open a list only within 1 s of a
  press the panel sent; a page script calling the binding gets index -1. Not in cross-site iframes.
- **File choosers** are intercepted only on the page's own session: not in cross-site iframes.
- **The clipboard.** Headless Chrome's clipboard is its own: `writeText`, `write` and
  `execCommand("copy")` succeed and the Mac's never gets the text. The clip hook wraps
  `Clipboard.prototype.writeText` and `write` (reporting once Chrome's promise resolves, and handing
  the page Chrome's own promise) and listens for trusted `copy` and `cut` on window. The mod writes
  the Mac's clipboard only within 5 s of a press or key down it sent that page: a page script can
  call the binding by itself. Never log the text, not even a bad payload's.
- **The context menu.** Headless Chrome has none, but the page gets a trusted `contextmenu`. A
  window listener added at document start runs after the page's element and document listeners,
  and before the window listeners the page adds: read `defaultPrevented` again once dispatch is
  over (a 0 ms timer), and say nothing when the page took the event. The same goes for `copy`,
  whose data Chrome locks after dispatch: the hook reads it during, and a copy a later listener
  took over reports nothing. Place the menu at the press the panel sent, never where the hook says:
  its coordinates are wrong inside iframes. Open it only within 1 s of a right press. Copy buttons
  and the menu don't work in cross-site iframes or login popups, which get no hooks.
- **Cookies.** Copy with SQLite's online backup from a read-only open, never a file copy. Never
  overwrite the copy under a running Chrome: refresh restarts Chrome and the start copies. Open the
  previous copy read-write to read the Google rows, so SQLite rolls back a hot journal. Chrome's
  times exceed 2^53: read them as BigInt. A wrong decryption key is silent (Chrome loads zero cookies
  and wipes the copy): check `Storage.getCookies`.
- **Google** binds its session to the person's own Chrome (device-bound session credentials): a
  copied Google session is signed out. Never copy Google account hosts; carry the Web's own rows.
- **The Keychain.** `--disable-features=KeychainKeyProviderUserDataDirProtection` keeps it to at most
  one "Chrome Safe Storage" prompt.
- **The person's Chrome** is never written to, closed or signalled. Only kill a Chrome whose command
  line holds `herdr-web/profiles/`.
- **The daemon.** Spawn it detached with its own output file, or the mod's `exec` waits for it.
  Keep the Node inspector shut (`--disable-sigusr1`, a SIGUSR1 listener, no `NODE_*` env). Check the
  peer by the mapped binary (`lsof` `txt`), not `ps -o comm` (argv[0] can be faked). Hot reload
  starts a new connection: the same `view` replaces the old one.
- **Herdr's mod rules.** No `setTimeout` in the mod (give the client `cx.timer`), never keep a `cx`,
  `checking()` before any effect, `close()` has 250 ms. Each loop touches its `cx` first, so a
  reloaded build's old loop ends. The window can hide or the panel close without a render: poll
  every second.
- **Keys.** With the page focused, let Herdr keep keys bound in `global` or the shown layout (not to
  `terminal`), and `mod:web` keys (they arrive through `nextCommand`). Send Option-composed
  characters without the Alt bit, or Chrome takes them as shortcuts. Compare keystrokes in one
  spelling (`cmd-}` is `cmd-shift-]`).
- **Scale.** The in-place scale override doesn't change the screencast's pixels, so every zoom or
  screen-scale change restarts Chrome. Start Chrome with the first shown viewport's `dpr`: a `nav`
  before the first `show` would start it at 1 and cost a restart.
- **Limits:** 6 live pages, 30 min, a 60 s sweep; 16 frame files per page; select lists 500
  options of 200 chars; dialog text 4000 chars; a page's copy 1 MiB of UTF-8 (Herdr's own OSC 52
  cap); menu addresses and selection 4096 chars; 50 profiles; requests 262144 bytes; 32 pending
  select or chooser tokens per page.
- **Assumes** macOS on Apple Silicon, Chrome and Herdr in `/Applications`, Node 22.18+ on 22.x or
  24.2+ as `node` on the login shell's PATH (`import.meta.main`, `node:sqlite` `backup()`), and a
  layout with `panel`, `panel-body` and `web`. The per-tab open or closed panel is the tab bar's job,
  not this mod's. `web.keylog` (no default key) toggles a 20 px debug line with the last key.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/web` passes, and `npm test` passes in the mod's folder.
- Cmd+click an https link in a terminal: the panel opens on the Web and the page loads, signed in
  wherever the person's Chrome is signed in (outside Google).
- The Web button shows and hides the panel.
- Two Herdr tabs with different pages: switching tabs swaps the page, and each comes back at the
  same address and scroll.
- Typing works, with accents from dead keys (´ then e gives é); Cmd+C and Cmd+V copy and paste; a
  `<select>` picks through the list; `alert`, `confirm` and `prompt` answer through the dialog.
- GitHub's copy button next to a clone URL puts the URL on the Mac's clipboard. A right-click on a
  link opens the menu under the pointer; `Copy link address` copies it and `Open link` loads it.
- A "Sign in with Google" popup on a third-party site shows in place with the `Login window` strip,
  and the page comes back signed in.
- A download lands in `~/Downloads` with a notification and the `Show in Finder` strip.
- Scrolling moves at once, and text is sharp when it stops.
- With the panel closed and nothing playing, the headless Chrome's processes stay near 0% CPU; a
  hidden page's sound keeps playing.
- `lsof -nP -iTCP -sTCP:LISTEN` shows only the daemon, on 127.0.0.1, and no Chrome port; a
  connection from a terminal with the right secret gets 403.
- The person's own Chrome stays open and signed in the whole time.
