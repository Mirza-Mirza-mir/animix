# ANIMIX Cloudflare migration (staging branch)

This branch prepares a safe migration without changing the live GitHub Pages deployment.

## Layout

- `site/` contains only the public viewer website.
- `admin-worker/public/` contains the separate admin UI.
- `admin-worker/src/index.js` serves the admin UI with security headers.
- `admin-worker/wrangler.jsonc` configures the Worker static assets.

## Cloudflare Pages — public site

Create a Pages project from this GitHub repository.

- Production branch: `cloudflare-migration` for the first test.
- Build command: leave empty.
- Build output directory: `site`.
- Do not set the repository root to the repository root as the output directory; only `site` should be deployed.

Both public and private GitHub repositories are supported by Cloudflare Pages Git integration. Before making the repository private, authorize the Cloudflare GitHub integration for this repository and verify a successful first deployment.

## Cloudflare Worker — admin

Create a Worker from the same GitHub repository using Workers Builds.

- Worker name: `animix-admin` (must match wrangler.jsonc).
- Repository root directory: `admin-worker`.
- Build command: leave empty.
- Deploy command: `npx wrangler deploy`.

After the Worker exists, immediately enable Cloudflare Access for this specific Worker. Add a single Allow policy for the owner's exact email and use a one-time PIN or an identity provider with MFA. Do not share the Worker URL publicly until Access is enabled and tested in a private/incognito browser.

The admin page still performs its own Supabase password login and checks the `admin_users` role. Cloudflare Access is an additional outer gate, not a replacement for Supabase authorization.

## Cutover order — do not skip

1. Deploy the Pages project from `site/` and verify the site, catalog, and episode list.
2. Deploy the Worker and enable Access. Verify an unauthenticated browser is denied and the owner can pass Access and then sign in to Supabase.
3. Change the admin page's public-site links from the temporary GitHub Pages URL to the final `pages.dev` URL.
4. Only after both services work, move the production branch to `main` (or merge this branch).
5. Unpublish the old GitHub Pages site, remove the old root-level public `admin.html`, and only then change the source repository visibility to Private.
6. Confirm ChatGPT's GitHub app installation can still access the private repository. If not, update the app's repository access in GitHub Settings → Applications → Installed GitHub Apps → Configure.

Never place Supabase service-role/secret keys, Cloudflare API tokens, or account passwords in this repository. The Supabase publishable key in browser code is intended to be public; database RLS is the real data-access boundary.

## Remaining manual security items

- Supabase Auth leaked-password protection is currently disabled; enable it in the Supabase dashboard under Authentication security/password settings.
- The private invite table has no RLS policy. Its schema and table grants currently block direct access by anon/authenticated roles, and the signup trigger reads it through a SECURITY DEFINER function owned by postgres. Supabase's advisor still flags RLS as disabled. Recommended hardening is to enable RLS with no client-facing policies; get owner approval before applying that SQL.
- Keep owner MFA enabled on both Cloudflare identity access and Supabase if available.
