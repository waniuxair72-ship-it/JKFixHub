# JKFixHub — Saffron & Pine Design System (V32)

Branch: `feat/v32-saffron-pine-foundation` (branched from `7ac1031` / `jkfixhub-shell-v31`).
Service worker shell: `jkfixhub-shell-v38` (`70/70` precached storefront assets, `0` missing).

## Architecture (Storefront-Only Layers)
All storefront Saffron & Pine stylesheets are strictly scoped with `body:not(.admin-body)` (or dedicated legal/`404` files) so `admin.html` and `css/admin.css` stay 100% isolated on the calm Emerald-Teal admin theme.

1. **[css/saffron-pine-foundation.css](css/saffron-pine-foundation.css)** — Core tokens, Light/Dark/System themes, editorial serif/sans scale, spacing ladder, radii, focus rings, tap targets, and legacy variable bridge.
2. **[css/saffron-pine-guest.css](css/saffron-pine-guest.css)** — Compact header, `"Good work. Close to home."` hero with optimized local Kashmir day/night WebP+JPG imagery, Problem Finder, zero-flash service grid loading skeleton, 4-step FixFlow, Honest Trust section, and footer.
3. **[css/saffron-pine-discovery.css](css/saffron-pine-discovery.css)** — Search, filters, worker cards, honest verification/rating copy, accessible loading/empty/error states, and `#profileModal`.
4. **[css/saffron-pine-customer.css](css/saffron-pine-customer.css)** — Customer Smart Home (My Requests prioritized), request form, authentic 3-state FixFlow ladder (`Requested → Accepted → Completed`, separate `Cancelled`/`Rejected` terminal states), and Job Pass styling (`js/pass-cards.js` `1080×1350` PNG).
5. **[css/saffron-pine-worker.css](css/saffron-pine-worker.css)** — Worker Smart Home (`Today’s work`, `New requests`, `Active jobs`, availability control), Dashboard modal, Share/Visiting Card (`js/pass-cards.js` `1050×600` PNG Deep Pine & Print Ivory), request queue with obvious next actions (`Accept`/`Reject`, `Chat`/`Mark completed`), contact-sharing consent panel, milestone card, and accessible loading/error states.
6. **[css/saffron-pine-screens.css](css/saffron-pine-screens.css)** — Authentication & Account modals, Profile Edit & Account Deletion Danger Zone, Private Chat modal (`#chatModal`, bubbles, composer, opt-in WhatsApp/Call handoff), Reviews & Chillai Kalan (`#reviewModal`, `#reviewViewModal`, `#workerReplyModal`), Comparison tray/modal & Trust popover, Safety Report, Maintenance, Install Hint, theme switcher active state, offline/online banners, and crash-guard card.
7. **[css/legal.css](css/legal.css)** + **[js/legal-theme.js](js/legal-theme.js)** — `privacy.html`, `terms.html`, and `delete-account.html` restyled in Saffron & Pine with Auto/Light/Dark sync (`#F7F5EE` / `#10231E`), editorial serif headings, and unchanged legal copy.
8. **[css/showcase-phase6.css](css/showcase-phase6.css)** (`.p6-404-*`) + **[404.html](404.html)** — Branded 404 page aligned to Saffron & Pine tokens.

## Color Tokens

| Token | Light Mode | Dark Mode | Notes |
|---|---|---|---|
| `--sp-page` | `#F7F5EE` | `#10231E` | Paper ivory / deep pine night |
| `--sp-surface` | `#FFFDF7` | `#18332A` | Cards, inputs, dialogs |
| `--sp-ink` | `#17241F` | `#F0F3E9` | Primary text (14.71:1 light / 14.60:1 dark) |
| `--sp-muted` | `#4D5D54` | `#C3D0C5` | Secondary text (6.40:1 light) |
| `--sp-border` | `#D1D7CC` | `#4A6559` | Quiet structural & input borders |
| `--sp-primary` / `--sp-primary-ink` | `#173D33` / `#FFFDF7` | `#D9EADA` / `#15352D` | Primary actions (11.79:1 light / 10.60:1 dark) |
| `--sp-copper` / `--sp-copper-ink` | `#BE6E25` / `#0B100B` | `#E5A564` / `#0B100B` | Brand detail (dark ink required on raw swatch) |
| `--sp-accent-text` | `#8F4712` | `#F2B579` | Warm copper text (6.25:1 light) |
| `--sp-success-ink` / `--sp-success-bg` | `#25674E` / `#E0EEE6` | `#B9E7C9` / `#254C3B` | Positive states (5.61:1 light) |
| `--sp-warning-ink` / `--sp-warning-bg` | `#885215` / `#F9EDCF` | `#F6CC7F` / `#493920` | Pending / warning (5.53:1 light) |
| `--sp-error-ink` / `--sp-error-bg` | `#9D2929` / `#F9E4E2` | `#FFC1B9` / `#4B2927` | Error / destructive (6.19:1 light) |

## Typography, Spacing & Accessibility
- **Headline font (`--sp-font-serif`):** `Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif` (hero, portal/dashboard headings, legal `h1`, and 404).
- **UI font (`--sp-font-sans`):** System sans stack (zero external web-font CDN requests).
- **Spacing ladder:** `4 / 8 / 12 / 16 / 24 / 32 / 48 / 64` (`--sp-space-1` .. `--sp-space-16`).
- **Card radii:** `12px`–`18px` (`--sp-radius-sm` .. `--sp-radius-lg`).
- **Tap targets & focus:** Minimum `44px` interactive controls (`48px` on small phones); crisp copper `:focus-visible` outlines (`2px` + soft focus halo).
- **Motion:** Restrained GPU-only transitions (`120–160ms`), honoring `prefers-reduced-motion: reduce`.

## Strict Boundaries Preserved
- `admin.html`, `css/admin.css`, `js/admin-*.js`, `firestore.rules`, `firestore.indexes.json`, and `functions/*.js` remain untouched.
- Zero external CDN fonts/scripts added; strict CSP (`script-src-attr 'none'`, zero inline handlers) preserved.
- Legal copy in `privacy.html`, `terms.html`, and `delete-account.html` remains unchanged.

## Remaining Non-UI Blockers / Follow-Ups
- **Missing supplied asset:** `kashmir-craft.jpg` was not attached or present on disk; `assets/images/hero-kashmir-{day,night}.{webp,jpg}` are in place for a drop-in swap once uploaded.
- **Firestore rules vs discovery query:** `js/firestore-service.js` queries `workers` with `isVerified == true` + `status == "active"`, while `firestore.rules` additionally checks `(!('workerVerification' in resource.data) || resource.data.workerVerification.status == "Verified")`. Verify in a dedicated security pass against `demo-jkfixhub` emulator before production rules updates.
- **Legacy `css/polish.css` refactor:** Saffron & Pine currently layers cleanly via scoped stylesheets (`body:not(.admin-body)`) to avoid destabilizing `admin.html` or existing flows; consolidating unused darkroom rules inside `css/polish.css` can happen after v32 visual sign-off.
