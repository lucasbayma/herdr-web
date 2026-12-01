// What this context's navigator says, sent to the fixture server as GET /ua-report?who=&ua=&brands=&webdriver=
// (the server keeps each request's query). Works in a page and in a worker (importScripts).
function report(who) {
  const q = new URLSearchParams({
    who,
    ua: navigator.userAgent,
    brands: JSON.stringify(navigator.userAgentData ? navigator.userAgentData.brands : null),
    webdriver: String(navigator.webdriver),
  });
  return fetch(`/ua-report?${q}`);
}

// The same path on the other test site: 127.0.0.1 and localhost are different sites, so an iframe of
// one inside the other runs out of process (its own target).
function crossSite(path) {
  const host = location.hostname === "localhost" ? "127.0.0.1" : "localhost";
  return `http://${host}:${location.port}${path}`;
}

function embed(src) {
  const f = document.createElement("iframe");
  f.src = src;
  document.body.append(f);
  return f;
}
