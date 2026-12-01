// Cmd-click on an http(s) link in a terminal: open it in the web panel, on the clicked tab's page.
// The decision is lib/route.js; the panel copy picks up shared("web.nav") and navigates.
import { readTextFile, appHome, setShared, run, layout } from "herdr";
import { routeLink, excludeFrom } from "./lib/route.js";
import { DEFAULT_EXCLUDE } from "./lib/rules.js";
import { hasWebBlock } from "./lib/view-state.js";

async function exclusions() {
  try {
    return excludeFrom(await readTextFile(`${appHome()}/mods/web/config.json`));
  } catch {
    return DEFAULT_EXCLUDE;
  }
}

export async function handleLink(click) {
  try {
    const route = routeLink(click, { exclude: await exclusions(), hasBlock: hasWebBlock(layout()) });
    if (route.action !== "open") return "pass";
    setShared("web.nav", { seq: Date.now(), tab: route.tab, url: route.url });
    run("layout.select", { stack: "panel-body", child: "web" });
    run("layout.show", { id: "panel" });
    return "handled";
  } catch {
    return "pass";
  }
}
