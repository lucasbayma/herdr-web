export class WebError extends Error {
  /**
   * @param {"bad_request"|"not_ready"|"browser"|"profile"} code
   * @param {string} message
   * @param {ErrorOptions} [options]
   */
  constructor(code, message, options) {
    super(message, options);
    this.name = "WebError";
    this.code = code;
  }
}
