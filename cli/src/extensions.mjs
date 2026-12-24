// Extension point. A build on top of this CLI can add commands and API calls by
// replacing this file. This one adds none.

/** name -> async (flags, positional, options) => exit code */
export const EXTENSION_COMMANDS = {};
export const EXTENSION_USAGE = "";
export const EXTENSION_BOOLEAN_FLAGS = [];
export function extensionClient(_request) {
  return {};
}
