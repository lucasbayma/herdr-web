import { WebError } from "./errors.mjs";

/**
 * After a (re)launch on a cookie copy with `rows > 0`, checks that Chrome actually loaded
 * some. A failed decryption is silent: Chrome loads zero cookies (and wipes the copy).
 */
export async function checkCookiesLoaded(browser, rows) {
  if (!(rows > 0)) return;
  const { cookies } = await browser.send("Storage.getCookies");
  if (!Array.isArray(cookies) || cookies.length === 0) {
    throw new WebError("profile", "cookies could not be decrypted");
  }
}
