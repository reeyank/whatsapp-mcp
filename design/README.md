# Design prototypes (Phase 1)

Self-contained HTML/CSS/vanilla JS mockups for the hosted product. They have no build step and no dependencies, and they load no external fonts or scripts. Open them straight from disk or serve the folder (`npx serve design` or `python3 -m http.server -d design`).

| File | Screen |
| --- | --- |
| `index.html` | Index of the prototypes |
| `landing.html` | Marketing landing page |
| `docs.html` | Docs with sidebar, search filter, scroll spy, and mobile drawer |
| `dashboard.html` | Signed-in dashboard. The "Prototype state" control switches between connected, QR linking, and not linked. |
| `auth.html` | `#sign-in`, `#sign-up`, `#reset`, and `#consent` (the OAuth consent screen) |
| `assets/tokens.css` | Design tokens (dark default, `[data-theme="light"]`) and shared components |
| `assets/site.js` | Brand config, theme toggle, mobile nav, copy buttons, tabs, scroll reveal, and the decorative QR placeholder |

## Rename or move the product

Edit `window.BRAND` at the top of `assets/site.js` (`name`, `domain`, `repo`, `repoLabel`, `support`). Any element with `data-brand="<key>"` or `data-brand-href="<key>"` picks up the new values, and so does every page title. The HTML keeps the current values as a fallback when JS is off. `whatsapp-mcp.example` is a reserved placeholder domain.

## Notes

- Everything is fictional: people, numbers, chats, and stats. The QR codes are random, unscannable patterns drawn by `drawFakeQR`.
- Forms, toggles, and buttons only change prototype state. Nothing is sent anywhere.
- Some copy describes hosted-service behaviour the backend must actually provide: scope names, read-only default, retention periods, rate limits, and encryption at rest. Check it against the real implementation before launch.
