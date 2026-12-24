// Extension point, server side. See console.ts.

export interface ConsoleExtension {
  /** The `href`s from EXTENSION_LINKS that the signed-in user may see. */
  links: string[];
  /** False for a deployment that shows only its own pages. */
  coreNav: boolean;
  /** Where `/dashboard` goes. */
  home: string;
}

export async function consoleExtension(): Promise<ConsoleExtension> {
  return { links: [], coreNav: true, home: "/dashboard/deploy" };
}
