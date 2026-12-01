// Three buttons, stacked 50 px high: login asks for a passkey, other counts a click, abort aborts the request.
// window.wa is the request's state; window.others the clicks "other" got.
const ctrl = new AbortController();
window.wa = "idle";
window.others = 0;
document.querySelector("#login").onclick = () => {
  window.wa = "pending";
  navigator.credentials.get({ signal: ctrl.signal, publicKey: { challenge: new Uint8Array(32), rpId: location.hostname, allowCredentials: [], userVerification: "preferred", timeout: 60000 } })
    .then(() => { window.wa = "resolved"; })
    .catch((e) => { window.wa = e.name; });
};
document.querySelector("#other").onclick = () => { window.others++; };
document.querySelector("#abort").onclick = () => { ctrl.abort(); };
