// Extension point. A deployment that serves only part of the app answers here;
// returning null lets the request continue as usual.

import type { NextRequest, NextResponse } from "next/server";

export function surfaceResponse(_request: NextRequest, _requestId: string): NextResponse | null {
  return null;
}
