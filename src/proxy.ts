import { authkitProxy } from '@workos-inc/authkit-nextjs';

/**
 * Auth gating.
 *
 * The static homepage bypasses the proxy. AuthKit handles the sign-in
 * entry and callback routes.
 * Everything else (the entire `(app)` route group) is protected — the
 * proxy redirects unauthenticated requests to the WorkOS-hosted sign-in
 * page automatically.
 */
export default authkitProxy({
  middlewareAuth: {
    enabled: true,
    unauthenticatedPaths: [
      '/sign-in',
      '/auth/callback',
      '/auth/signout',
      // This handler verifies a machine bearer or the signed-in session before reading the body.
      '/api/projects/:key/backlog/ingest',
    ],
  },
  debug: false,
});

export const config = {
  matcher: [
    // Public static content and independently authenticated machine endpoints.
    // Keep all browser routes, including MCP, pairing confirmation and regeneration,
    // behind AuthKit. Exclusions must match the complete route.
    "/((?!$|_next/(?:static/|image$)|(?:favicon\\.ico|icon\\.svg|apple-icon\\.png|manifest\\.webmanifest|robots\\.txt|sitemap\\.xml|brand/(?:gcal|gdrive|gmail)\\.png|privacy|terms|api/agent/(?:heartbeat|jobs/poll|jobs/[^/]+/(?:result|events)|pair/(?:start|poll))|api/google/push|api/inngest|api/almanac/docs/[^/]+/(?:outline|sections/[^/]+))$).*)",
  ],
};
