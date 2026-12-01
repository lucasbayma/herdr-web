# web

## What it is

A live, logged-in web browser in Herdr's side panel. A small Node daemon drives a headless Google
Chrome with the cookies of your own Chrome profile. The mod draws the page in the panel and passes
your mouse, scrolling and keys to it. Pages work as in Chrome: JavaScript, video, sound, forms, login
popups. Each Herdr tab has its own page, with its own history. Cmd+click on an http(s) link in a
terminal opens it in the panel, on the page of the tab you clicked in.

## Requirements

- macOS on Apple Silicon.
- Google Chrome at `/Applications/Google Chrome.app`.
- Herdr at `/Applications/Herdr.app`. The daemon only accepts connections from the process
  `/Applications/Herdr.app/Contents/MacOS/Herdr`.
- Herdr's home at `~/.config/herdr-app`.
- Node.js 22.18 or later on the 22.x line, or 24.2 or later, as `node` on your login shell's `PATH`.
  On an older Node the daemon does not start, and the panel says "The browser didn't open."

## Install

1. Put the mod at `~/.config/herdr-app/mods/web`. The folder must be named `web`: the code uses that
   path. Write `mod.json` first, so Herdr reads `"place": "none"` before it sees the rest and does
   not dock the mod into your layout:

   ```sh
   mkdir ~/.config/herdr-app/mods/web
   cp <source>/mod.json ~/.config/herdr-app/mods/web/
   cp -R <source>/ ~/.config/herdr-app/mods/web/
   cd ~/.config/herdr-app/mods/web && npm install
   ```

   `<source>` is the mod's folder (`mods/web` in the published repo). `npm install` fetches the
   daemon's one dependency, `ws`.

2. Merge the `mod:web` section into `~/.config/herdr-app/keys.json` (the published repo ships it as
   `keys.json`):

   ```json
   "mod:web": {"cmd-l": "web.address", "cmd-r": "web.reload", "cmd-[": "web.back", "cmd-]": "web.forward"}
   ```

3. Edit your own layout in `~/.config/herdr-app/layouts/`. Herdr's shipped layouts are read-only, so
   clone one first if needed (`herdr-app do layout.clone '{"name":"main","as":"my-layout"}'`). The
   layout needs a side panel: a node with id `panel` that holds a stack with id `panel-body`. Herdr's
   `main` layout has both. These ids, and the block id `web`, are fixed in the code.

   - At the root, send terminal link clicks to the mod. Herdr may add `web` here by itself the first
     time it sees the mod; check the order if you have other link handlers.

     ```json
     "link_handlers": ["web"]
     ```

   - In the `panel-body` stack, add a child:

     ```json
     {"id": "web", "type": "block", "content": {"mod": "web"}}
     ```

   - Add a button that shows and hides the Web. If your tab bar is the better-tabs mod, add this to
     its `props.buttons`:

     ```json
     {"id": "web", "label": "Web", "icon": "mods/web/globe.svg", "group": "panels",
      "action": {"type": "panel", "container": "panel", "stack": "panel-body", "target": "web"}}
     ```

     Without a button, Cmd+click on a link still opens the Web.

   - On the `panel` node, set `"max": 1600`, so ⤢ has room to widen the panel.

4. Check the mod: `herdr-app check ~/.config/herdr-app/mods/web`.

The first time the browser starts, macOS may ask to let Chrome use "Chrome Safe Storage" in the
Keychain. Choose Always Allow. If the panel says "The browser didn't open." meanwhile, press
Try again.

## Using it

- The **Web** button shows and hides the panel with the Web.
- **Cmd+click** an http(s) link in a terminal. The panel opens on the Web and loads the link on the
  page of the tab you clicked in. Hosts listed in `config.json` (`meet.google.com`, `zoom.us`,
  `teams.microsoft.com` and their subdomains) open in your default browser instead. A `localhost`,
  `127.0.0.1`, `0.0.0.0` or `*.local` link from a terminal on another machine also goes to the next
  handler, because it would reach this Mac's server, not that machine's.
- **The address bar** takes an address or a search. A search goes to Google. Enter loads it and gives
  the keyboard to the page. A tab with no page shows the bar and your last 8 addresses; click one to
  open it.
- **The bar's buttons:** `←` back, `→` forward, `↻` reload, `⤢` widen the panel (press again to go
  back to its width before), `⤴` open the page in your own Chrome.
- **The profile button** shows the Chrome profile whose logins the Web uses. Its menu lists your
  Chrome profiles; when two share a name, each row also shows the account's email or the profile's
  folder name. Picking another profile restarts the browser with its logins and reloads every open
  page. **Bring logins from Chrome** copies the cookies again if your Chrome saved anything new. A
  login made a moment ago can take up to 30 s to reach Chrome's file; if nothing is new yet, a
  notification says so.
- **Clicking the page** gives it the keyboard. Typing, accents and dead keys, Cmd+C, Cmd+X, Cmd+V,
  Cmd+A, Cmd+Z and Shift+Cmd+Z work in the page. Herdr's own shortcuts stay with Herdr.
- **Keys** from the `mod:web` section, while the Web has the keyboard: Cmd+L focuses the address bar,
  Cmd+R reloads, Cmd+[ goes back and Cmd+] goes forward. There they win over global bindings of the
  same keys.
- **Page dialogs** (`alert`, `confirm`, `prompt`, "Leave this page?") open as Herdr dialogs. Enter
  answers OK, Esc answers Cancel. After 3 dialogs from one page within 5 s, its next ones are
  cancelled for 10 s, as Chrome offers to do.
- **Dropdowns** (`<select>`) open as a list under the field. ↑ and ↓ move, Enter picks, Esc leaves
  the field as it was.
- **Copy buttons** on a page (GitHub's next to the clone URL, a code block's) copy to the Mac's
  clipboard, as does any copy the page makes itself. Only within 5 s of a click or a key you gave
  that page: a page can't write your clipboard on its own.
- **Right-click** on the page opens a menu at the pointer, unless the page shows its own. On a link:
  `Open link` (in this Web tab), `Open link in Chrome` and `Copy link address`. On an image:
  `Copy image address`. With text selected, `Copy`. In a text field, `Paste`, and `Cut` when it
  has text selected. Then, always, `Back`, `Forward` and `Reload`. ↑ and ↓ move, Enter or a click
  picks, Esc closes it.
- **File inputs** open the macOS file picker.
- **Login popups** (Sign in with Google, GitHub, and so on) show in place of the page, with a "Login
  window" strip and a "Close window" button at the bottom. The page comes back when the popup closes.
  Other new windows and `target="_blank"` links open in the same page.
- **Downloads** go to `~/Downloads`. A file that already exists there is never replaced: the new one
  gets a name like `a (1).pdf`. A notification says when a download completes or fails, and for 10 s
  the bottom of the panel shows "↓ name · Show in Finder".
- If the browser can't start, the panel says "The browser didn't open." (or "Couldn't use this
  profile's logins.") with a **Try again** button. Closing and opening the panel also tries again.

## How logins work

- Each time the browser's Chrome starts, the mod copies the cookies of the chosen Chrome profile, if
  your Chrome's cookie file changed since the last copy. The copy is a read-only SQLite backup of
  Chrome's `Cookies` file. Nothing is ever written in Chrome's own folder, and your own Chrome is
  never closed or signalled.
- Before any choice, the Web uses the profile you last used in Chrome.
- The copy is kept under `~/Library/Application Support/herdr-web/`. The folder is mode 700 and the
  copy is mode 600.
- **Bring logins from Chrome** copies again if Chrome's file changed, then reloads the open pages.
  Chrome can take up to 30 s to save a new login to its file.
- A login you make inside the Web, on a site other than Google, lasts until the next copy replaces
  it. To keep a login, sign in with your own Chrome.

## Google, YouTube and passkeys

- Google binds its session to your own Chrome on this Mac (device-bound session credentials). A
  copied Google session is signed out on the first visit. So the Web never copies the cookies of
  google.com, Google's country domains or youtube.com, or their subdomains.
- Sign in to Google once inside the Web, for each Chrome profile you use there. The Web keeps that
  login across copies and restarts.
- Passkeys can't work in the panel. The passkey sheet (Touch ID, phone) belongs to Chrome's own
  window, and headless Chrome has none. The request stays pending without freezing the page. Use the
  site's "Try another way" (password, code). For sites that accept only a passkey or a security key,
  open the page in your Chrome with ⤴.
- Other sites may start binding sessions to the device the same way.

## Web per Herdr tab (optional)

Each Herdr tab always has its own page. Whether the Web panel is open or closed is up to your tab
bar's panel memory: the `web` mod opens the panel on Cmd+click, and never closes it or switches it
when you change tabs.

To have each Herdr tab remember whether its Web is open, you need a tab-bar mod that remembers the
side panel per tab. The author's local build of better-tabs does it with
`rememberPanels.perTab: ["web"]` and `linkSignal: "web.nav"`. Stock better-tabs remembers panels per
workspace, so with it the Web panel opens and closes per workspace, not per tab.

## Privacy and security

- The mod runs programs: `node` (its daemon), `osascript` (to read the screen's scale), and `open`
  (for ⤴ and "Show in Finder"). The daemon runs Chrome, `lsof`, `lsappinfo` and `ps`.
- It reads files outside its folder: Chrome's `Local State` and the chosen profile's `Cookies`.
- It reaches the network only through the headless Chrome, which loads the pages you open. It has no
  telemetry and no external services of its own. Chrome runs with background networking, sync,
  component updates and crash reports turned off.
- The daemon listens on 127.0.0.1 only. A connection must use a random 64-character secret in its
  path, and the process on the other end must be Herdr's. The secret is in a mode 600 file.
- Chrome is driven through a pipe. There is no `--remote-debugging-port`, and the daemon's Node
  inspector stays shut.
- Cookie values and copied text are never logged.
- The page's frames are image files in the mod's `.frames/` folder (mode 600), at most 16 per page.
  The folder is emptied when the daemon starts and when it stops.
- The headless Chrome holds your logins. Treat it like your browser.

## Resource use

- At most 6 pages stay open. When there are more, the page you saw longest ago closes first.
- A page unseen for 30 min closes. Its address and scroll position are kept, and it reopens there
  when you show it again.
- A page that plays sound from its own `<audio>` or `<video>` is never closed by these two rules. A
  video embedded from another site (YouTube, Loom) doesn't count.
- A hidden page is a background tab: Chrome slows it down, and with nothing playing it uses close to
  no CPU. Sound keeps playing.
- While the panel doesn't have the keyboard and you haven't touched the page for 1 s, the panel shows
  at most 10 frames per second of it.
- Chrome quits 30 s after its last page closes, so it can stay up to 30 min 30 s after you stop
  looking, or longer while a page plays sound.
- The daemon quits 30 s after its last connection closes. Once you have used the Web, the panel stays
  connected while Herdr is open, even with the panel closed.
- Chrome's cache is `~/Library/Caches/herdr-web/`, limited to 100 MB.

## Limitations

- Passkeys and security keys don't work in the panel (see above).
- Service workers still report `HeadlessChrome` as their user agent.
- `<select>` lists and file pickers inside cross-site iframes don't open.
- Inside cross-site iframes and login popups, copy buttons don't reach the Mac's clipboard and a
  right-click opens no menu, as `<select>` lists there don't open.
- A page's own paste button reads the Web's clipboard, which holds only what pages copied in the
  Web, not the Mac's. Cmd+V and the menu's `Paste` paste the Mac's.
- Moving Herdr to a screen with another scale, or changing Herdr's zoom, restarts the browser and
  reloads the pages.
- A login popup is not slowed down while it is open, even with the panel hidden.
- There are no browser tabs, extensions, DevTools, printing, camera or microphone, and no saved
  passwords: only cookies come from Chrome.

## Uninstall

1. Remove the layout edits (the button, the `web` block, `"web"` in `link_handlers`) and the
   `mod:web` section of `keys.json`. The daemon quits 30 s after the panel's copy goes away.
2. Delete `~/.config/herdr-app/mods/web/`.
3. Delete `~/Library/Application Support/herdr-web/` and `~/Library/Caches/herdr-web/`.

## Development

In the mod's folder:

- `npm test` runs the unit tests. They need no Chrome.
- `npm run test:integration` runs the daemon's tests against a real Chrome from
  `/Applications/Google Chrome.app`, on temporary profiles. Two tests are known to be flaky:
  "forget closes the page" and "a pending request inside a login popup does not block the popup's
  input". "audio keeps playing while the page is hidden" fails while the Mac's sound output is a
  Bluetooth device.

## License

MIT. See `LICENSE`.
