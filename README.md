# ANIMIX — public viewer site

Public-facing static site for the ANIMIX animation platform.

## Files
- `index.html` — public page structure and screens
- `style.css` — responsive visual design
- `app.js` — catalogue, search, favourites, history, Supabase reads and public engagement UI

## Backend
- Supabase supplies published projects and episode metadata.
- Browser code uses only the Supabase publishable key.
- Likes and completed direct-video views are sent through the public `animix-engagement` Supabase Edge Function; raw likes and view events are not writable directly from browser roles.
- The server counts a video view after 30 seconds of in-page MP4/WebM/OGG playback with paced server-side heartbeats.
- The owner administration source is maintained separately in a private repository; no public admin page is shipped from this repository.

## Current hosting
This repository currently publishes through GitHub Pages at:
https://mirza-mirza-mir.github.io/animix/

The private source repository contains the Cloudflare deployment copy. The public website will be migrated only after the Cloudflare Pages version has been tested.
